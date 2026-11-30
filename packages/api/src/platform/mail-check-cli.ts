// pnpm mail:check [--dkim-selector <name>]... [--to <address>]... [--domain <domain>] [--no-dns]
// B4 (D-148): checks that email will work before a business depends on it.
//   1. prints the mail settings (never the password)
//   2. checks the sending domain's DNS: SPF, DKIM, DMARC, MX (domain = the one in MAIL_FROM unless --domain)
//   3. connects to the SMTP server, does TLS and logs in, without sending
//   4. with --to: sends one test email to each address and prints what the server answered
// Exit code 1 if anything needs attention. Steps in docs/ops/email.md.
import { hostname } from 'node:os';
import { parseArgs } from 'node:util';
import { loadConfig } from '../config';
import { ConsoleMailer, SmtpMailer, smtpOptions } from '../services/mail';
import { domainOf, evaluateMailDns, lookupMailDns } from './mail-dns';

const { values } = parseArgs({
  options: {
    'dkim-selector': { type: 'string', multiple: true, default: [] },
    to: { type: 'string', multiple: true, default: [] },
    domain: { type: 'string' },
    'no-dns': { type: 'boolean', default: false },
  },
});

const config = loadConfig();
const m = config.mail;
let problems = 0;
const ok = (t: string) => console.log(`ok    ${t}`);
const warn = (t: string) => {
  problems++;
  console.log(`WARN  ${t}`);
};

console.log('== Settings');
console.log(`      transport ${m.transport}`);
if (m.transport === 'smtp') {
  const o = smtpOptions(config);
  const tls = o.secure
    ? 'TLS from the start'
    : 'requireTLS' in o && o.requireTLS
      ? 'STARTTLS required'
      : 'no TLS';
  console.log(`      server    ${m.host}:${m.port} (${tls}), login ${m.user ? m.user : 'none'}`);
}
console.log(`      from      ${m.from}`);
console.log(`      reply-to  ${m.replyTo || '(none)'}`);
const fromDomain = domainOf(m.from);
if (!fromDomain) warn(`MAIL_FROM has no address: ${m.from}`);
if (!m.replyTo)
  warn('MAIL_REPLY_TO is empty: replies go to the From address (usually no-reply). Set support@…');

if (!values['no-dns']) {
  const domain = values.domain?.toLowerCase() ?? fromDomain;
  console.log(`\n== DNS for ${domain ?? '(no domain)'}`);
  if (!domain) warn('No domain to check: give --domain');
  else if (/\.(local|localhost)$/.test(domain) || domain === 'localhost') {
    warn(`${domain} is a local name; DNS is checked only for the real domain (give --domain ezitrd.com).`);
  } else {
    try {
      const facts = await lookupMailDns(domain, values['dkim-selector']);
      for (const f of evaluateMailDns(facts)) (f.level === 'ok' ? ok : warn)(f.text);
    } catch (e) {
      warn(`DNS lookup failed: ${(e as Error).message}`);
    }
  }
}

if (m.transport !== 'smtp') {
  console.log('\n== Sending');
  warn('MAIL_TRANSPORT is not smtp: emails are only printed to the log.');
  for (const to of values.to) {
    await new ConsoleMailer().send({ to, subject: 'EziTrd test email', text: 'Console transport test.' });
  }
} else {
  const mailer = new SmtpMailer(config);
  console.log(`\n== SMTP ${m.host}:${m.port}`);
  let connected = false;
  try {
    await mailer.verify();
    connected = true;
    const o = smtpOptions(config);
    ok(
      `connected${o.secure || ('requireTLS' in o && o.requireTLS) ? ', TLS' : ' (no TLS)'}${m.user ? ', login accepted' : ' (no login)'}`,
    );
  } catch (e) {
    warn(`cannot connect or log in: ${(e as Error).message}`);
  }
  if (connected) {
    const sentAt = new Date().toISOString();
    for (const to of values.to) {
      try {
        const r = await mailer.sendWithResult({
          to,
          subject: `EziTrd test email ${sentAt}`,
          text:
            `This is a test email from EziTrd (pnpm mail:check on ${hostname()}, ${sentAt}).\n\n` +
            'If it arrived in Spam or Promotions, or SPF/DKIM/DMARC do not all say PASS under "Show original",\n' +
            'see docs/ops/email.md. Nothing else to do; you can delete this email.',
        });
        if (r.rejected.length > 0) warn(`${to}: refused by the server (${r.response})`);
        else ok(`${to}: accepted (${r.response}), Message-ID ${r.messageId}`);
      } catch (e) {
        warn(`${to}: sending failed: ${(e as Error).message}`);
      }
    }
    if (values.to.length === 0) console.log('      nothing sent (give --to <address> to send a test email)');
  }
}

if (values.to.length > 0) {
  console.log(
    '\nNext: open each test email. Gmail: ⋮ -> "Show original": SPF, DKIM and DMARC must all say PASS.\n' +
      'Check Spam and Promotions too. "Accepted" above only means the sending service took it.',
  );
}
console.log(problems === 0 ? '\nRESULT: OK' : `\nRESULT: ${problems} thing(s) need attention`);
process.exitCode = problems === 0 ? 0 : 1;
