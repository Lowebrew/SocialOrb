import { prisma } from "@/lib/db/client";
import { getAdapter, NETWORK_META, allNetworks, isLive } from "@/lib/adapters";
import type { Capabilities, Network } from "@/lib/shared/types";
import { can } from "@/lib/auth/permissions";
import { requirePageContext } from "@/lib/auth/workspace";
import { NetChip } from "../_components/NetChip";
import { ActionForm, SubmitButton } from "../_components/ActionForm";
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

export default async function AccountsPage({
  searchParams,
}: {
  searchParams: Promise<{ ok?: string; error?: string }>;
}) {
  const { workspaceId, role } = await requirePageContext();
  const accounts = await prisma.socialAccount.findMany({ where: { workspaceId }, orderBy: { createdAt: "asc" } });
  const { ok, error } = await searchParams;
  const isAdmin = can(role, "manage_accounts");

  return (
    <>
      <div className="pagehead">
        <h1>Accounts</h1>
        <p>Connect the networks you manage. Credentials are encrypted at rest (AES-256-GCM).</p>
      </div>

      {ok === "reddit_connected" && <div className="okbox">Reddit account connected via OAuth.</div>}
      {ok === "x_connected" && <div className="okbox">X account connected via OAuth.</div>}
      {ok?.startsWith("meta_connected_") && (
        <div className="okbox">Connected {ok.replace("meta_connected_", "")} Meta account(s) via OAuth.</div>
      )}
      {error && (
        <div className="errbox">
          {error === "reddit_not_configured"
            ? "Reddit OAuth isn't configured (set REDDIT_CLIENT_ID / REDDIT_CLIENT_SECRET)."
            : error === "meta_not_configured"
            ? "Meta OAuth isn't configured (set FACEBOOK_APP_ID / FACEBOOK_APP_SECRET)."
            : error === "x_not_configured"
            ? "X OAuth isn't configured (set X_CLIENT_ID / X_CLIENT_SECRET)."
            : error.endsWith("_forbidden")
            ? "Only admins can connect accounts."
            : error.endsWith("_state_mismatch")
            ? "Connect failed: the sign-in link expired or was started from another session. Try again."
            : `Connect failed: ${error.replace(/_/g, " ")}.`}
        </div>
      )}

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
                      {isAdmin && (
                        <ActionForm action={disconnectAccountAction}>
                          <input type="hidden" name="id" value={a.id} />
                          <SubmitButton className="btn danger small">Disconnect</SubmitButton>
                        </ActionForm>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        <div className="card">
          <h2>Connect a new account</h2>
          {isAdmin ? (
            <ConnectForm redditLive={isLive("reddit")} metaLive={isLive("facebook")} xLive={isLive("x")} />
          ) : (
            <div className="notice warn">Only admins can connect or disconnect accounts.</div>
          )}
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
