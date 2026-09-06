import { prisma } from "@/lib/db/client";
import type { Network } from "@/lib/shared/types";
import { NetChip } from "../_components/NetChip";
import { syncInboxAction, markReadAction } from "@/app/actions/inbox";

const KIND_PILL: Record<string, string> = { dm: "warn", mention: "ok", comment: "muted" };

export default async function InboxPage() {
  const items = await prisma.inboxItem.findMany({
    orderBy: { createdAt: "desc" },
    include: { account: true },
    take: 100,
  });

  return (
    <>
      <div className="pagehead">
        <div className="spread">
          <div>
            <h1>Inbox</h1>
            <p>Comments, mentions, and DMs across your networks — unified.</p>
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
        <div className="card">
          <table>
            <thead>
              <tr><th>Network</th><th>Kind</th><th>From</th><th>Message</th><th></th></tr>
            </thead>
            <tbody>
              {items.map((it) => (
                <tr key={it.id} style={{ opacity: it.isRead ? 0.55 : 1 }}>
                  <td><NetChip network={it.network as Network} /></td>
                  <td><span className={`pill ${KIND_PILL[it.kind] ?? "muted"}`}>{it.kind}</span></td>
                  <td>@{it.author}</td>
                  <td style={{ maxWidth: 380 }}>
                    {it.body}
                    {it.permalink && (
                      <>
                        {" "}
                        <a href={it.permalink} target="_blank" rel="noreferrer" style={{ fontSize: 12 }}>view →</a>
                      </>
                    )}
                  </td>
                  <td>
                    {!it.isRead && (
                      <form action={markReadAction}>
                        <input type="hidden" name="id" value={it.id} />
                        <button className="btn secondary small" type="submit">Mark read</button>
                      </form>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
