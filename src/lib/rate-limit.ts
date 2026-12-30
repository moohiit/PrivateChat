import { createHash } from "node:crypto";
import { db } from "./db";

/**
 * Fixed-window rate limiter shared by every server instance. On Vercel each
 * function instance has its own memory, so the counts live in Turso: one row
 * per key and window, updated with a single upsert. Keys (which contain IP
 * addresses and user ids) are stored as SHA-256 hashes. If the database cannot
 * be reached the limiter falls back to this instance's memory rather than
 * refusing everyone. Argon2's cost also throttles brute force.
 */

type Bucket = { count: number; reset: number };

const memory = new Map<string, Bucket>();
let tableReady: Promise<void> | null = null;

function ensureTable(): Promise<void> {
  tableReady ??= db
    .execute(
      `CREATE TABLE IF NOT EXISTS rate_limits (
        key TEXT PRIMARY KEY,
        count INTEGER NOT NULL,
        reset INTEGER NOT NULL
      )`,
    )
    .then(() => undefined)
    .catch((err) => {
      tableReady = null;
      throw err;
    });
  return tableReady;
}

function memoryLimit(key: string, limit: number, windowMs: number, now: number) {
  const bucket = memory.get(key);
  if (!bucket || now > bucket.reset) {
    memory.set(key, { count: 1, reset: now + windowMs });
    return { ok: true, retryAfterMs: 0 };
  }
  if (bucket.count >= limit) return { ok: false, retryAfterMs: bucket.reset - now };
  bucket.count += 1;
  return { ok: true, retryAfterMs: 0 };
}

export async function rateLimit(
  key: string,
  limit: number,
  windowMs: number,
): Promise<{ ok: boolean; retryAfterMs: number }> {
  const now = Date.now();
  const hashed = createHash("sha256").update(key).digest("hex");
  try {
    await ensureTable();
    const res = await db.execute({
      sql: `INSERT INTO rate_limits (key, count, reset) VALUES (?, 1, ?)
            ON CONFLICT(key) DO UPDATE SET
              count = CASE WHEN rate_limits.reset <= ? THEN 1 ELSE rate_limits.count + 1 END,
              reset = CASE WHEN rate_limits.reset <= ? THEN excluded.reset ELSE rate_limits.reset END
            RETURNING count, reset`,
      args: [hashed, now + windowMs, now, now],
    });
    const row = res.rows[0] as unknown as { count: number; reset: number } | undefined;
    // Now and then, drop windows that ended long ago.
    if (Math.random() < 0.01) {
      void db.execute({ sql: "DELETE FROM rate_limits WHERE reset < ?", args: [now - 60 * 60_000] }).catch(() => {});
    }
    if (!row) return { ok: true, retryAfterMs: 0 };
    const count = Number(row.count);
    const reset = Number(row.reset);
    return count > limit ? { ok: false, retryAfterMs: Math.max(0, reset - now) } : { ok: true, retryAfterMs: 0 };
  } catch {
    return memoryLimit(hashed, limit, windowMs, now);
  }
}

/** Derive a client key from the forwarded IP (best-effort). */
export function clientIp(req: Request): string {
  const fwd = req.headers.get("x-forwarded-for");
  if (fwd) return fwd.split(",")[0]!.trim();
  return req.headers.get("x-real-ip") ?? "unknown";
}
