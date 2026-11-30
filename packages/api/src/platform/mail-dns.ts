// B4 (D-148): checks the DNS records that decide whether our emails reach the inbox: SPF (which servers may send
// for the domain), DKIM (the provider's signing key), DMARC (what receivers do when both fail) and MX (where
// replies and bounces go). Used by `pnpm mail:check`. The rules are plain so they can be tested without DNS.
import { promises as dns } from 'node:dns';

export interface MailDnsFacts {
  domain: string;
  /** TXT records at the domain itself, chunks joined. */
  txt: string[];
  /** TXT records at _dmarc.<domain>. */
  dmarc: string[];
  /** TXT records at <selector>._domainkey.<domain>, one entry per selector asked for. */
  dkim: { selector: string; records: string[] }[];
  /** MX hosts. */
  mx: string[];
}

export type DnsFinding = { level: 'ok' | 'warn'; text: string };

/** SPF mechanisms that cost a DNS lookup; receivers give up (permerror) after 10. Only the top level is counted. */
const SPF_LOOKUP = /^[+~?-]?(include:|a\b|a:|a\/|mx\b|mx:|mx\/|ptr\b|ptr:|exists:|redirect=)/i;

function checkSpf(f: MailDnsFacts): DnsFinding[] {
  const spf = f.txt.filter((t) => /^v=spf1(\s|$)/i.test(t.trim()));
  if (spf.length === 0) {
    return [
      {
        level: 'warn',
        text: `No SPF record on ${f.domain}: add the TXT record the sending service shows (v=spf1 include:… ~all).`,
      },
    ];
  }
  if (spf.length > 1) {
    return [
      {
        level: 'warn',
        text: `${spf.length} SPF records on ${f.domain}: receivers treat this as an error. Merge them into one v=spf1 record.`,
      },
    ];
  }
  const rec = spf[0]!.trim();
  const terms = rec.split(/\s+/).slice(1);
  const out: DnsFinding[] = [];
  const all = terms.find((t) => /^[+~?-]?all$/i.test(t))?.toLowerCase();
  const redirect = terms.some((t) => /^redirect=/i.test(t));
  if ((all === undefined && !redirect) || all === '?all') {
    out.push({ level: 'warn', text: `SPF on ${f.domain} does not end with ~all or -all: ${rec}` });
  } else if (all === '+all' || all === 'all') {
    out.push({
      level: 'warn',
      text: `SPF on ${f.domain} ends with +all: anyone may send as ${f.domain}. Use ~all.`,
    });
  }
  const lookups = terms.filter((t) => SPF_LOOKUP.test(t)).length;
  if (lookups > 10) {
    out.push({
      level: 'warn',
      text: `SPF on ${f.domain} needs ${lookups} DNS lookups; receivers stop at 10 and the check fails.`,
    });
  }
  if (out.length === 0) out.push({ level: 'ok', text: `SPF: ${rec}` });
  return out;
}

function checkDkim(f: MailDnsFacts): DnsFinding[] {
  if (f.dkim.length === 0) {
    return [
      {
        level: 'warn',
        text: 'DKIM not checked: give --dkim-selector <name> (the sending service shows it on its domain page; the record is <name>._domainkey).',
      },
    ];
  }
  return f.dkim.map(({ selector, records }) => {
    const name = `${selector}._domainkey.${f.domain}`;
    const key = records.find((r) => /(^|;)\s*p=/i.test(r));
    if (!key)
      return { level: 'warn', text: `No DKIM key at ${name}: add the record the sending service shows.` };
    const p = /(?:^|;)\s*p=([^;]*)/i.exec(key)![1]!.trim();
    if (p === '') return { level: 'warn', text: `DKIM key at ${name} is revoked (empty p=).` };
    return { level: 'ok', text: `DKIM key found at ${name}.` };
  });
}

function checkDmarc(f: MailDnsFacts): DnsFinding[] {
  const recs = f.dmarc.filter((t) => /^v=DMARC1(\s|;|$)/i.test(t.trim()));
  const name = `_dmarc.${f.domain}`;
  if (recs.length === 0) {
    return [
      {
        level: 'warn',
        text: `No DMARC record at ${name}: add TXT "v=DMARC1; p=none; rua=mailto:<a mailbox you read>". Gmail and Yahoo expect one.`,
      },
    ];
  }
  if (recs.length > 1) {
    return [
      {
        level: 'warn',
        text: `${recs.length} DMARC records at ${name}: receivers ignore all of them. Keep one.`,
      },
    ];
  }
  const policy = /(?:^|;)\s*p=([a-z]+)/i.exec(recs[0]!)?.[1]?.toLowerCase();
  if (!policy)
    return [{ level: 'warn', text: `DMARC at ${name} has no policy (p=none, quarantine or reject).` }];
  const note = policy === 'none' ? ' (reports only; move to p=quarantine once all mail passes)' : '';
  return [{ level: 'ok', text: `DMARC: p=${policy}${note}.` }];
}

function checkMx(f: MailDnsFacts): DnsFinding[] {
  if (f.mx.length === 0) {
    return [
      {
        level: 'warn',
        text: `No MX record on ${f.domain}: replies (Reply-To, support@) and bounce messages cannot arrive.`,
      },
    ];
  }
  return [{ level: 'ok', text: `MX: ${f.mx.join(', ')}` }];
}

export function evaluateMailDns(f: MailDnsFacts): DnsFinding[] {
  return [...checkSpf(f), ...checkDkim(f), ...checkDmarc(f), ...checkMx(f)];
}

/** "EziTrd <no-reply@ezitrd.com>" -> "ezitrd.com". */
export function domainOf(address: string): string | null {
  const m = /@([^>\s]+)>?\s*$/.exec(address.trim());
  return m ? m[1]!.toLowerCase() : null;
}

export interface DnsResolver {
  resolveTxt(name: string): Promise<string[][]>;
  resolveMx(name: string): Promise<{ exchange: string; priority: number }[]>;
}

/** "No such name / no record of that type" means an empty list; any other DNS error is thrown. */
async function orEmpty<T>(p: Promise<T[]>): Promise<T[]> {
  try {
    return await p;
  } catch (e) {
    const code = (e as { code?: string }).code;
    if (code === 'ENODATA' || code === 'ENOTFOUND') return [];
    throw e;
  }
}

export async function lookupMailDns(
  domain: string,
  selectors: string[],
  resolver: DnsResolver = dns,
): Promise<MailDnsFacts> {
  const txt = async (name: string) =>
    (await orEmpty(resolver.resolveTxt(name))).map((chunks) => chunks.join(''));
  const mx = (await orEmpty(resolver.resolveMx(domain)))
    .sort((a, b) => a.priority - b.priority)
    .map((r) => r.exchange);
  return {
    domain,
    txt: await txt(domain),
    dmarc: await txt(`_dmarc.${domain}`),
    dkim: await Promise.all(
      selectors.map(async (selector) => ({
        selector,
        records: await txt(`${selector}._domainkey.${domain}`),
      })),
    ),
    mx,
  };
}
