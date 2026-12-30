import { NextResponse } from "next/server";
import { getUserByUsername } from "@/lib/users";
import { hashPassword, verifySecret } from "@/lib/auth-hash";
import { loginSecretFor } from "@/lib/account-auth";
import { getRecovery, replacePassphrase } from "@/lib/recovery";
import { recoverCompleteSchema } from "@/lib/validation";
import { createSession } from "@/lib/session";
import { clientIp, rateLimit } from "@/lib/rate-limit";

const NO_MATCH = "That username and recovery code don't match.";

/**
 * Forgot passphrase, step 2. The recovery code is checked again, then the new
 * passphrase replaces the old one and the key backup is replaced by the copy
 * the browser locked with it. The recovery code stays valid. The person is
 * signed in.
 */
export async function POST(req: Request) {
  const limit = await rateLimit(`recover:${clientIp(req)}`, 5, 60_000);
  if (!limit.ok) {
    return NextResponse.json({ error: "too many attempts, try again shortly" }, { status: 429 });
  }

  const parsed = recoverCompleteSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "invalid input" },
      { status: 400 },
    );
  }
  const { username, auth, loginSecret, password, wrappedKey } = parsed.data;

  const user = await getUserByUsername(username);
  const row = user ? await getRecovery(user.id) : null;
  const ok = await verifySecret(row?.auth_hash, auth);
  if (!user || !row || !ok) {
    return NextResponse.json({ error: NO_MATCH }, { status: 401 });
  }

  await replacePassphrase(user.id, await hashPassword(await loginSecretFor({ loginSecret, password }, user.username)), wrappedKey);
  await createSession({ userId: user.id, username: user.username });
  return NextResponse.json({ userId: user.id, username: user.username });
}
