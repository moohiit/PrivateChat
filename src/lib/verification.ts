import { createHash, createHmac, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import { db } from "./db";

/**
 * Conversation verification: one participant generates a temporary six-digit
 * code, reads it to the other over another channel (a call, SMS), and the
 * other enters it in the same conversation. A correct entry records that the
 * entering participant (the verifier) confirmed the code of the generating one.
 *
 * Verification is directional. A -> B and B -> A are separate records; the
 * conversation is MUTUALLY_VERIFIED only when both exist.
 *
 * What this proves: the person who typed the code got it from the person who
 * generated it, through whatever channel they used. It does not prove who holds
 * the encryption keys; that is what the safety number is for, and the two stay
 * separate.
 *
 * Storage (Turso, the existing database):
 *  - the code is never stored: only HMAC-SHA-256(VERIFICATION_CODE_SECRET,
 *    challenge id, conversation, direction, code). The secret lives outside the
 *    database, so a copy of the database cannot be brute-forced over the
 *    million possible codes;
 *  - a record keeps a fingerprint of both public keys at verification time. If
 *    either key later differs, the record no longer counts (reset by the
 *    backend, never by the browser).
 * Server only.
 */

export type ChallengeStatus = "PENDING" | "VERIFIED" | "EXPIRED" | "REVOKED" | "LOCKED";
export type ConversationVerificationStatus =
  | "NOT_VERIFIED"
  | "PARTIALLY_VERIFIED"
  | "MUTUALLY_VERIFIED";
export type DirectionStatus = "VERIFIED" | "PENDING" | "NOT_VERIFIED";

export type VerificationDirection = {
  generatorId: string;
  verifierId: string;
  status: DirectionStatus;
  /** When the direction was verified (VERIFIED only). */
  verifiedAt: string | null;
  /** When the waiting code stops working (PENDING only). */
  expiresAt: string | null;
};

export type VerificationState = {
  conversationId: string;
  status: ConversationVerificationStatus;
  directions: VerificationDirection[];
  updatedAt: string | null;
};

export type VerificationConfig = {
  ttlMs: number;
  maxAttempts: number;
};

const CODE = /^\d{6}$/;

function intFromEnv(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name];
  const n = raw ? Number(raw) : NaN;
  return Number.isInteger(n) && n >= min && n <= max ? n : fallback;
}

/** Lifetime and attempt limit, configurable on the server. */
export function verificationConfig(): VerificationConfig {
  return {
    // 5 minutes by default; 1 to 30 minutes allowed.
    ttlMs: intFromEnv("VERIFICATION_CODE_TTL_SECONDS", 300, 60, 1800) * 1000,
    maxAttempts: intFromEnv("VERIFICATION_MAX_ATTEMPTS", 5, 1, 10),
  };
}

/**
 * The HMAC key. A separate secret from JWT_SECRET (sessions, conversation ids)
 * and from every encryption key. Null when it is not set: the feature then
 * answers "not configured" instead of falling back to a weaker key.
 */
export function verificationSecret(): string | null {
  const s = process.env.VERIFICATION_CODE_SECRET;
  return s && s.length >= 32 ? s : null;
}

/** A six-digit code from the OS CSPRNG; leading zeros are kept. */
export function generateVerificationCode(): string {
  return randomInt(0, 1_000_000).toString().padStart(6, "0");
}

export function isCodeFormat(code: unknown): code is string {
  return typeof code === "string" && CODE.test(code);
}

/** HMAC of a code, bound to its challenge, conversation and direction. */
export function hashVerificationCode(
  secret: string,
  c: { id: string; conversationId: string; generatedBy: string; intendedFor: string },
  code: string,
): string {
  return createHmac("sha256", secret)
    .update(`v1:${c.id}:${c.conversationId}:${c.generatedBy}:${c.intendedFor}:${code}`)
    .digest("hex");
}

