import { prisma } from "@/lib/db/client";
import { getAdapter } from "@/lib/adapters";
import type { Network } from "@/lib/shared/types";
import { NetChip } from "../_components/NetChip";
import { syncInboxAction, markReadAction } from "@/app/actions/inbox";
import { ReplyBox } from "./_ReplyBox";

const KIND_PILL: Record<string, string> = { dm: "warn", mention: "ok", comment: "muted" };

export default async function InboxPage() {
  const items = await prisma.inboxItem.findMany({
    orderBy: [{ repliedAt: "asc" }, { createdAt: "desc" }],
    include: { account: true },
    take: 100,
  });

  const openCount = items.filter((i) => !i.repliedAt).length;

  return (
    <>
      <div className="pagehead">
        <div className="spread">
          <div>
            <h1>Inbox</h1>
            <p>Comments, mentions, and DMs across your networks — unified, with replies.</p>
          </div>
          <form action={syncInboxAction}>
            <button className="btn" type="submit">Sync now</button>
          </form>
        </div>
      </div>

      {items.length === 0 ? (
        <div className="notice">
          Inbox is empty. Click <strong>Sync now</strong> to pull the latest. Bluesky returns real
          replies/mentions; stub networks return a sample. X has no inbox on the $0 tier.
        </div>
      ) : (
        <>
          <div className="row" style={{ marginBottom: 14 }}>
            <span className="pill warn">{openCount} needs reply</span>
            <span className="pill muted">{items.length - openCount} replied</span>
          </div>
          <div className="grid" style={{ gap: 12 }}>
            {items.map((it) => {
              const cap = getAdapter(it.network as Network).capabilities();
              const canReply = cap.inbox.comments || cap.inbox.mentions || cap.inbox.dms;
              return (
                <div key={it.id} className="card" style={{ opacity: it.isRead && it.repliedAt ? 0.75 : 1 }}>
                  <div className="spread">
                    <div className="row" style={{ gap: 8 }}>
                      <NetChip network={it.network as Network} />
                      <span className={`pill ${KIND_PILL[it.kind] ?? "muted"}`}>{it.kind}</span>
                      <strong>@{it.author}</strong>
                      {it.repliedAt && <span className="pill ok">replied</span>}
                    </div>
                    <div className="row" style={{ gap: 6 }}>
                      {it.permalink && (
                        <a href={it.permalink} target="_blank" rel="noreferrer" style={{ fontSize: 12 }}>view →</a>
                      )}
                      {!it.isRead && (
                        <form action={markReadAction}>
                          <input type="hidden" name="id" value={it.id} />
                          <button className="btn secondary small" type="submit">Mark read</button>
                        </form>
                      )}
                    </div>
                  </div>
                  <div style={{ margin: "8px 0", fontSize: 14 }}>{it.body}</div>
                  <ReplyBox
                    itemId={it.id}
                    replied={!!it.repliedAt}
                    replyText={it.replyText}
                    selfHandle={it.account.handle}
                    disabled={!canReply}
                  />
                </div>
              );
            })}
          </div>
        </>
      )}
    </>
  );
}
