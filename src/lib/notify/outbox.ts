// Email queue: actions enqueue, the background tick delivers. A send that fails
// (mail server down, rate limit) is retried with backoff; each email is claimed
// atomically so concurrent workers never send it twice.

import { prisma } from "@/lib/db/client";
import { isEmailConfigured, sendEmail, type OutgoingEmail } from "./mailer";

const BACKOFF_MIN = [1, 5, 30, 120, 360]; // minutes before attempts 2..6
export const MAX_EMAIL_ATTEMPTS = BACKOFF_MIN.length + 1;
const STALE_CLAIM_MS = 10 * 60_000; // a worker that died mid-send releases its claim
const BATCH = 20;
const KEEP_SENT_DAYS = 30;

// Queue an email. A no-op when email isn't configured, so nothing piles up.
export async function enqueueEmail(mail: OutgoingEmail): Promise<void> {
  if (!isEmailConfigured() || !mail.to) return;
  await prisma.emailOutbox.create({
    data: { to: mail.to, subject: mail.subject.slice(0, 250), text: mail.text.slice(0, 20_000) },
  });
}

// Deliver due emails. Returns how many were sent.
export async function deliverDueEmails(now = new Date()): Promise<number> {
  if (!isEmailConfigured()) return 0;
  const claimable = { OR: [{ claimedAt: null }, { claimedAt: { lt: new Date(now.getTime() - STALE_CLAIM_MS) } }] };
  const due = await prisma.emailOutbox.findMany({
    where: { sentAt: null, attempts: { lt: MAX_EMAIL_ATTEMPTS }, nextAttemptAt: { lte: now }, ...claimable },
    orderBy: { createdAt: "asc" },
    take: BATCH,
  });

  let sent = 0;
  for (const mail of due) {
    const claim = await prisma.emailOutbox.updateMany({
      where: { id: mail.id, sentAt: null, ...claimable },
      data: { claimedAt: now },
    });
    if (claim.count === 0) continue; // another worker has it

    const attempts = mail.attempts + 1;
    try {
      await sendEmail({ to: mail.to, subject: mail.subject, text: mail.text });
      await prisma.emailOutbox.update({
        where: { id: mail.id },
        data: { sentAt: new Date(), attempts, claimedAt: null, lastError: null },
      });
      sent++;
    } catch (err) {
      const delayMin = BACKOFF_MIN[attempts - 1];
      await prisma.emailOutbox.update({
        where: { id: mail.id },
        data: {
          attempts,
          claimedAt: null,
          lastError: (err instanceof Error ? err.message : String(err)).slice(0, 500),
          // After the last attempt it stays unsent (visible as lastError) and is never retried.
          nextAttemptAt: delayMin === undefined ? now : new Date(now.getTime() + delayMin * 60_000),
        },
      });
    }
  }

  if (Math.random() < 0.05) {
    await prisma.emailOutbox
      .deleteMany({ where: { sentAt: { lt: new Date(now.getTime() - KEEP_SENT_DAYS * 86400_000) } } })
      .catch(() => {});
  }
  return sent;
}
