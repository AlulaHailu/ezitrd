// B4: checks the sending domain's DNS records (SPF, DKIM, DMARC, MX) so a missing or broken record shows before
// invites land in Spam. Pure rules here; the lookup is a thin wrapper around node:dns.
import { describe, expect, it } from 'vitest';
import { domainOf, evaluateMailDns, lookupMailDns, type MailDnsFacts } from './mail-dns';

const good: MailDnsFacts = {
  domain: 'ezitrd.com',
  txt: ['v=spf1 include:spf.example-mail.com ~all', 'google-site-verification=abc'],
  dmarc: ['v=DMARC1; p=none; rua=mailto:dmarc@ezitrd.com'],
  dkim: [{ selector: 'mail', records: ['k=rsa; p=MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQC'] }],
  mx: ['mx1.example-mail.com'],
};

const warns = (f: MailDnsFacts) =>
  evaluateMailDns(f)
    .filter((x) => x.level === 'warn')
    .map((x) => x.text);

describe('evaluateMailDns', () => {
  it('a complete setup has no warnings', () => {
    expect(warns(good)).toEqual([]);
    const texts = evaluateMailDns(good).map((x) => x.text);
    expect(texts.some((t) => t.includes('SPF'))).toBe(true);
    expect(texts.some((t) => t.includes('DKIM') && t.includes('mail._domainkey.ezitrd.com'))).toBe(true);
    expect(texts.some((t) => t.includes('DMARC') && t.includes('p=none'))).toBe(true);
  });

  it('no SPF record', () => {
    expect(warns({ ...good, txt: ['google-site-verification=abc'] })).toEqual([
      expect.stringContaining('No SPF record'),
    ]);
  });

  it('two SPF records are an error for receivers: merge them', () => {
    const w = warns({ ...good, txt: ['v=spf1 include:a.com ~all', 'v=spf1 include:b.com ~all'] });
    expect(w).toEqual([expect.stringContaining('2 SPF records')]);
  });

  it('SPF that allows anyone, or has no "all" at the end', () => {
    expect(warns({ ...good, txt: ['v=spf1 include:a.com +all'] })).toEqual([expect.stringContaining('+all')]);
    expect(warns({ ...good, txt: ['v=spf1 include:a.com'] })).toEqual([expect.stringContaining('~all')]);
  });

  it('SPF with more than 10 lookups at the top level', () => {
    const many = Array.from({ length: 11 }, (_, i) => `include:s${i}.com`).join(' ');
    expect(warns({ ...good, txt: [`v=spf1 ${many} ~all`] })).toEqual([
      expect.stringContaining('11 DNS lookups'),
    ]);
  });

  it('SPF that hands over to another record with redirect= needs no "all" (gmail.com does this)', () => {
    expect(warns({ ...good, txt: ['v=spf1 redirect=_spf.google.com'] })).toEqual([]);
  });

  it('SPF is matched case-insensitively', () => {
    expect(warns({ ...good, txt: ['V=SPF1 include:a.com -all'] })).toEqual([]);
  });

  it('no DMARC, or DMARC without a policy, or two of them', () => {
    expect(warns({ ...good, dmarc: [] })).toEqual([expect.stringContaining('No DMARC record')]);
    expect(warns({ ...good, dmarc: ['v=DMARC1; rua=mailto:x@ezitrd.com'] })).toEqual([
      expect.stringContaining('no policy'),
    ]);
    expect(warns({ ...good, dmarc: ['v=DMARC1; p=none', 'v=DMARC1; p=reject'] })).toEqual([
      expect.stringContaining('2 DMARC records'),
    ]);
  });

  it('DKIM: no selector given, key missing, or key revoked (empty p=)', () => {
    expect(warns({ ...good, dkim: [] })).toEqual([expect.stringContaining('--dkim-selector')]);
    expect(warns({ ...good, dkim: [{ selector: 'brevo', records: [] }] })).toEqual([
      expect.stringContaining('No DKIM key at brevo._domainkey.ezitrd.com'),
    ]);
    expect(warns({ ...good, dkim: [{ selector: 'mail', records: ['v=DKIM1; k=rsa; p='] }] })).toEqual([
      expect.stringContaining('revoked'),
    ]);
  });

  it('no MX record: replies and bounces cannot arrive', () => {
    expect(warns({ ...good, mx: [] })).toEqual([expect.stringContaining('No MX record')]);
  });
});

describe('domainOf', () => {
  it('takes the domain from a From address with or without a display name', () => {
    expect(domainOf('EziTrd <no-reply@EziTrd.com>')).toBe('ezitrd.com');
    expect(domainOf('no-reply@mail.ezitrd.com')).toBe('mail.ezitrd.com');
    expect(domainOf('nobody')).toBeNull();
  });
});

describe('lookupMailDns', () => {
  it('joins TXT chunks and treats "no such record" as empty', async () => {
    const notFound = Object.assign(new Error('queryTxt ENODATA'), { code: 'ENODATA' });
    const resolver = {
      resolveTxt: async (name: string) => {
        if (name === 'ezitrd.com') return [['v=spf1 include:a.com ', '~all']];
        if (name === 'mail._domainkey.ezitrd.com') return [['k=rsa; p=AAA', 'BBB']];
        throw notFound;
      },
      resolveMx: async () => [{ exchange: 'mx.a.com', priority: 10 }],
    };
    const f = await lookupMailDns('ezitrd.com', ['mail', 'other'], resolver);
    expect(f).toEqual({
      domain: 'ezitrd.com',
      txt: ['v=spf1 include:a.com ~all'],
      dmarc: [],
      dkim: [
        { selector: 'mail', records: ['k=rsa; p=AAABBB'] },
        { selector: 'other', records: [] },
      ],
      mx: ['mx.a.com'],
    });
  });

  it('a real DNS failure (not "no record") is reported, not hidden', async () => {
    const resolver = {
      resolveTxt: async () => {
        throw Object.assign(new Error('queryTxt ETIMEOUT'), { code: 'ETIMEOUT' });
      },
      resolveMx: async () => [],
    };
    await expect(lookupMailDns('ezitrd.com', [], resolver)).rejects.toThrow('ETIMEOUT');
  });
});
