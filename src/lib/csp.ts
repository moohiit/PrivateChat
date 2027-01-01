import { isLocalHost } from "./party-host";

/**
 * The Content Security Policy for pages. src/proxy.ts makes a fresh nonce for
 * every page request and sends this policy with it; Next.js reads the nonce
 * from the policy and puts it on its own scripts, so no inline script runs
 * without it. Pages are therefore rendered per request (see the root layout).
 */

// Host of the realtime Worker (no scheme), fixed at build time. Keep the
// default in step with DEFAULT_PARTY_HOST in src/lib/party-host.ts.
const partyHost = process.env.NEXT_PUBLIC_PARTYKIT_HOST || "127.0.0.1:8787";

// The browser may talk to this origin and to the Worker (WebSocket + media),
// nothing else. A local Worker is plain http/ws; a deployed one is https/wss.
const connectSrc = [
  "'self'",
  ...(isLocalHost(partyHost)
    ? [`http://${partyHost}`, `ws://${partyHost}`]
    : [`https://${partyHost}`, `wss://${partyHost}`]),
  // fetch() of decrypted media bytes by object URL.
  "blob:",
].join(" ");

// Profile pictures on Cloudinary, limited to this app's own cloud.
const cloudinaryCloud = process.env.NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME ?? "";
const imgSrc = [
  "'self'",
  "data:",
  "blob:",
  ...(cloudinaryCloud ? [`https://res.cloudinary.com/${cloudinaryCloud}/`] : []),
].join(" ");

export function pageCsp(nonce: string): string {
  const isDev = process.env.NODE_ENV !== "production";
  return [
    "default-src 'self'",
    // Scripts need the nonce; scripts they load are trusted in turn
    // ('strict-dynamic'). React uses eval for error stacks in development.
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${isDev ? " 'unsafe-eval'" : ""}`,
    // Inline style attributes (animations, dialogs, notices) stay allowed. A
    // nonce here would switch 'unsafe-inline' off, so there is none.
    "style-src 'self' 'unsafe-inline'",
    `img-src ${imgSrc}`,
    // Voice messages play from decrypted blob: URLs; without this, media-src
    // falls back to default-src 'self' and the browser blocks every <audio> blob.
    "media-src 'self' blob: data:",
    "font-src 'self' data:",
    `connect-src ${connectSrc}`,
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "object-src 'none'",
  ].join("; ");
}

/** API responses are JSON and never render: they get a policy that allows nothing. */
export const API_CSP = "default-src 'none'; frame-ancestors 'none'";
