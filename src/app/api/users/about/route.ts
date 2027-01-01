import { NextResponse } from "next/server";
import { getSession } from "@/lib/session";
import { saveAbout } from "@/lib/users";
import { MAX_ABOUT, normalizeAbout } from "@/lib/profile-fields";

/**
 * Change your About text. Allowed 3 times in any 24 hours; past that the
 * answer is 429 with `retryAt`, the time (ms) the next change is allowed.
 */
export async function POST(req: Request) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const body = (await req.json().catch(() => null)) as { about?: unknown } | null;
  if (!body || (typeof body.about !== "string" && body.about !== null)) {
    return NextResponse.json({ error: "invalid body" }, { status: 400 });
  }
  const text = typeof body.about === "string" ? normalizeAbout(body.about) : "";
  if (text.length > MAX_ABOUT) {
    return NextResponse.json({ error: `About can be at most ${MAX_ABOUT} characters.` }, { status: 400 });
  }
  const result = await saveAbout(session.userId, text || null);
  if (!result.ok) {
    return NextResponse.json({ error: "about-limit", retryAt: result.retryAt }, { status: 429 });
  }
  return NextResponse.json(result);
}
