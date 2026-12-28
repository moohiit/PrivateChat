import { SignJWT } from "jose";
import { env } from "./env";
import { partyHttpOrigin } from "./party-host";
import { CONTACT_CHECK_AUDIENCE } from "./protocol";

/**
 * Accepted connections live in the lobby Durable Object, not in the database,
 * so the API asks the Worker. The question is carried in a 30-second JWT signed
 * with the shared secret and marked with its own audience. Server only.
 */

export type ContactCheck = "connected" | "not-connected" | "unavailable";

export async function checkContact(
  userId: string,
  peerUserId: string,
): Promise<ContactCheck> {
  const token = await new SignJWT({ peer: peerUserId })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(userId)
    .setAudience(CONTACT_CHECK_AUDIENCE)
    .setIssuedAt()
    .setExpirationTime("30s")
    .sign(new TextEncoder().encode(env.JWT_SECRET));

  try {
    const res = await fetch(
      `${partyHttpOrigin(env.NEXT_PUBLIC_PARTYKIT_HOST)}/internal/contact`,
      {
        headers: { authorization: `Bearer ${token}` },
        cache: "no-store",
        signal: AbortSignal.timeout(5000),
      },
    );
    if (!res.ok) return "unavailable";
    const data = (await res.json()) as { contact?: unknown };
    return data.contact === true ? "connected" : "not-connected";
  } catch {
    return "unavailable";
  }
}
