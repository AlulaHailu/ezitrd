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

/** With a login (a real sending service, B4) the password never goes out in clear: TLS from the start (465) or
 *  STARTTLS required (587). Without a login (Mailpit in dev) plain SMTP. */
export function smtpOptions(config: Config) {
  const m = config.mail;
  return {
    host: m.host,
    port: m.port,
    secure: m.secure,
    ...(m.user ? { auth: { user: m.user, pass: m.password }, requireTLS: !m.secure } : {}),
  };
}

export class SmtpMailer implements Mailer {
  private transport;
  constructor(private readonly config: Config) {
    this.transport = nodemailer.createTransport(smtpOptions(config));
  }
  async send(m: MailMessage): Promise<void> {
    await this.transport.sendMail({
      from: this.config.mail.from,
      to: m.to,
      subject: m.subject,
      text: m.text,
    });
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
