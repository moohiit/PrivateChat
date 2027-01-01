import { NextResponse } from "next/server";
import { SignJWT } from "jose";
import { destroySession, getSession } from "@/lib/session";
import { deleteUserRows, getUserById } from "@/lib/users";
import { checkAccountSecret } from "@/lib/account-auth";
import { deleteAccountSchema } from "@/lib/validation";
import { clientIp, rateLimit } from "@/lib/rate-limit";
import { env } from "@/lib/env";
import { partyHttpOrigin } from "@/lib/party-host";
import { DELETE_USER_AUDIENCE } from "@/lib/protocol";
import { cloudinaryConfig, deleteAvatar } from "@/lib/cloudinary";

/**
 * Delete the signed-in account. Needs the passphrase (its login secret) as well
 * as the session. The Worker erases the account's lobby data and every
 * conversation it was in, with stored messages and media, first; only when that
 * succeeds are the account row, key backup and recovery copy deleted, so a
 * failure can be retried. A profile picture on Cloudinary is deleted last.
 */
export async function DELETE(req: Request) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const limit = await rateLimit(`delete-account:${session.userId}:${clientIp(req)}`, 5, 60_000);
  if (!limit.ok) {
    return NextResponse.json({ error: "too many attempts, try again shortly" }, { status: 429 });
  }
  const parsed = deleteAccountSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "invalid input" }, { status: 400 });
  }
  const user = await getUserById(session.userId);
  const check = await checkAccountSecret(user, parsed.data);
  if (check === "needs-passphrase") {
    return NextResponse.json({ error: "legacy account", needsPassphrase: true }, { status: 409 });
  }
  if (!user || check !== "ok") {
    return NextResponse.json({ error: "Wrong passphrase." }, { status: 401 });
  }

  const token = await new SignJWT({})
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(user.id)
    .setAudience(DELETE_USER_AUDIENCE)
    .setIssuedAt()
    .setExpirationTime("30s")
    .sign(new TextEncoder().encode(env.JWT_SECRET));
  try {
    const res = await fetch(`${partyHttpOrigin(env.NEXT_PUBLIC_PARTYKIT_HOST)}/internal/delete-user`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) throw new Error(`worker answered ${res.status}`);
  } catch {
    return NextResponse.json(
      { error: "The chat server could not be reached, so nothing was deleted. Try again in a moment." },
      { status: 503 },
    );
  }

  await deleteUserRows(user.id);
  // Then the profile picture on Cloudinary, if there is one. The account is
  // already gone, so a problem here is logged, not returned.
  try {
    await deleteAvatar(cloudinaryConfig(), user.id, user.avatar ?? null);
  } catch (err) {
    console.warn("avatar cleanup skipped", err instanceof Error ? err.message : err);
  }
  await destroySession();
  return NextResponse.json({ ok: true });
}
