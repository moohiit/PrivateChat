import { NextResponse } from "next/server";
import { SignJWT } from "jose";
import { getSession, type SessionUser } from "./session";
import { conversationId as deriveConversationId } from "./conversation-id";
import { checkContact } from "./contacts";
import { getUserById } from "./users";
import { env } from "./env";
import { partyHttpOrigin } from "./party-host";
import { clientIp, rateLimit } from "./rate-limit";
import { VERIFICATION_UPDATE_AUDIENCE } from "./protocol";
import {
  MESSAGES,
  VerificationError,
  type Participants,
  type VerificationState,
} from "./verification";

/**
 * Shared plumbing for /api/conversations/[conversationId]/verification/*.
 *
 * Who is asking always comes from the session cookie. The browser also names
 * the other participant (a conversation id is an HMAC of the two user ids and
 * cannot be reversed), and that claim is checked twice: the id recomputed from
 * (session user, peer) must equal the id in the path, and the lobby must
 * confirm the two have an accepted connection. Anything else is refused with
 * the same "not found" answer, so outsiders learn nothing about a conversation
 * or its codes.
 */

export type ApiError = {
  success: false;
  error: { code: string; message: string; attemptsLeft?: number; retryAfterMs?: number };
};

export function fail(
  status: number,
  code: string,
  message: string,
  extra: Partial<ApiError["error"]> = {},
): NextResponse<ApiError> {
  return NextResponse.json(
    { success: false, error: { code, message, ...extra } },
    { status, headers: { "cache-control": "no-store" } },
  );
}

export function ok<T extends object>(body: T): NextResponse<{ success: true } & T> {
  return NextResponse.json({ success: true, ...body }, { headers: { "cache-control": "no-store" } });
}

const CID = /^[0-9a-f]{32}$/;
const USER_ID = /^[A-Za-z0-9_-]{1,64}$/;

export type Authorized = { session: SessionUser; participants: Participants };

/** Session + membership. Returns a ready error response on failure. */
export async function authorize(
  rawConversationId: string,
  rawPeer: unknown,
): Promise<Authorized | NextResponse<ApiError>> {
  const session = await getSession();
  if (!session) return fail(401, "UNAUTHORIZED", "Sign in again.");

  const notFound = () => fail(404, "NOT_FOUND", "This conversation was not found.");
  if (!CID.test(rawConversationId)) return fail(400, "INVALID_REQUEST", "Invalid conversation.");
  if (typeof rawPeer !== "string" || !USER_ID.test(rawPeer) || rawPeer === session.userId) {
    return fail(400, "INVALID_REQUEST", "Invalid conversation.");
  }
  if (deriveConversationId(env.JWT_SECRET, session.userId, rawPeer) !== rawConversationId) {
    return notFound();
  }
  if (!(await getUserById(session.userId))) return fail(401, "UNAUTHORIZED", "Sign in again.");
  if (!(await getUserById(rawPeer))) return notFound();

  const contact = await checkContact(session.userId, rawPeer);
  if (contact === "unavailable") {
    return fail(503, "UNAVAILABLE", "The chat server is not reachable. Try again in a moment.");
  }
  if (contact !== "connected") return notFound();

  return {
    session,
    participants: { conversationId: rawConversationId, me: session.userId, peer: rawPeer },
  };
}

/**
 * Applies several limits at once (per user, per conversation, per IP). The
 * first one exceeded answers 429 with when to retry.
 */
export async function limit(
  req: Request,
  rules: { key: string; limit: number; windowMs: number }[],
): Promise<NextResponse<ApiError> | null> {
  for (const r of rules) {
    const key = r.key.replace("{ip}", clientIp(req));
    const res = await rateLimit(key, r.limit, r.windowMs);
    if (!res.ok) {
      return fail(429, "RATE_LIMITED", "Too many tries. Wait a moment and try again.", {
        retryAfterMs: res.retryAfterMs,
      });
    }
  }
  return null;
}

const STATUS_FOR: Record<VerificationError["code"], number> = {
  INVALID_CODE: 400,
  INVALID_FORMAT: 400,
  CHALLENGE_EXPIRED: 410,
  CHALLENGE_REVOKED: 410,
  TOO_MANY_ATTEMPTS: 423,
  NO_ACTIVE_CHALLENGE: 404,
  DUPLICATE_REQUEST: 409,
};

/** Known verification errors become their answer; anything else is a plain 500. */
export function failFrom(err: unknown): NextResponse<ApiError> {
  if (err instanceof VerificationError) {
    return fail(STATUS_FOR[err.code], err.code, MESSAGES[err.code], {
      ...(err.attemptsLeft !== undefined ? { attemptsLeft: err.attemptsLeft } : {}),
    });
  }
  // Never echo the exception: it could carry SQL or internals.
  console.error("verification: unexpected error", err instanceof Error ? err.name : typeof err);
  return fail(500, "SERVER_ERROR", "Something went wrong. Try again.");
}

export function notConfigured(): NextResponse<ApiError> {
  return fail(503, "NOT_CONFIGURED", "Conversation verification is not set up on this server yet.");
}

/**
 * Tells both participants' open pages (every device) that the state changed,
 * through the lobby socket they already hold. The event carries only the
 * conversation id, the overall status and when it changed: never a code, an
 * HMAC or account details. Best effort: pages also re-read the status API,
 * which stays the source of truth.
 */
export async function announce(p: Participants, state: VerificationState): Promise<void> {
  try {
    const token = await new SignJWT({
      cid: p.conversationId,
      peer: p.peer,
      status: state.status,
      updatedAt: state.updatedAt,
    })
      .setProtectedHeader({ alg: "HS256" })
      .setSubject(p.me)
      .setAudience(VERIFICATION_UPDATE_AUDIENCE)
      .setIssuedAt()
      .setExpirationTime("30s")
      .sign(new TextEncoder().encode(env.JWT_SECRET));
    await fetch(`${partyHttpOrigin(env.NEXT_PUBLIC_PARTYKIT_HOST)}/internal/verification-updated`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
      cache: "no-store",
      signal: AbortSignal.timeout(4000),
    });
  } catch {
    /* pages fall back to the status API */
  }
}
