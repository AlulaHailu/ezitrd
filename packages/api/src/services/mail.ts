// Outgoing email. 'console' prints to the API log (dev without a mail catcher); 'smtp' sends via SMTP
// (Mailpit in dev). Tests use MemoryMailer.
import nodemailer from 'nodemailer';
import type { Config } from '../config';

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
}

export interface Mailer {
  send(m: MailMessage): Promise<void>;
}

export class ConsoleMailer implements Mailer {
  async send(m: MailMessage): Promise<void> {
    console.log(
      `\n--- email (console transport) ---\nTo: ${m.to}\nSubject: ${m.subject}\n\n${m.text}\n---------------------------------\n`,
    );
  }
}

/** D-148: a mail server that accepts the connection and then hangs must not hold a request (signup waits for
 *  its confirmation email) for nodemailer's defaults of 2 / 10 minutes. Values ESTIMATED. */
export const SMTP_TIMEOUTS = {
  connectionTimeout: 10_000,
  greetingTimeout: 10_000,
  socketTimeout: 30_000,
} as const;

/** With a login (a real sending service, B4) the password never goes out in clear: TLS from the start (465) or
 *  STARTTLS required (587). Without a login (Mailpit in dev) plain SMTP. */
export function smtpOptions(config: Config) {
  const m = config.mail;
  return {
    host: m.host,
    port: m.port,
    secure: m.secure,
    ...SMTP_TIMEOUTS,
    ...(m.user ? { auth: { user: m.user, pass: m.password }, requireTLS: !m.secure } : {}),
  };
}

/** From, and Reply-To when MAIL_REPLY_TO is set (D-148: replies reach a mailbox someone reads, not no-reply). */
export function mailHeaders(config: Config): { from: string; replyTo?: string } {
  const { from, replyTo } = config.mail;
  return replyTo ? { from, replyTo } : { from };
}

export interface SendResult {
  messageId: string;
  accepted: string[];
  rejected: string[];
  response: string;
}

export class SmtpMailer implements Mailer {
  private transport;
  constructor(private readonly config: Config) {
    this.transport = nodemailer.createTransport(smtpOptions(config));
  }
  /** Connects, does TLS and logs in without sending anything (`pnpm mail:check`). Throws on failure. */
  async verify(): Promise<void> {
    await this.transport.verify();
  }
  async sendWithResult(m: MailMessage): Promise<SendResult> {
    const info = await this.transport.sendMail({
      ...mailHeaders(this.config),
      to: m.to,
      subject: m.subject,
      text: m.text,
    });
    const list = (a: unknown[] | undefined) =>
      (a ?? []).map((x) => (typeof x === 'string' ? x : String((x as { address?: string }).address ?? x)));
    return {
      messageId: info.messageId,
      accepted: list(info.accepted),
      rejected: list(info.rejected),
      response: info.response,
    };
  }
  async send(m: MailMessage): Promise<void> {
    await this.sendWithResult(m);
  }
}

export class MemoryMailer implements Mailer {
  readonly sent: MailMessage[] = [];
  async send(m: MailMessage): Promise<void> {
    this.sent.push(m);
  }
}

export function createMailer(config: Config): Mailer {
  return config.mail.transport === 'smtp' ? new SmtpMailer(config) : new ConsoleMailer();
}
