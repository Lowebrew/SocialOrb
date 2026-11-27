// What gets emailed, to whom. Each event respects the recipient's preference
// (Settings) and never emails people about their own actions. Failures to queue
// are logged, never thrown: a notification must not break the action behind it.

import { prisma } from "@/lib/db/client";
import { can } from "@/lib/auth/permissions";
import { NETWORK_META } from "@/lib/adapters/network-meta";
import type { Network } from "@/lib/shared/types";
import { enqueueEmail } from "./outbox";
import { isEmailConfigured } from "./mailer";
import { logger } from "@/lib/log";
import { truncate } from "@/lib/shared/text";

const log = logger("notify");

type Pref = "emailOnAssign" | "emailOnApproval" | "emailOnPostResult";

function link(path: string): string {
  const base = process.env.PUBLIC_BASE_URL?.replace(/\/+$/, "");
  return base ? `\n\nOpen SocialTroll: ${base}${path}` : "";
}

const FOOTER = "\n\n—\nYou can turn these emails off under Settings in SocialTroll.";

function excerpt(text: string, max = 280): string {
  return truncate(text.replace(/\s+/g, " ").trim(), max);
}

async function send(userIds: string[], pref: Pref, subject: string, text: string): Promise<void> {
  if (!userIds.length || !isEmailConfigured()) return;
  const users = await prisma.user.findMany({ where: { id: { in: userIds }, [pref]: true }, select: { email: true } });
  for (const u of users) await enqueueEmail({ to: u.email, subject, text: text + FOOTER });
}

async function safely(what: string, fn: () => Promise<void>): Promise<void> {
  try {
    await fn();
  } catch (err) {
    log.error(`${what} failed`, { err });
  }
}

async function workspaceName(id: string): Promise<string> {
  return (await prisma.workspace.findUnique({ where: { id }, select: { name: true } }))?.name ?? "SocialTroll";
}

// An inbox conversation was assigned to someone (by someone else).
export function notifyInboxAssigned(opts: { workspaceId: string; assigneeId: string; actorId: string; itemId: string }) {
  return safely("inbox assignment", async () => {
    if (!opts.assigneeId || opts.assigneeId === opts.actorId) return;
    const [item, actor, ws] = await Promise.all([
      prisma.inboxItem.findUnique({ where: { id: opts.itemId } }),
      prisma.user.findUnique({ where: { id: opts.actorId }, select: { name: true } }),
      workspaceName(opts.workspaceId),
    ]);
    if (!item) return;
    const net = NETWORK_META[item.network as Network]?.label ?? item.network;
    await send(
      [opts.assigneeId],
      "emailOnAssign",
      `[${ws}] ${actor?.name ?? "Someone"} assigned you a ${net} ${item.kind === "dm" ? "DM" : item.kind}`,
      `${actor?.name ?? "Someone"} assigned you a conversation in ${ws}.\n\n` +
        `${net} · @${item.author}:\n"${excerpt(item.body)}"` +
        link("/inbox?view=mine"),
    );
  });
}

// A post was submitted for approval: tell the workspace's approvers and admins.
export function notifyApprovalRequested(opts: { postId: string; requesterId: string }) {
  return safely("approval request", async () => {
    const post = await prisma.post.findUnique({
      where: { id: opts.postId },
      include: { author: { select: { name: true } }, targets: { include: { account: true } } },
    });
    if (!post) return;
    const members = await prisma.workspaceMember.findMany({ where: { workspaceId: post.workspaceId }, select: { userId: true, role: true } });
    const approvers = members.filter((m) => can(m.role, "approve") && m.userId !== opts.requesterId).map((m) => m.userId);
    const ws = await workspaceName(post.workspaceId);
    const where = post.targets.map((t) => `${NETWORK_META[t.account.network as Network]?.label ?? t.account.network} @${t.account.handle}`).join(", ");
    await send(
      approvers,
      "emailOnApproval",
      `[${ws}] Post awaiting your approval from ${post.author.name}`,
      `${post.author.name} submitted a post for approval in ${ws}.\n\n` +
        `To: ${where || "(no accounts)"}\n` +
        (post.scheduledAt ? `Scheduled for: ${post.scheduledAt.toUTCString()}\n` : "") +
        `\n"${excerpt(post.body, 500)}"` +
        link("/posts"),
    );
  });
}

// An approver approved or rejected someone's post.
export function notifyPostDecision(opts: { postId: string; approved: boolean; deciderId: string; note: string | null }) {
  return safely("approval decision", async () => {
    const post = await prisma.post.findUnique({ where: { id: opts.postId } });
    if (!post || post.authorId === opts.deciderId) return;
    const [decider, ws] = await Promise.all([
      prisma.user.findUnique({ where: { id: opts.deciderId }, select: { name: true } }),
      workspaceName(post.workspaceId),
    ]);
    const who = decider?.name ?? "An approver";
    await send(
      [post.authorId],
      "emailOnPostResult",
      `[${ws}] Your post was ${opts.approved ? "approved" : "rejected"}`,
      `${who} ${opts.approved ? "approved" : "rejected"} your post in ${ws}.\n\n"${excerpt(post.body, 500)}"` +
        (opts.note ? `\n\nNote from ${who}: ${opts.note}` : "") +
        (opts.approved
          ? post.scheduledAt && post.scheduledAt.getTime() > Date.now()
            ? `\n\nIt will publish at ${post.scheduledAt.toUTCString()}.`
            : "\n\nIt's publishing now."
          : "\n\nIt's back in your drafts to edit and resubmit.") +
        link("/posts"),
    );
  });
}

// Some targets failed for good (no automatic retry left). Skipped when the author
// is the one who just clicked publish — they see the result on screen.
export function notifyPublishFailed(opts: {
  postId: string;
  actorId?: string;
  failures: { network: string; handle: string; error: string }[];
  published: number;
}) {
  return safely("publish failure", async () => {
    if (!opts.failures.length) return;
    const post = await prisma.post.findUnique({ where: { id: opts.postId } });
    if (!post || post.authorId === opts.actorId) return;
    const ws = await workspaceName(post.workspaceId);
    const lines = opts.failures
      .map((f) => `• ${NETWORK_META[f.network as Network]?.label ?? f.network} @${f.handle}: ${excerpt(f.error, 300)}`)
      .join("\n");
    await send(
      [post.authorId],
      "emailOnPostResult",
      `[${ws}] Your post ${opts.published ? "partly failed" : "failed"} to publish`,
      `Your post in ${ws} couldn't be published to ${opts.failures.length === 1 ? "this account" : "these accounts"}:\n\n${lines}\n\n` +
        (opts.published ? `It did publish to ${opts.published} other account(s).\n\n` : "") +
        `"${excerpt(post.body, 300)}"\n\nFix the problem, then use Retry on the Posts page.` +
        link("/posts"),
    );
  });
}
