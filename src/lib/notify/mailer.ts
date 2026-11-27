// SMTP delivery. Email is optional: with no SMTP_HOST nothing is queued or sent
// and the app works as before. Any SMTP server works (Gmail with an app password,
// your mail provider, Postmark, Resend, Mailgun, …). Not "server-only": the
// standalone worker delivers queued email too.

import nodemailer from "nodemailer";

export interface OutgoingEmail {
  to: string;
  subject: string;
  text: string;
}

type Sender = (mail: OutgoingEmail & { from: string }) => Promise<unknown>;

let override: Sender | null = null;
let cached: { key: string; send: Sender } | null = null;

export function isEmailConfigured(): boolean {
  return Boolean(process.env.SMTP_HOST?.trim()) || override !== null;
}

export function mailFrom(): string {
  return process.env.MAIL_FROM?.trim() || process.env.SMTP_USER?.trim() || "socialtroll@localhost";
}

function smtpSender(): Sender {
  const host = process.env.SMTP_HOST!.trim();
  const port = Number(process.env.SMTP_PORT) || 587;
  // Port 465 is implicit TLS; 587/25 upgrade with STARTTLS (required when credentials are sent).
  const secure = process.env.SMTP_SECURE ? process.env.SMTP_SECURE === "true" : port === 465;
  const user = process.env.SMTP_USER?.trim();
  const pass = process.env.SMTP_PASS ?? "";
  const key = `${host}|${port}|${secure}|${user}|${pass}`;
  if (cached?.key === key) return cached.send;
  const transport = nodemailer.createTransport({
    host,
    port,
    secure,
    requireTLS: !secure && !!user,
    auth: user ? { user, pass } : undefined,
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 30_000,
  });
  cached = { key, send: (mail) => transport.sendMail(mail) };
  return cached.send;
}

export async function sendEmail(mail: OutgoingEmail): Promise<void> {
  const send = override ?? (process.env.SMTP_HOST?.trim() ? smtpSender() : null);
  if (!send) throw new Error("Email isn't configured (set SMTP_HOST).");
  await send({ ...mail, from: mailFrom() });
}

// Tests swap in a fake sender (null restores SMTP).
export function setEmailSenderForTests(sender: Sender | null): void {
  override = sender;
}
