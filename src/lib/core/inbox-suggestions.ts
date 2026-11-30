// Suggested replies: an AI assistant proposes a reply to a conversation and a
// person decides whether to send it (from the inbox, where it pre-fills the
// reply box). Nothing here sends anything to a network.

import { prisma } from "@/lib/db/client";
import { can } from "@/lib/auth/permissions";
import { findThread, threadWhere } from "@/lib/core/inbox-threads";
import type { Actor } from "@/lib/core/posts";

export const MAX_SUGGESTION_CHARS = 10_000;

// Stores the suggestion on the newest message of the item's conversation, the one
// a reply answers. A newer suggestion replaces an older one.
export async function suggestReply(actor: Actor, itemId: string, text: string): Promise<{ ok: true } | { error: string }> {
  if (!can(actor.role, "reply")) return { error: "Your role can't reply (viewer is read-only)." };
  const body = text.trim();
  if (!body) return { error: "The suggested reply is empty." };
  if (body.length > MAX_SUGGESTION_CHARS) return { error: `Keep suggestions under ${MAX_SUGGESTION_CHARS} characters.` };

  const thread = await findThread(itemId, actor.workspaceId);
  if (!thread) return { error: "Inbox item not found." };
  const latest = await prisma.inboxItem.findFirstOrThrow({ where: threadWhere(thread), orderBy: { createdAt: "desc" }, select: { id: true } });
  await prisma.inboxItem.updateMany({
    where: { ...threadWhere(thread), suggestedReply: { not: null } },
    data: { suggestedReply: null, suggestedReplyAt: null, suggestedReplyById: null },
  });
  await prisma.inboxItem.update({
    where: { id: latest.id },
    data: { suggestedReply: body, suggestedReplyAt: new Date(), suggestedReplyById: actor.userId },
  });
  await prisma.auditLog.create({
    data: { workspaceId: actor.workspaceId, userId: actor.userId, action: "inbox.suggest", detail: `item=${latest.id}${actor.via === "ai" ? " via=ai" : ""}` },
  });
  return { ok: true };
}

// Drops any suggestion in the item's conversation (dismissed, or a reply was sent).
export async function clearSuggestion(actor: Actor, itemId: string): Promise<{ ok: true } | { error: string }> {
  if (!can(actor.role, "reply")) return { error: "Your role is read-only." };
  const thread = await findThread(itemId, actor.workspaceId);
  if (!thread) return { error: "Inbox item not found." };
  await prisma.inboxItem.updateMany({
    where: { ...threadWhere(thread), suggestedReply: { not: null } },
    data: { suggestedReply: null, suggestedReplyAt: null, suggestedReplyById: null },
  });
  return { ok: true };
}
