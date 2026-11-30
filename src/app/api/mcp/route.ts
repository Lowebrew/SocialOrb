// MCP endpoint for AI assistants: POST /api/mcp with `Authorization: Bearer
// so_pat_…` (a personal access token from Settings). Stateless: every request is
// authenticated on its own and served by a fresh server for that token's actor.
// Not found at all unless the operator sets MCP_ENABLED.

import { createMcpHandler } from "@modelcontextprotocol/server";
import { buildMcpServer } from "@/lib/ai/mcp-server";
import { isAiAccessEnabled, takeRequestSlot, verifyApiToken } from "@/lib/ai/tokens";
import type { Actor } from "@/lib/core/posts";
import { logger } from "@/lib/log";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const log = logger("mcp");

const handler = createMcpHandler(
  (ctx) => {
    const actor = ctx.authInfo?.extra?.actor as Actor | undefined;
    if (!actor) throw new Error("MCP request reached the server without an authenticated actor.");
    return buildMcpServer(actor);
  },
  {
    responseMode: "json",
    maxRequestBodySize: 1024 * 1024,
    onerror: (err) => log.warn("request rejected or failed", { err: err.message }),
  },
);

function jsonError(status: number, message: string, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify({ error: message }), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...headers },
  });
}

async function handle(request: Request): Promise<Response> {
  if (!isAiAccessEnabled()) return jsonError(404, "Not found.");

  const match = /^Bearer\s+(\S+)\s*$/i.exec(request.headers.get("authorization") ?? "");
  const challenge = (error: string) => ({ "WWW-Authenticate": `Bearer realm="SocialOrb", error="invalid_token", error_description="${error.replace(/"/g, "'")}"` });
  if (!match) {
    return jsonError(401, "Send a SocialOrb access token as `Authorization: Bearer <token>`. Create one under Settings.", {
      "WWW-Authenticate": 'Bearer realm="SocialOrb"',
    });
  }
  const check = await verifyApiToken(match[1]);
  if (!check.actor) return jsonError(401, check.error, challenge(check.error));
  if (!takeRequestSlot(check.tokenId)) return jsonError(429, "Too many requests for this token. Try again in a minute.", { "Retry-After": "60" });

  return handler.fetch(request, {
    authInfo: {
      token: check.tokenId, // the token's id: the secret itself goes no further than this function
      clientId: check.tokenId,
      scopes: ["drafts"],
      expiresAt: Math.floor(check.expiresAt.getTime() / 1000),
      extra: { actor: check.actor },
    },
  });
}

export { handle as GET, handle as POST, handle as DELETE };
