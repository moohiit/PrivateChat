import { NextResponse } from "next/server";
import { getUserByUsername } from "@/lib/users";
import { verifySecret } from "@/lib/auth-hash";
import { getRecovery } from "@/lib/recovery";
import { recoverStartSchema } from "@/lib/validation";
import { clientIp, rateLimit } from "@/lib/rate-limit";

const NO_MATCH = "That username and recovery code don't match.";

/**
 * Forgot passphrase, step 1. The browser sends the username and the auth
 * value of the recovery code; if they match, it gets back the recovery copy
 * of the private key (which only the code itself can open) and the public key
 * on record. Nothing changes yet.
 *
 * The answer is the same for an unknown username, an account without a code
 * and a wrong code, and the same hashing is done in each case.
 */
export async function POST(req: Request) {
  const ip = clientIp(req);
  const limit = await rateLimit(`recover:${ip}`, 5, 60_000);
  if (!limit.ok) {
    return NextResponse.json(
      { error: "too many attempts, try again shortly" },
      { status: 429, headers: { "Retry-After": String(Math.ceil(limit.retryAfterMs / 1000)) } },
    );
  }

  const parsed = recoverStartSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: NO_MATCH }, { status: 401 });
  }
  const { username, auth } = parsed.data;
  const perAccount = await rateLimit(`recover-user:${username.toLowerCase()}`, 10, 60 * 60_000);
  if (!perAccount.ok) {
    return NextResponse.json({ error: "too many attempts, try again later" }, { status: 429 });
  }

  const user = await getUserByUsername(username);
  const row = user ? await getRecovery(user.id) : null;
  const ok = await verifySecret(row?.auth_hash, auth);
  if (!user || !row || !ok) {
    return NextResponse.json({ error: NO_MATCH }, { status: 401 });
  }

  return NextResponse.json({
    userId: user.id,
    username: user.username,
    publicKey: user.public_key,
    recovery: { wrapped: row.wrapped, salt: row.salt, iv: row.iv },
  });
}
