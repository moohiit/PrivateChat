import { NextResponse } from "next/server";
import { loginSchema } from "@/lib/validation";
import { getUserByUsername } from "@/lib/users";
import { verifyLogin } from "@/lib/auth-hash";
import { createSession } from "@/lib/session";
import { rateLimit, clientIp } from "@/lib/rate-limit";

export async function POST(req: Request) {
  const limit = rateLimit(`login:${clientIp(req)}`, 10, 60_000);
  if (!limit.ok) {
    return NextResponse.json(
      { error: "too many attempts, try again shortly" },
      { status: 429, headers: { "Retry-After": String(Math.ceil(limit.retryAfterMs / 1000)) } },
    );
  }

  const body = await req.json().catch(() => null);
  const parsed = loginSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "invalid input" }, { status: 400 });
  }

  const { username, password } = parsed.data;
  const user = await getUserByUsername(username);

  // The hashing is done whether or not the account exists, so the response
  // time does not reveal which usernames are taken.
  const ok = await verifyLogin(user?.pwd_hash, password);
  if (!user || !ok) {
    return NextResponse.json({ error: "invalid credentials" }, { status: 401 });
  }

  await createSession({ userId: user.id, username: user.username });
  return NextResponse.json({ userId: user.id, username: user.username });
}
