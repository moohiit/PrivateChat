import { NextResponse } from "next/server";
import { getSession } from "@/lib/session";
import { getUserById } from "@/lib/users";
import { hashPassword, verifyLogin } from "@/lib/auth-hash";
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
  const limit = rateLimit(`passphrase:${session.userId}:${clientIp(req)}`, 10, 60_000);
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
  const user = await getUserById(session.userId);
  if (!user || !(await verifyLogin(user.pwd_hash, parsed.data.currentPassword))) {
    return NextResponse.json({ error: "Current passphrase is wrong." }, { status: 401 });
  }

  await replacePassphrase(user.id, await hashPassword(parsed.data.password), parsed.data.wrappedKey);
  return NextResponse.json({ ok: true });
}
