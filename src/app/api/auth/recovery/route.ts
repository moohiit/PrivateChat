import { NextResponse } from "next/server";
import { getSession } from "@/lib/session";
import { getUserById } from "@/lib/users";
import { hashPassword } from "@/lib/auth-hash";
import { checkAccountSecret } from "@/lib/account-auth";
import { getRecovery, saveRecovery } from "@/lib/recovery";
import { setRecoverySchema } from "@/lib/validation";
import { clientIp, rateLimit } from "@/lib/rate-limit";

/** Whether the signed-in account has a recovery code, and since when. */
export async function GET() {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const row = await getRecovery(session.userId);
  return NextResponse.json({
    enabled: !!row,
    createdAt: row?.created_at ?? null,
  });
}

/**
 * Set up or replace the recovery code. Needs the current passphrase as well
 * as the session: a code is a way to take over the account, so a borrowed
 * session alone must not be enough to create one.
 */
export async function POST(req: Request) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const limit = await rateLimit(`recovery-set:${session.userId}:${clientIp(req)}`, 10, 60_000);
  if (!limit.ok) {
    return NextResponse.json({ error: "too many attempts, try again shortly" }, { status: 429 });
  }

  const parsed = setRecoverySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "invalid input" }, { status: 400 });
  }
  const user = await getUserById(session.userId);
  const check = await checkAccountSecret(user, { loginSecret: parsed.data.loginSecret, password: parsed.data.password });
  if (check === "needs-passphrase") {
    return NextResponse.json({ error: "legacy account", needsPassphrase: true }, { status: 409 });
  }
  if (check !== "ok" || !user) {
    return NextResponse.json({ error: "wrong passphrase" }, { status: 401 });
  }

  await saveRecovery(user.id, await hashPassword(parsed.data.auth), parsed.data.wrappedKey);
  return NextResponse.json({ ok: true });
}
