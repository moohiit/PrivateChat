import { NextResponse, type NextRequest } from "next/server";
import { API_CSP, pageCsp } from "@/lib/csp";

/**
 * Runs before every page and API request (Next 16 "proxy", which replaces
 * "middleware").
 *
 * - API: CSRF defense-in-depth. A state-changing request whose Origin does not
 *   match the host is refused. Together with httpOnly + SameSite=Lax cookies
 *   and JSON bodies (which force a CORS preflight cross-origin), this blocks
 *   cross-site forgery of the POST endpoints.
 * - Pages: a fresh nonce and the Content Security Policy that requires it.
 *   Next.js reads the nonce from the request's policy header and adds it to
 *   the scripts it renders.
 */
export function proxy(req: NextRequest) {
  if (req.nextUrl.pathname.startsWith("/api/")) {
    if (req.method === "POST") {
      const origin = req.headers.get("origin");
      if (origin) {
        const host = req.headers.get("host");
        try {
          if (new URL(origin).host !== host) {
            return new NextResponse("Forbidden", { status: 403 });
          }
        } catch {
          return new NextResponse("Forbidden", { status: 403 });
        }
      }
    }
    const res = NextResponse.next();
    res.headers.set("Content-Security-Policy", API_CSP);
    return res;
  }

  const nonce = btoa(crypto.randomUUID());
  const csp = pageCsp(nonce);
  const headers = new Headers(req.headers);
  headers.set("x-nonce", nonce);
  headers.set("Content-Security-Policy", csp);
  const res = NextResponse.next({ request: { headers } });
  res.headers.set("Content-Security-Policy", csp);
  return res;
}

export const config = {
  matcher: [
    "/api/:path*",
    {
      // Pages: everything except build output and files with an extension
      // (icons, the share image). Prefetches carry no scripts to protect.
      source: "/((?!api/|_next/static|_next/image|.*\\.[a-zA-Z0-9]+$).*)",
      missing: [
        { type: "header", key: "next-router-prefetch" },
        { type: "header", key: "purpose", value: "prefetch" },
      ],
    },
  ],
};