function sameHmac(a: string, b: string): boolean {
  const x = Buffer.from(a, "hex");
  const y = Buffer.from(b, "hex");
  return x.length === y.length && x.length > 0 && timingSafeEqual(x, y);
}

function keyFingerprint(publicKey: string): string {
  return createHash("sha256").update(publicKey).digest("hex");
}

/* ------------------------------ Tables -------------------------------- */

const TABLES = [
  `CREATE TABLE IF NOT EXISTS chat_verification_challenges (
    id              TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL,
    generated_by    TEXT NOT NULL,
    intended_for    TEXT NOT NULL,
    code_hmac       TEXT NOT NULL,
    status          TEXT NOT NULL CHECK (status IN ('PENDING','VERIFIED','EXPIRED','REVOKED','LOCKED')),
    attempts        INTEGER NOT NULL DEFAULT 0,
    max_attempts    INTEGER NOT NULL,
    request_id      TEXT,
    expires_at      INTEGER NOT NULL,
    verified_at     INTEGER,
    revoked_at      INTEGER,
    created_at      INTEGER NOT NULL,
    CHECK (generated_by <> intended_for)
  )`,
  `CREATE INDEX IF NOT EXISTS cvc_direction ON chat_verification_challenges (conversation_id, generated_by, created_at)`,
  `CREATE INDEX IF NOT EXISTS cvc_intended ON chat_verification_challenges (intended_for)`,
  `CREATE INDEX IF NOT EXISTS cvc_status_expiry ON chat_verification_challenges (status, expires_at)`,
  // At most one waiting code per conversation and direction.
  `CREATE UNIQUE INDEX IF NOT EXISTS cvc_one_pending ON chat_verification_challenges (conversation_id, generated_by) WHERE status = 'PENDING'`,
  `CREATE UNIQUE INDEX IF NOT EXISTS cvc_request ON chat_verification_challenges (generated_by, request_id) WHERE request_id IS NOT NULL`,
  `CREATE TABLE IF NOT EXISTS chat_verification_records (
    id                TEXT PRIMARY KEY,
    conversation_id   TEXT NOT NULL,
    verifier_id       TEXT NOT NULL,
    code_generator_id TEXT NOT NULL,
    challenge_id      TEXT NOT NULL UNIQUE REFERENCES chat_verification_challenges(id),
    verifier_key_fp   TEXT NOT NULL,
    generator_key_fp  TEXT NOT NULL,
    verified_at       INTEGER NOT NULL,
    status            TEXT NOT NULL CHECK (status IN ('VALID','RESET')),
    CHECK (verifier_id <> code_generator_id)
  )`,
  `CREATE INDEX IF NOT EXISTS cvr_direction ON chat_verification_records (conversation_id, code_generator_id, verifier_id, status)`,
];

let ready: Promise<void> | null = null;

/** Creates the two tables on first use (they are also in src/db/schema.sql). */
export function ensureVerificationTables(): Promise<void> {
  ready ??= (async () => {
    for (const sql of TABLES) await db.execute(sql);
  })().catch((err) => {
    ready = null;
    throw err;
  });
  return ready;
}

/* ------------------------------ Results ------------------------------- */

export type VerificationErrorCode =
  | "INVALID_CODE"
  | "INVALID_FORMAT"
  | "CHALLENGE_EXPIRED"
  | "CHALLENGE_REVOKED"
  | "TOO_MANY_ATTEMPTS"
  | "NO_ACTIVE_CHALLENGE"
  | "DUPLICATE_REQUEST";

export class VerificationError extends Error {
  constructor(
    readonly code: VerificationErrorCode,
    message: string,
    readonly attemptsLeft?: number,
  ) {
    super(message);
  }
}

