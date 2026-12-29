import type { LobbyServerMessage, PresenceUser } from "../src/lib/protocol";

/**
 * Chat requests and queued notices, as the lobby keeps them in Durable Object
 * storage. The rules live here as plain functions (no storage, no sockets) so
 * scripts/requests-check.ts can test them without a Worker.
 *
 * Why storage: the lobby object is evicted from memory once everyone has
 * disconnected, which on a quiet site happens all the time. A request to
 * someone who is offline has to survive that.
 *
 * Why limits: the lobby cannot ask the database whether an id belongs to an
 * account, so it accepts a request to any well-formed id. The limits bound
 * what one account can make it store, and the expiry clears what nobody
 * answers.
 */

/** A request waiting for its target to answer (kept under the target). */
export type StoredRequest = PresenceUser & { at: number };

/** The same request seen from its sender (kept under the sender). */
export type SentRequest = { to: string; at: number };

/** A notice kept for someone who was offline when it was sent. */
export type QueuedNotice = { msg: LobbyServerMessage; at: number };

/** Unanswered requests and undelivered notices are dropped after 30 days. */
export const ENTRY_TTL_MS = 30 * 24 * 60 * 60 * 1000;
/** Requests one person can have waiting for their answer. */
export const MAX_INCOMING = 50;
/** Unanswered requests one person can have sent. */
export const MAX_OUTGOING = 25;
/** Notices kept for one offline person; the oldest are dropped first. */
export const MAX_QUEUED = 50;

// Account ids are UUIDs (src/lib/ids.ts). The check is looser than that on
// purpose: it only has to keep storage keys short and plain.
const USER_ID = /^[A-Za-z0-9_-]{1,64}$/;

export function isUserId(value: unknown): value is string {
  return typeof value === "string" && USER_ID.test(value);
}

/**
 * What was read from storage, minus anything malformed or older than the
 * expiry. `changed` says whether the stored list needs rewriting.
 */
export function liveEntries<T extends { at: number }>(
  raw: unknown,
  now: number,
): { list: T[]; changed: boolean } {
  if (raw === undefined || raw === null) return { list: [], changed: false };
  if (!Array.isArray(raw)) return { list: [], changed: true };
  const list = raw.filter(
    (e): e is T =>
      !!e &&
      typeof e === "object" &&
      typeof (e as { at?: unknown }).at === "number" &&
      now - (e as { at: number }).at < ENTRY_TTL_MS,
  );
  return { list, changed: list.length !== raw.length };
}

export type SendDecision =
  /** Not allowed; tell the sender why. */
  | { action: "refuse"; message: string }
  /** Already waiting for the same person: nothing to store, confirm again. */
  | { action: "ack" }
  /** The other person asked first, so sending back is the same as accepting. */
  | { action: "accept" }
  /** A new request: store both sides of it. */
  | { action: "store"; incoming: StoredRequest[]; sent: SentRequest[] };

/** What to do with a "request:send" from `from` to `toUserId`. */
export function decideSend(input: {
  from: PresenceUser;
  toUserId: string;
  alreadyContact: boolean;
  /** Requests waiting for the target. */
  theirIncoming: StoredRequest[];
  /** Requests waiting for the sender. */
  myIncoming: StoredRequest[];
  /** Requests the sender has out. */
  mySent: SentRequest[];
  now: number;
}): SendDecision {
  const { from, toUserId, theirIncoming, myIncoming, mySent, now } = input;

  if (!isUserId(toUserId) || toUserId === from.userId) {
    return { action: "refuse", message: "Invalid request target." };
  }
  if (input.alreadyContact) {
    return {
      action: "refuse",
      message: "You are already connected with this person.",
    };
  }
  if (myIncoming.some((r) => r.userId === toUserId)) {
    return { action: "accept" };
  }
  if (theirIncoming.some((r) => r.userId === from.userId)) {
    return { action: "ack" };
  }
  if (mySent.length >= MAX_OUTGOING) {
    return {
      action: "refuse",
      message:
        "You have too many unanswered requests. Wait for a reply before sending more.",
    };
  }
  if (theirIncoming.length >= MAX_INCOMING) {
    return {
      action: "refuse",
      message: "This person cannot receive more requests right now.",
    };
  }
  return {
    action: "store",
    incoming: [
      ...theirIncoming,
      { userId: from.userId, username: from.username, at: now },
    ],
    sent: [...mySent, { to: toUserId, at: now }],
  };
}

/** Add a notice to someone's queue, keeping only the newest MAX_QUEUED. */
export function pushQueued(
  queue: QueuedNotice[],
  msg: LobbyServerMessage,
  now: number,
): QueuedNotice[] {
  return [...queue, { msg, at: now }].slice(-MAX_QUEUED);
}

/** A stored request as the browser sees it (no timestamp). */
export function toPresenceUser(r: StoredRequest): PresenceUser {
  return { userId: r.userId, username: r.username };
}
