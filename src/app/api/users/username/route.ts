import { NextResponse } from "next/server";
import { SignJWT } from "jose";
import { createSession, getSession } from "@/lib/session";
import { getUserById, getUserByUsername, renameUser } from "@/lib/users";
import { hashPassword } from "@/lib/auth-hash";
import { checkAccountSecret, loginSecretFor } from "@/lib/account-auth";
import { changeUsernameSchema } from "@/lib/validation";
import { clientIp, rateLimit } from "@/lib/rate-limit";
import { env } from "@/lib/env";
import { partyHttpOrigin } from "@/lib/party-host";
import { RENAME_USER_AUDIENCE } from "@/lib/protocol";

/** Tell the chat server, which keeps people's names in contacts, requests and block lists. */
async function tellWorker(userId: string, username: string): Promise<boolean> {
  const token = await new SignJWT({ username })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(userId)
    .setAudience(RENAME_USER_AUDIENCE)
    .setIssuedAt()
    .setExpirationTime("30s")
    .sign(new TextEncoder().encode(env.JWT_SECRET));
  try {
    const res = await fetch(`${partyHttpOrigin(env.NEXT_PUBLIC_PARTYKIT_HOST)}/internal/rename-user`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Change the signed-in account's @username. Needs the passphrase (as login
 * secrets for the old and the new name): the login secret is salted with the
 * username, so its hash is replaced along with the name. The row changes
 * first, so the unique index settles a race; if the chat server cannot be
 * told, the row is put back.
 */
export async function POST(req: Request) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const limit = await rateLimit(`username:${session.userId}:${clientIp(req)}`, 10, 60 * 60_000);
  if (!limit.ok) {
    return NextResponse.json({ error: "too many attempts, try again later" }, { status: 429 });
  }

  const parsed = changeUsernameSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "invalid input" },
      { status: 400 },
    );
  }
  const { username, currentLoginSecret, currentPassword, loginSecret } = parsed.data;
  const user = await getUserById(session.userId);
  if (user && user.username === username) {
    return NextResponse.json({ error: "That is already your username." }, { status: 400 });
  }

  const check = await checkAccountSecret(user, { loginSecret: currentLoginSecret, password: currentPassword });
  if (check === "needs-passphrase") {
    return NextResponse.json({ error: "legacy account", needsPassphrase: true }, { status: 409 });
  }
  if (!user || check !== "ok") {
    return NextResponse.json({ error: "Wrong passphrase." }, { status: 401 });
  }

  const taken = await getUserByUsername(username);
  if (taken && taken.id !== user.id) {
    return NextResponse.json({ error: "That username is taken." }, { status: 409 });
  }

  // checkAccountSecret may have just upgraded an older account's hash.
  const before = (await getUserById(user.id)) ?? user;
  const newHash = await hashPassword(
    await loginSecretFor({ loginSecret, password: currentPassword }, username),
  );
  try {
    await renameUser(user.id, username, newHash);
  } catch {
    return NextResponse.json({ error: "That username is taken." }, { status: 409 });
  }

  if (!(await tellWorker(user.id, username))) {
    await renameUser(user.id, before.username, before.pwd_hash);
    return NextResponse.json(
      { error: "The chat server could not be reached, so your username was not changed. Try again in a moment." },
      { status: 503 },
    );
  }

  await createSession({ userId: user.id, username });
  return NextResponse.json({ ok: true, username });
}
