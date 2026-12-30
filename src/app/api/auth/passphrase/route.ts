import { NextResponse } from "next/server";
import { getSession } from "@/lib/session";
import { getUserById } from "@/lib/users";
import { hashPassword } from "@/lib/auth-hash";
import { checkAccountSecret, loginSecretFor } from "@/lib/account-auth";
import { replacePassphrase } from "@/lib/recovery";
import { changePassphraseSchema } from "@/lib/validation";
import { clientIp, rateLimit } from "@/lib/rate-limit";

/**
 * Change the passphrase while signed in. The browser has already locked the
 * private key with the new passphrase; this checks the current one and swaps
 * the hash and the key backup together.
 */
export async function POST(req: Request) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const limit = await rateLimit(`passphrase:${session.userId}:${clientIp(req)}`, 10, 60_000);
  if (!limit.ok) {
    return NextResponse.json({ error: "too many attempts, try again shortly" }, { status: 429 });
  }

  const parsed = changePassphraseSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "invalid input" },
      { status: 400 },
    );
  }
  const { currentLoginSecret, currentPassword, loginSecret, password, wrappedKey } = parsed.data;
  const user = await getUserById(session.userId);
  const check = await checkAccountSecret(user, { loginSecret: currentLoginSecret, password: currentPassword });
  if (check === "needs-passphrase") {
    return NextResponse.json({ error: "legacy account", needsPassphrase: true }, { status: 409 });
  }
  if (!user || check !== "ok") {
    return NextResponse.json({ error: "Current passphrase is wrong." }, { status: 401 });
  }

  const newHash = await hashPassword(await loginSecretFor({ loginSecret, password }, user.username));
  await replacePassphrase(user.id, newHash, wrappedKey);
  return NextResponse.json({ ok: true });
}
