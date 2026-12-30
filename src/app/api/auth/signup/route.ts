import { NextResponse } from "next/server";
import { signupSchema } from "@/lib/validation";
import { createUser, createKeyBackup, getUserByUsername } from "@/lib/users";
import { hashPassword } from "@/lib/auth-hash";
import { loginSecretFor } from "@/lib/account-auth";
import { createSession } from "@/lib/session";
import { saveRecovery } from "@/lib/recovery";
import { newId } from "@/lib/ids";
import { rateLimit, clientIp } from "@/lib/rate-limit";

export async function POST(req: Request) {
  const limit = await rateLimit(`signup:${clientIp(req)}`, 5, 60_000);
  if (!limit.ok) {
    return NextResponse.json(
      { error: "too many attempts, try again shortly" },
      { status: 429, headers: { "Retry-After": String(Math.ceil(limit.retryAfterMs / 1000)) } },
    );
  }

  const body = await req.json().catch(() => null);
  const parsed = signupSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "invalid input" },
      { status: 400 },
    );
  }

  const { username, loginSecret, password, publicKey, wrappedKey, recovery } = parsed.data;

  if (await getUserByUsername(username)) {
    return NextResponse.json({ error: "username taken" }, { status: 409 });
  }

  const id = newId();
  // The hash of the login secret; a tab from before the change sends the
  // passphrase, and the login secret is derived from it here.
  const pwdHash = await hashPassword(await loginSecretFor({ loginSecret, password }, username));

  try {
    await createUser({ id, username, publicKey, pwdHash, createdAt: Date.now() });
  } catch {
    // Unique-index race: someone took the name between the check and insert.
    return NextResponse.json({ error: "username taken" }, { status: 409 });
  }

  // Store the encrypted key backup (the passphrase-wrapped private key). The
  // passphrase itself never reaches this server.
  await createKeyBackup(id, wrappedKey);

  // The recovery copy of the key, locked in the browser with the new
  // recovery code; only a hash of the code's auth value is kept.
  if (recovery) {
    await saveRecovery(id, await hashPassword(recovery.auth), recovery.wrappedKey);
  }

  await createSession({ userId: id, username });
  return NextResponse.json({ userId: id, username });
}
