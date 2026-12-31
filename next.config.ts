import type { NextConfig } from "next";

const isDev = process.env.NODE_ENV !== "production";

// The Content Security Policy is not set here: it carries a fresh nonce per
// request, so src/proxy.ts sends it (built in src/lib/csp.ts).
const securityHeaders = [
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