export const MESSAGES: Record<VerificationErrorCode, string> = {
  INVALID_CODE: "The verification code is incorrect.",
  INVALID_FORMAT: "Enter the 6-digit code.",
  CHALLENGE_EXPIRED: "This verification code has expired. Ask for a new code.",
  CHALLENGE_REVOKED: "This verification code was cancelled. Ask for a new code.",
  TOO_MANY_ATTEMPTS: "This verification code has been locked. Ask for a new code.",
  NO_ACTIVE_CHALLENGE: "There is no code to enter yet. Ask the other person to generate one.",
  DUPLICATE_REQUEST: "This code was already generated. Generate a new one.",
};

type ChallengeRow = {
  id: string;
  conversation_id: string;
  generated_by: string;
  intended_for: string;
  code_hmac: string;
  status: ChallengeStatus;
  attempts: number;
  max_attempts: number;
  expires_at: number;
  verified_at: number | null;
  created_at: number;
};

const iso = (ms: number | null | undefined) => (ms == null ? null : new Date(Number(ms)).toISOString());

/* ----------------------------- Generate ------------------------------- */

export type Participants = { conversationId: string; me: string; peer: string };

/**
 * A new code from `me` for `peer`. Any waiting code in the same direction is
 * revoked (or marked expired) in the same write batch, and a unique index
 * keeps a single waiting code per direction even if two requests race.
 * Returns the plaintext code: the only time it leaves the server.
 */
export async function createChallenge(
  p: Participants,
  opts: { requestId?: string | null; now?: number; secret: string; config?: VerificationConfig },
): Promise<{ id: string; code: string; status: "PENDING"; expiresAt: string }> {
  await ensureVerificationTables();
  const now = opts.now ?? Date.now();
  const config = opts.config ?? verificationConfig();
  const requestId = opts.requestId ?? null;

  if (requestId) {
    const dup = await db.execute({
      sql: "SELECT 1 FROM chat_verification_challenges WHERE generated_by = ? AND request_id = ?",
      args: [p.me, requestId],
    });
    if (dup.rows.length) throw new VerificationError("DUPLICATE_REQUEST", MESSAGES.DUPLICATE_REQUEST);
  }

  const id = randomUUID();
  const code = generateVerificationCode();
  const codeHmac = hashVerificationCode(
    opts.secret,
    { id, conversationId: p.conversationId, generatedBy: p.me, intendedFor: p.peer },
    code,
  );
  const expiresAt = now + config.ttlMs;

  const replace = () =>
    db.batch(
      [
        {
          sql: `UPDATE chat_verification_challenges
                SET status = CASE WHEN expires_at <= ? THEN 'EXPIRED' ELSE 'REVOKED' END,
                    revoked_at = CASE WHEN expires_at <= ? THEN NULL ELSE ? END
                WHERE conversation_id = ? AND generated_by = ? AND status = 'PENDING'`,
          args: [now, now, now, p.conversationId, p.me],
        },
        {
          sql: `INSERT INTO chat_verification_challenges
                (id, conversation_id, generated_by, intended_for, code_hmac, status, attempts, max_attempts, request_id, expires_at, created_at)
                VALUES (?, ?, ?, ?, ?, 'PENDING', 0, ?, ?, ?, ?)`,
          args: [id, p.conversationId, p.me, p.peer, codeHmac, config.maxAttempts, requestId, expiresAt, now],
        },
      ],
      "write",
    );

  try {
    await replace();
  } catch (err) {
    // A concurrent request with the same id, or one that won the race for
    // the single waiting slot: the same request id is a duplicate; otherwise
    // try once more, now that the other batch has committed.
    if (requestId) {
      const dup = await db.execute({
        sql: "SELECT 1 FROM chat_verification_challenges WHERE generated_by = ? AND request_id = ?",
        args: [p.me, requestId],
      });
      if (dup.rows.length) throw new VerificationError("DUPLICATE_REQUEST", MESSAGES.DUPLICATE_REQUEST);
    }
    if (!/UNIQUE|constraint/i.test(String(err))) throw err;
    await replace();
  }

  // Now and then, drop challenges that ended long ago (see retention below).
  if (Math.random() < 0.05) void pruneChallenges(now).catch(() => {});

  return { id, code, status: "PENDING", expiresAt: new Date(expiresAt).toISOString() };
}

