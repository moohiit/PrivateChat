import { jwtVerify } from "jose";
import {
  CONTACT_CHECK_AUDIENCE,
  DELETE_USER_AUDIENCE,
  RENAME_USER_AUDIENCE,
  VERIFICATION_UPDATE_AUDIENCE,
} from "../src/lib/protocol";

/**
 * Claims carried by the short-lived "connect token" that the Next.js (Vercel)
 * API mints after login and the browser passes to the Worker on connect. The
 * Worker verifies it here with the shared JWT secret. The Worker is never sent
 * a passphrase or a private key, only this identity assertion.
 */
export type ConnectClaims = {
  userId: string;
  username: string;
};

export async function verifyConnectToken(
  token: string,
  secret: string,
): Promise<ConnectClaims> {
  if (!token) throw new Error("missing token");
  if (!secret) throw new Error("missing JWT secret");

  const key = new TextEncoder().encode(secret);
  const { payload } = await jwtVerify(token, key);

  if (!payload.sub || typeof payload.username !== "string") {
    throw new Error("invalid token claims");
  }
  return { userId: payload.sub, username: payload.username };
}

/**
 * Claims in the conversation "ticket" minted by /api/conversation-token. Proves
 * the holder is a member of a specific conversation: the Vercel route recomputes
 * the conversation id from the session user + peer and only mints a ticket when
 * the lobby confirms the two have an accepted connection (see below).
 */
export type ConversationClaims = {
  userId: string;
  username: string;
  conversationId: string;
  peerId: string;
};

export async function verifyConversationTicket(
  token: string,
  secret: string,
): Promise<ConversationClaims> {
  if (!token) throw new Error("missing token");
  if (!secret) throw new Error("missing JWT secret");

  const key = new TextEncoder().encode(secret);
  const { payload } = await jwtVerify(token, key);

  if (
    !payload.sub ||
    typeof payload.username !== "string" ||
    typeof payload.cid !== "string" ||
    typeof payload.peer !== "string"
  ) {
    throw new Error("invalid ticket claims");
  }
  return {
    userId: payload.sub,
    username: payload.username,
    conversationId: payload.cid,
    peerId: payload.peer,
  };
}

/**
 * Server-to-server question from the Next.js API: "have these two users
 * accepted a chat request?". The token is signed with the shared secret and
 * carries its own audience, so a connect token or a conversation ticket (which
 * browsers hold) cannot be replayed against this endpoint, and this token is
 * useless as either of those.
 */
export async function verifyContactCheckToken(
  token: string,
  secret: string,
): Promise<{ userId: string; peerId: string }> {
  if (!token) throw new Error("missing token");
  if (!secret) throw new Error("missing JWT secret");

  const key = new TextEncoder().encode(secret);
  const { payload } = await jwtVerify(token, key, {
    audience: CONTACT_CHECK_AUDIENCE,
  });

  if (!payload.sub || typeof payload.peer !== "string" || !payload.peer) {
    throw new Error("invalid contact-check claims");
  }
  return { userId: payload.sub, peerId: payload.peer };
}

/**
 * Server-to-server: the Next.js API deleted this account and asks the Worker
 * to erase what it holds for it. Own audience, 30-second token.
 */
export async function verifyDeleteUserToken(token: string, secret: string): Promise<{ userId: string }> {
  if (!token) throw new Error("missing token");
  if (!secret) throw new Error("missing JWT secret");
  const { payload } = await jwtVerify(token, new TextEncoder().encode(secret), {
    audience: DELETE_USER_AUDIENCE,
  });
  if (!payload.sub) throw new Error("invalid delete-user claims");
  return { userId: payload.sub };
}

const USERNAME = /^[A-Za-z0-9_]{3,20}$/;

/**
 * Server-to-server: the Next.js API changed this account's @username and asks
 * the Worker to update the copies it keeps. Own audience, 30-second token.
 */
export async function verifyRenameUserToken(
  token: string,
  secret: string,
): Promise<{ userId: string; username: string }> {
  if (!token) throw new Error("missing token");
  if (!secret) throw new Error("missing JWT secret");
  const { payload } = await jwtVerify(token, new TextEncoder().encode(secret), {
    audience: RENAME_USER_AUDIENCE,
  });
  if (!payload.sub || typeof payload.username !== "string" || !USERNAME.test(payload.username)) {
    throw new Error("invalid rename-user claims");
  }
  return { userId: payload.sub, username: payload.username };
}

const VERIFICATION_STATUS = new Set(["NOT_VERIFIED", "PARTIALLY_VERIFIED", "MUTUALLY_VERIFIED"]);

export type VerificationUpdateClaims = {
  userId: string;
  peerId: string;
  conversationId: string;
  status: "NOT_VERIFIED" | "PARTIALLY_VERIFIED" | "MUTUALLY_VERIFIED";
  updatedAt: string | null;
};

/**
 * Server-to-server: a conversation's verification state changed and the two
 * participants' pages should re-read it. Own audience, 30-second token. It
 * carries no code and no HMAC, only the state both may see.
 */
export async function verifyVerificationUpdateToken(
  token: string,
  secret: string,
): Promise<VerificationUpdateClaims> {
  if (!token) throw new Error("missing token");
  if (!secret) throw new Error("missing JWT secret");
  const { payload } = await jwtVerify(token, new TextEncoder().encode(secret), {
    audience: VERIFICATION_UPDATE_AUDIENCE,
  });
  if (
    !payload.sub ||
    typeof payload.peer !== "string" ||
    !payload.peer ||
    typeof payload.cid !== "string" ||
    !/^[0-9a-f]{32}$/.test(payload.cid) ||
    typeof payload.status !== "string" ||
    !VERIFICATION_STATUS.has(payload.status) ||
    (payload.updatedAt !== null && typeof payload.updatedAt !== "string")
  ) {
    throw new Error("invalid verification-update claims");
  }
  return {
    userId: payload.sub,
    peerId: payload.peer,
    conversationId: payload.cid,
    status: payload.status as VerificationUpdateClaims["status"],
    updatedAt: (payload.updatedAt as string | null) ?? null,
  };
}
