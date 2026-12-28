import { createClient, type Client } from "@libsql/client";
import { env } from "./env";

/**
 * Turso (libSQL) client — the only SQL database in the system. It holds the
 * account registry (username, public key, passphrase hash, profile) and the
 * encrypted key backups. Messages are never stored here; saved message
 * ciphertext lives in the Worker's Durable Object storage.
 *
 * Cached on globalThis so Next.js hot-reload / serverless reuse doesn't open a
 * new connection per invocation.
 */

const globalForDb = globalThis as unknown as { __db?: Client };

export const db: Client =
  globalForDb.__db ??
  createClient({
    url: env.TURSO_DATABASE_URL,
    authToken: env.TURSO_AUTH_TOKEN || undefined,
  });

if (process.env.NODE_ENV !== "production") globalForDb.__db = db;