/** Revokes my own waiting code, if there is one. */
export async function revokeChallenge(p: Participants, now = Date.now()): Promise<boolean> {
  await ensureVerificationTables();
  const res = await db.execute({
    sql: `UPDATE chat_verification_challenges SET status = 'REVOKED', revoked_at = ?
          WHERE conversation_id = ? AND generated_by = ? AND status = 'PENDING' AND expires_at > ?
          RETURNING id`,
    args: [now, p.conversationId, p.me, now],
  });
  return res.rows.length > 0;
}

/* ----------------------------- Validate ------------------------------- */

/**
 * `me` enters the code `peer` generated. The challenge looked at is the newest
 * one in the direction peer -> me of this conversation, so a code from another
 * conversation, or one meant for someone else, can never match.
 *
 * A wrong code adds an attempt in one atomic UPDATE, and the challenge locks at
 * the limit. A right code flips PENDING -> VERIFIED with a guarded UPDATE and
 * writes the record in the same batch; of two simultaneous correct entries
 * only one can win the guard, and the record's unique challenge id stops a
 * second row.
 */
export async function validateChallenge(
  p: Participants,
  code: unknown,
  opts: { secret: string; now?: number },
): Promise<VerificationState> {
  await ensureVerificationTables();
  const now = opts.now ?? Date.now();
  if (!isCodeFormat(code)) throw new VerificationError("INVALID_FORMAT", MESSAGES.INVALID_FORMAT);

  const res = await db.execute({
    sql: `SELECT * FROM chat_verification_challenges
          WHERE conversation_id = ? AND generated_by = ? AND intended_for = ?
          ORDER BY created_at DESC, rowid DESC LIMIT 1`,
    args: [p.conversationId, p.peer, p.me],
  });
  const c = res.rows[0] as unknown as ChallengeRow | undefined;
  if (!c || c.status === "VERIFIED") {
    throw new VerificationError("NO_ACTIVE_CHALLENGE", MESSAGES.NO_ACTIVE_CHALLENGE);
  }
  if (c.status === "REVOKED") throw new VerificationError("CHALLENGE_REVOKED", MESSAGES.CHALLENGE_REVOKED);
  if (c.status === "LOCKED") throw new VerificationError("TOO_MANY_ATTEMPTS", MESSAGES.TOO_MANY_ATTEMPTS);
  if (c.status === "EXPIRED" || Number(c.expires_at) <= now) {
    if (c.status === "PENDING") {
      await db.execute({
        sql: "UPDATE chat_verification_challenges SET status = 'EXPIRED' WHERE id = ? AND status = 'PENDING'",
        args: [c.id],
      });
    }
    throw new VerificationError("CHALLENGE_EXPIRED", MESSAGES.CHALLENGE_EXPIRED);
  }
  if (Number(c.attempts) >= Number(c.max_attempts)) {
    await db.execute({
      sql: "UPDATE chat_verification_challenges SET status = 'LOCKED' WHERE id = ? AND status = 'PENDING'",
      args: [c.id],
    });
    throw new VerificationError("TOO_MANY_ATTEMPTS", MESSAGES.TOO_MANY_ATTEMPTS);
  }

  const expected = hashVerificationCode(
    opts.secret,
    { id: c.id, conversationId: c.conversation_id, generatedBy: c.generated_by, intendedFor: c.intended_for },
    code,
  );

  if (!sameHmac(expected, c.code_hmac)) {
    const bump = await db.execute({
      sql: `UPDATE chat_verification_challenges
            SET attempts = attempts + 1,
                status = CASE WHEN attempts + 1 >= max_attempts THEN 'LOCKED' ELSE status END
            WHERE id = ? AND status = 'PENDING'
            RETURNING attempts, max_attempts, status`,
      args: [c.id],
    });
    const row = bump.rows[0] as unknown as { attempts: number; max_attempts: number; status: string } | undefined;
    if (!row) throw new VerificationError("NO_ACTIVE_CHALLENGE", MESSAGES.NO_ACTIVE_CHALLENGE);
    if (row.status === "LOCKED") throw new VerificationError("TOO_MANY_ATTEMPTS", MESSAGES.TOO_MANY_ATTEMPTS);
    throw new VerificationError(
      "INVALID_CODE",
      MESSAGES.INVALID_CODE,
      Number(row.max_attempts) - Number(row.attempts),
    );
  }

  const keys = await publicKeys([p.me, p.peer]);
  const recordId = randomUUID();
  const out = await db.batch(
    [
      {
        sql: `UPDATE chat_verification_challenges SET status = 'VERIFIED', verified_at = ?
              WHERE id = ? AND status = 'PENDING' AND expires_at > ? AND attempts < max_attempts
              RETURNING id`,
        args: [now, c.id, now],
      },
      {
        sql: `INSERT OR IGNORE INTO chat_verification_records
              (id, conversation_id, verifier_id, code_generator_id, challenge_id, verifier_key_fp, generator_key_fp, verified_at, status)
              SELECT ?, ?, ?, ?, id, ?, ?, ?, 'VALID' FROM chat_verification_challenges
              WHERE id = ? AND status = 'VERIFIED' AND verified_at = ?`,
        args: [
          recordId,
          p.conversationId,
          p.me,
          p.peer,
          keys.get(p.me) ?? "",
          keys.get(p.peer) ?? "",
          now,
          c.id,
          now,
        ],
      },
    ],
    "write",
  );
  if (out[0]!.rows.length === 0) {
    // Someone else consumed, revoked or locked it in between.
    throw new VerificationError("NO_ACTIVE_CHALLENGE", MESSAGES.NO_ACTIVE_CHALLENGE);
  }
  return getVerificationState(p, now);
}

