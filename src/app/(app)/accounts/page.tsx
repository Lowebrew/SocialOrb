import { prisma } from "@/lib/db/client";
import { getAdapter, NETWORK_META, allNetworks } from "@/lib/adapters";
import type { Capabilities, Network } from "@/lib/shared/types";
import { NetChip } from "../_components/NetChip";
import { ConnectForm } from "./_ConnectForm";
import { disconnectAccountAction } from "@/app/actions/accounts";

function cap(net: Network): Capabilities {
  return getAdapter(net).capabilities();
}

function yn(v: boolean) {
  return v ? <span className="pill ok">yes</span> : <span className="pill muted">no</span>;
}

const ACCESS_LABEL: Record<string, string> = {
  open: "Open / free",
  "register-app": "Register app",
  "app-review": "App review",
  paid: "Paid API",
};

export default async function AccountsPage() {
  const accounts = await prisma.socialAccount.findMany({ orderBy: { createdAt: "asc" } });

  return (
    <>
      <div className="pagehead">
        <h1>Accounts</h1>
        <p>Connect the networks you manage. Credentials are encrypted at rest (AES-256-GCM).</p>
      </div>

      <div className="grid cols-2">
        <div className="card">
          <h2>Connected accounts</h2>
          {accounts.length === 0 ? (
            <p className="muted">No accounts connected yet.</p>
          ) : (
            <table>
              <thead>
                <tr><th>Network</th><th>Account</th><th>Status</th><th></th></tr>
              </thead>
              <tbody>
                {accounts.map((a) => (
                  <tr key={a.id}>
                    <td><NetChip network={a.network as Network} /></td>
                    <td>
                      <div>{a.displayName}</div>
                      <div className="muted" style={{ fontSize: 12 }}>@{a.handle}</div>
                    </td>
                    <td><span className="pill ok">{a.status}</span></td>
                    <td>
                      <form action={disconnectAccountAction}>
                        <input type="hidden" name="id" value={a.id} />
                        <button className="btn danger small" type="submit">Disconnect</button>
                      </form>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        <div className="card">
          <h2>Connect a new account</h2>
          <ConnectForm />
        </div>
      </div>

      <div className="card" style={{ marginTop: 16 }}>
        <h2>Network capabilities</h2>
        <p className="muted" style={{ marginTop: -6 }}>
          What each network can do under the current configuration — the app honors these everywhere.
        </p>
        <table>
          <thead>
            <tr>
              <th>Network</th><th>Access</th><th>Publish</th><th>Comments</th>
              <th>Mentions</th><th>DMs</th><th>Analytics</th><th>Max chars</th><th>Notes</th>
            </tr>
          </thead>
          <tbody>
            {allNetworks().map((net) => {
              const c = cap(net);
              return (
                <tr key={net}>
                  <td><NetChip network={net} /></td>
                  <td><span className="pill muted">{ACCESS_LABEL[NETWORK_META[net].access]}</span></td>
                  <td>{yn(c.publish)}</td>
                  <td>{yn(c.inbox.comments)}</td>
                  <td>{yn(c.inbox.mentions)}</td>
                  <td>{yn(c.inbox.dms)}</td>
                  <td>{yn(c.analytics)}</td>
                  <td>{c.limits.maxChars.toLocaleString()}</td>
                  <td style={{ maxWidth: 260 }} className="muted">{c.notes.join(" ")}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}
