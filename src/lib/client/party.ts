"use client";

import PartySocket from "partysocket";
import { PARTY_HOST as HOST } from "@/lib/party-host";

/**
 * Browser-side connection helpers for the realtime Worker. Each (re)connect
 * fetches a fresh short-lived token from the Vercel API, so the Worker can
 * re-verify the session even after the previous token expires.
 */

async function getConnectToken(): Promise<string> {
  const res = await fetch("/api/connect-token", { method: "POST" });
  if (!res.ok) throw new Error("failed to obtain connect token");
  const { token } = (await res.json()) as { token: string };
  return token;
}

/** Connect to the shared presence lobby. */
export function createLobbySocket(): PartySocket {
  return new PartySocket({
    host: HOST,
    party: "lobby",
    room: "main",
    query: async () => ({ token: await getConnectToken() }),
  });
}

/** The API will not issue a ticket for this chat (no accepted connection, or a block). */
class TicketRefused extends Error {}

async function getConversationToken(peerUserId: string): Promise<string> {
  const res = await fetch("/api/conversation-token", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ peerUserId }),
  });
  if (res.status === 403 || res.status === 404) throw new TicketRefused("chat unavailable");
  if (!res.ok) throw new Error("failed to obtain conversation ticket");
  const { token } = (await res.json()) as { token: string };
  return token;
}

/**
 * Connect to a conversation room (the "main" party), authorized per peer.
 * When the API refuses a ticket outright (403/404) `onRefused` is called and
 * the socket stops retrying; a temporary failure keeps retrying as before.
 */
export function createConversationSocket(
  conversationId: string,
  peerUserId: string,
  onRefused?: () => void,
): PartySocket {
  const socket: PartySocket = new PartySocket({
    host: HOST,
    party: "main",
    room: conversationId,
    query: async () => {
      try {
        return { token: await getConversationToken(peerUserId) };
      } catch (err) {
        if (err instanceof TicketRefused) {
          onRefused?.();
          setTimeout(() => socket.close(), 0);
        }
        throw err;
      }
    },
  });
  return socket;
}