/* ------------------------------ Status -------------------------------- */

async function publicKeys(userIds: string[]): Promise<Map<string, string>> {
  const res = await db.execute({
    sql: `SELECT id, public_key FROM users WHERE id IN (${userIds.map(() => "?").join(",")})`,
    args: userIds,
  });
  const map = new Map<string, string>();
  for (const r of res.rows as unknown as { id: string; public_key: string }[]) {
    map.set(r.id, keyFingerprint(r.public_key));
  }
  return map;
}

/**
 * The authoritative state, identical for both participants: each direction is
 * VERIFIED (a valid record whose key fingerprints still match both current
 * public keys), PENDING (an unexpired waiting code) or NOT_VERIFIED. Records
 * whose keys changed are marked RESET here, so they never count again.
 */
export async function getVerificationState(p: Participants, now = Date.now()): Promise<VerificationState> {
  await ensureVerificationTables();
  const keys = await publicKeys([p.me, p.peer]);
  const [first, second] = [p.me, p.peer].sort();
  const pairs: [string, string][] = [
    [first!, second!],
    [second!, first!],
  ];

  const directions: VerificationDirection[] = [];
  let updated: number | null = null;
  for (const [generatorId, verifierId] of pairs) {
    const recs = await db.execute({
      sql: `SELECT id, verifier_key_fp, generator_key_fp, verified_at FROM chat_verification_records
            WHERE conversation_id = ? AND code_generator_id = ? AND verifier_id = ? AND status = 'VALID'
            ORDER BY verified_at DESC`,
      args: [p.conversationId, generatorId, verifierId],
    });
    let verifiedAt: number | null = null;
    const stale: string[] = [];
    for (const r of recs.rows as unknown as { id: string; verifier_key_fp: string; generator_key_fp: string; verified_at: number }[]) {
      const ok = r.verifier_key_fp === keys.get(verifierId) && r.generator_key_fp === keys.get(generatorId);
      if (ok && verifiedAt === null) verifiedAt = Number(r.verified_at);
      if (!ok) stale.push(r.id);
    }
    if (stale.length) {
      await db.execute({
        sql: `UPDATE chat_verification_records SET status = 'RESET' WHERE id IN (${stale.map(() => "?").join(",")})`,
        args: stale,
      });
    }

    const pend = await db.execute({
      sql: `SELECT expires_at FROM chat_verification_challenges
            WHERE conversation_id = ? AND generated_by = ? AND intended_for = ? AND status = 'PENDING' AND expires_at > ?
            LIMIT 1`,
      args: [p.conversationId, generatorId, verifierId, now],
    });
    const pendingUntil = pend.rows.length ? Number((pend.rows[0] as unknown as { expires_at: number }).expires_at) : null;

    if (verifiedAt !== null && (updated === null || verifiedAt > updated)) updated = verifiedAt;
    directions.push({
      generatorId,
      verifierId,
      // A fresh code for re-checking does not undo a verified direction.
      status: verifiedAt !== null ? "VERIFIED" : pendingUntil !== null ? "PENDING" : "NOT_VERIFIED",
      verifiedAt: iso(verifiedAt),
      expiresAt: pendingUntil !== null && verifiedAt === null ? iso(pendingUntil) : null,
    });
  }

  const done = directions.filter((d) => d.status === "VERIFIED").length;
  return {
    conversationId: p.conversationId,
    status: done === 2 ? "MUTUALLY_VERIFIED" : done === 1 ? "PARTIALLY_VERIFIED" : "NOT_VERIFIED",
    directions,
    updatedAt: iso(updated),
  };
}

