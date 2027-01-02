import { NextResponse } from "next/server";
import { getSession } from "@/lib/session";
import { createKeyBackup, getKeyBackup, getUserById } from "@/lib/users";
import { wrappedKeySchema } from "@/lib/validation";

/**
 * Returns the session user's encrypted key backup (the passphrase-wrapped
 * private key) plus the public key on record, so a new device can restore the
 * private key by unwrapping it with the passphrase. The client does not take
 * the public key on trust: it checks that it matches the unwrapped private key
 * before saving anything (src/lib/client/auth.ts).
 */
export async function GET() {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const backup = await getKeyBackup(session.userId);
  if (!backup) {
    return NextResponse.json({ backup: null });
  }

  const user = await getUserById(session.userId);
  return NextResponse.json({
    backup: {
      ...backup,
      publicKey: user?.public_key ?? "",
    },
  });
}

/**
 * Store the session user's encrypted key backup if the account has none yet.
 * Used to backfill backups for accounts created before backup existed (called
 * from the device that holds the key). An existing backup is never replaced
 * here (409): changing it needs the passphrase or the recovery code
 * (/api/auth/passphrase, /api/auth/recovery/complete).
 */
export async function POST(req: Request) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const parsed = wrappedKeySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "invalid backup" }, { status: 400 });
  }

  if (!(await createKeyBackup(session.userId, parsed.data))) {
    return NextResponse.json({ error: "a backup already exists" }, { status: 409 });
  }
  return NextResponse.json({ ok: true });
}
