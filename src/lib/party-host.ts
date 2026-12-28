/**
 * Where the realtime Worker lives. `NEXT_PUBLIC_PARTYKIT_HOST` is a host with
 * no scheme (the variable keeps its historical name; the server is a Cloudflare
 * Worker). The default is where `wrangler dev` listens.
 */
export const DEFAULT_PARTY_HOST = "127.0.0.1:8787";

export const PARTY_HOST =
  process.env.NEXT_PUBLIC_PARTYKIT_HOST || DEFAULT_PARTY_HOST;

export function isLocalHost(host: string): boolean {
  return (
    host.startsWith("127.") ||
    host.startsWith("localhost") ||
    host.startsWith("0.0.0.0")
  );
}

/** http(s) origin of the Worker: plain http only for a local dev server. */
export function partyHttpOrigin(host: string = PARTY_HOST): string {
  return `${isLocalHost(host) ? "http" : "https"}://${host}`;
}
