import { prisma } from "@/lib/db/client";
import { getAdapter, NETWORK_META, allNetworks, isLive } from "@/lib/adapters";
import type { Capabilities, Network } from "@/lib/shared/types";
import { NETWORKS } from "@/lib/shared/types";
import { can } from "@/lib/auth/permissions";
import { requirePageContext } from "@/lib/auth/workspace";
import { NetChip } from "../_components/NetChip";
import { ActionForm, SubmitButton } from "../_components/ActionForm";
import { ConnectForm } from "./_ConnectForm";
import { disconnectAccountAction } from "@/app/actions/accounts";
import { isBlueskyOAuthEnabled } from "@/lib/adapters/bluesky-oauth";

function cap(net: Network): Capabilities {
  return getAdapter(net).capabilities();
}

function yn(v: boolean) {
  return v ? <span className="pill ok">yes</span> : <span className="pill muted">no</span>;
}

function networkLabel(key: string): string {
  return (NETWORKS as readonly string[]).includes(key) ? NETWORK_META[key as Network].label : key;
}

// "/accounts?error=<network>_<reason>" -> a readable message.
function oauthErrorMessage(error: string): string {
  if (error === "meta_not_configured") return "Meta OAuth isn't configured (set FACEBOOK_APP_ID / FACEBOOK_APP_SECRET).";
  const [net, ...rest] = error.split("_");
  const reason = rest.join("_");
  const label = net === "meta" ? "Meta" : networkLabel(net);
  switch (reason) {
    case "not_configured":
      return `${label} OAuth isn't configured — set its client id/secret (see .env.example).`;
    case "forbidden":
      return "Only admins can connect accounts.";
    case "state_mismatch":
      return "Connect failed: the sign-in link expired or was started from another session. Try again.";
    case "denied":
      return `${label} sign-in was cancelled or denied.`;
    case "no_channel":
      return "That Google account has no YouTube channel.";
    case "handle_required":
      return "Enter your Bluesky handle (e.g. yourname.bsky.social) to sign in.";
    case "handle_not_found":
      return "Couldn't find that Bluesky handle or its server. Check the spelling and try again.";
    case "oauth_failed":
      return `${label} sign-in didn't complete. Try again.`;
    case "no_refresh_token":
      return `${label} didn't grant offline access — remove SocialTroll from the account's connected apps and try again.`;
    default:
      return `Connect failed: ${error.replace(/_/g, " ")}.`;
  }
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
  const accounts = await prisma.socialAccount.findMany({
    where: { workspaceId },
    orderBy: [{ status: "asc" }, { createdAt: "asc" }],
  });
  const { ok, error } = await searchParams;
  const isAdmin = can(role, "manage_accounts");

  return (
    <>
      <div className="pagehead">
        <h1>Accounts</h1>
        <p>Connect the networks you manage. Credentials are encrypted at rest (AES-256-GCM).</p>
      </div>

      {ok?.startsWith("meta_connected_") ? (
        <div className="okbox">Connected {ok.replace("meta_connected_", "")} Meta account(s) via OAuth.</div>
      ) : ok?.endsWith("_connected") ? (
        <div className="okbox">{networkLabel(ok.replace(/_connected$/, ""))} account connected via OAuth.</div>
      ) : null}
      {error && <div className="errbox">{oauthErrorMessage(error)}</div>}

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
                      {a.status === "connected" && a.syncError && (
                        <div style={{ fontSize: 11, color: "var(--danger)", maxWidth: 260 }}>{a.syncError}</div>
                      )}
                    </td>
                    <td><span className={`pill ${a.status === "connected" ? "ok" : "muted"}`}>{a.status}</span></td>
                    <td>
                      {isAdmin && a.status !== "disconnected" && (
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
            <ConnectForm live={Object.fromEntries(allNetworks().map((n) => [n, isLive(n)]))} blueskyOAuth={isBlueskyOAuthEnabled()} />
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
