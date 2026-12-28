import { DEFAULT_PARTY_HOST } from "./party-host";

/**
 * Centralized environment access. Throws early (at first use) if a required
 * server-side var is missing, so misconfiguration fails loud rather than at a
 * random request. Only read these on the server (API routes / scripts).
 */

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required env var: ${name}`);
  return value;
}

export const env = {
  // Turso (libSQL): accounts, public keys and encrypted key backups.
  get TURSO_DATABASE_URL() {
    return required("TURSO_DATABASE_URL");
  },
  get TURSO_AUTH_TOKEN() {
    // Optional for local file/dev DBs; required for remote Turso.
    return process.env.TURSO_AUTH_TOKEN ?? "";
  },
  // Shared secret: signs sessions and the short-lived tokens the Worker verifies.
  get JWT_SECRET() {
    return required("JWT_SECRET");
  },
  // Host of the realtime Worker (no scheme). `wrangler dev` uses 127.0.0.1:8787.
  get NEXT_PUBLIC_PARTYKIT_HOST() {
    return process.env.NEXT_PUBLIC_PARTYKIT_HOST || DEFAULT_PARTY_HOST;
  },
};
