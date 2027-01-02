import { getServerByName, routePartykitRequest } from "partyserver";
import {
  verifyConnectToken,
  verifyContactCheckToken,
  verifyConversationTicket,
  verifyDeleteUserToken,
  verifyRenameUserToken,
  verifyVerificationUpdateToken,
} from "./auth";
import { handleMedia } from "./media";
import type { Env } from "./env";

// Durable Object classes must be exported from the Worker entry so Wrangler can
// bind them. Binding "Lobby" → /parties/lobby/*, "Main" → /parties/main/*.
export { LobbyServer } from "./lobby";
export { ConversationServer } from "./server";

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}

/**
 * GET /health: liveness for an uptime monitor. Unauthenticated on purpose and
 * touches nothing: no Durable Object, no R2, no secret.
 */
function health(): Response {
  return json({ ok: true, service: "privatechat-party", time: Date.now() });
}

/**
 * GET /internal/contact: asked by the Next.js API before it mints a room
 * ticket. Answers whether the two users in the signed token have an accepted
 * connection, which only the lobby knows.
 */
async function contactCheck(request: Request, env: Env): Promise<Response> {
  const header = request.headers.get("authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  let claims;
  try {
    claims = await verifyContactCheckToken(token, env.JWT_SECRET);
  } catch {
    return json({ error: "unauthorized" }, 401);
  }
  const lobby = await getServerByName(env.Lobby, "main");
  const contact = await lobby.isContact(claims.userId, claims.peerId);
  return json({ contact });
}

/**
 * POST /internal/delete-user: the Next.js API deleted an account. The lobby
 * erases the account's contacts, requests and lists, and every conversation it
 * was in (stored messages and media) is removed for the other person too.
 */
async function deleteUser(request: Request, env: Env): Promise<Response> {
  const header = request.headers.get("authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  let claims;
  try {
    claims = await verifyDeleteUserToken(token, env.JWT_SECRET);
  } catch {
    return json({ error: "unauthorized" }, 401);
  }
  const lobby = await getServerByName(env.Lobby, "main");
  const removed = await lobby.deleteUser(claims.userId);
  return json({ ok: true, conversations: removed });
}

/**
 * POST /internal/rename-user: the Next.js API changed an account's @username.
 * The lobby rewrites the copies of the name it keeps and tells who can see it.
 */
async function renameUser(request: Request, env: Env): Promise<Response> {
  const header = request.headers.get("authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  let claims;
  try {
    claims = await verifyRenameUserToken(token, env.JWT_SECRET);
  } catch {
    return json({ error: "unauthorized" }, 401);
  }
  const lobby = await getServerByName(env.Lobby, "main");
  await lobby.renameUser(claims.userId, claims.username);
  return json({ ok: true });
}

/**
 * POST /internal/verification-updated: the Next.js API changed a
 * conversation's verification. The lobby checks the two are still connected
 * and tells both (every open page) to re-read the status.
 */
async function verificationUpdated(request: Request, env: Env): Promise<Response> {
  const header = request.headers.get("authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  let claims;
  try {
    claims = await verifyVerificationUpdateToken(token, env.JWT_SECRET);
  } catch {
    return json({ error: "unauthorized" }, 401);
  }
  const lobby = await getServerByName(env.Lobby, "main");
  const sent = await lobby.notifyVerification(claims);
  return json({ ok: sent });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const { pathname } = new URL(request.url);

    if (pathname === "/health" && request.method === "GET") return health();
    if (pathname === "/internal/contact" && request.method === "GET") {
      return contactCheck(request, env);
    }
    if (pathname === "/internal/delete-user" && request.method === "POST") {
      return deleteUser(request, env);
    }
    if (pathname === "/internal/rename-user" && request.method === "POST") {
      return renameUser(request, env);
    }
    if (pathname === "/internal/verification-updated" && request.method === "POST") {
      return verificationUpdated(request, env);
    }

    // Encrypted media (R2) endpoints — handled before realtime routing.
    const media = await handleMedia(request, env);
    if (media) return media;

    const response = await routePartykitRequest(request, env as never, {
      // Reject bad tokens BEFORE the WebSocket upgrade. On success we return
      // nothing (let the upgrade proceed); the DO re-verifies the token in
      // onConnect to read identity. This avoids reconstructing the upgrade
      // request (which breaks the upgrade in workerd).
      onBeforeConnect: async (req, lobby) => {
        const token = new URL(req.url).searchParams.get("token") ?? "";
        try {
          // lobby.className is the DO BINDING name (see wrangler.jsonc).
          if (lobby.className === "Lobby") {
            await verifyConnectToken(token, env.JWT_SECRET);
          } else if (lobby.className === "Main") {
            const c = await verifyConversationTicket(token, env.JWT_SECRET);
            if (c.conversationId !== lobby.name) {
              return new Response("Forbidden", { status: 403 });
            }
          }
        } catch {
          return new Response("Unauthorized", { status: 401 });
        }
      },
    });
    return response ?? new Response("Not found", { status: 404 });
  },
};
