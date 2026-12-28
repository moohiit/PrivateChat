import type { NextConfig } from "next";

const isDev = process.env.NODE_ENV !== "production";

// Host of the realtime Worker (no scheme). Keep the default in step with
// DEFAULT_PARTY_HOST in src/lib/party-host.ts: `wrangler dev` listens on 8787.
const partyHost = process.env.NEXT_PUBLIC_PARTYKIT_HOST || "127.0.0.1:8787";
const partyIsLocal = /^(127\.|localhost|0\.0\.0\.0)/.test(partyHost);

// The browser may talk to this origin and to the Worker (WebSocket + media),
// nothing else. A local Worker is plain http/ws; a deployed one is https/wss
// only. The value is fixed at build time, so set the variable before building.
const connectSrc = [
  "'self'",
  ...(partyIsLocal
    ? [`http://${partyHost}`, `ws://${partyHost}`]
    : [`https://${partyHost}`, `wss://${partyHost}`]),
].join(" ");

// Next injects inline hydration scripts; without a nonce setup we permit
// 'unsafe-inline' (and 'unsafe-eval' in dev for HMR). Nonce-based CSP is the
// future hardening step (see SECURITY.md).
const scriptSrc = isDev
  ? "'self' 'unsafe-inline' 'unsafe-eval'"
  : "'self' 'unsafe-inline'";

const csp = [
  "default-src 'self'",
  `script-src ${scriptSrc}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  // Voice messages play from decrypted blob: URLs; without this, media-src falls
  // back to default-src 'self' and the browser blocks every <audio> blob.
  "media-src 'self' blob: data:",
  "font-src 'self' data:",
  // blob: lets us fetch() decrypted media bytes client-side if needed.
  `connect-src ${connectSrc} blob:`,
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
].join("; ");

const securityHeaders = [
  { key: "Content-Security-Policy", value: csp },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  {
    // Allow the microphone for our own origin (voice messages); keep camera +
    // geolocation disabled since the app doesn't use them.
    key: "Permissions-Policy",
    value: "camera=(), microphone=(self), geolocation=()",
  },
  ...(isDev
    ? []
    : [
        {
          key: "Strict-Transport-Security",
          value: "max-age=63072000; includeSubDomains; preload",
        },
      ]),
];

const nextConfig: NextConfig = {
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

export default nextConfig;