/** My own waiting code, without the code: lets a reloaded page offer to replace or revoke it. */
export async function ownPendingChallenge(
  p: Participants,
  now = Date.now(),
): Promise<{ id: string; expiresAt: string } | null> {
  await ensureVerificationTables();
  const res = await db.execute({
    sql: `SELECT id, expires_at FROM chat_verification_challenges
          WHERE conversation_id = ? AND generated_by = ? AND status = 'PENDING' AND expires_at > ? LIMIT 1`,
    args: [p.conversationId, p.me, now],
  });
  const r = res.rows[0] as unknown as { id: string; expires_at: number } | undefined;
  return r ? { id: r.id, expiresAt: iso(r.expires_at)! } : null;
}

/* ----------------------------- Retention ------------------------------ */

/**
 * Challenges that ended (expired, revoked, locked, or never used) are kept 7
 * days for support and abuse review, then deleted. Used challenges stay while
 * their record references them. No table ever holds a plaintext code.
 */
export async function pruneChallenges(now = Date.now()): Promise<void> {
  const cutoff = now - 7 * 24 * 60 * 60 * 1000;
  await db.batch(
    [
      {
        sql: `DELETE FROM chat_verification_records WHERE status = 'RESET' AND verified_at < ?`,
        args: [cutoff],
      },
      {
        sql: `DELETE FROM chat_verification_challenges
              WHERE created_at < ? AND status <> 'PENDING'
                AND id NOT IN (SELECT challenge_id FROM chat_verification_records)`,
        args: [cutoff],
      },
      {
        sql: `DELETE FROM chat_verification_challenges WHERE status = 'PENDING' AND expires_at < ?`,
        args: [cutoff],
      },
    ],
    "write",
  );
}

/** Account deletion: nothing about the account stays in these tables. */
export async function deleteVerificationRowsFor(userId: string): Promise<void> {
  await db.batch(
    [
      {
        sql: "DELETE FROM chat_verification_records WHERE verifier_id = ? OR code_generator_id = ?",
        args: [userId, userId],
      },
      {
        sql: "DELETE FROM chat_verification_challenges WHERE generated_by = ? OR intended_for = ?",
        args: [userId, userId],
      },
    ],
    "write",
  );
}
