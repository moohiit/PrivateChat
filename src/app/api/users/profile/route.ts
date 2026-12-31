import { NextResponse } from "next/server";
import { getSession } from "@/lib/session";
import { getUserById, toProfile, updatePersonal, updateProfile } from "@/lib/users";
import { isGender, isValidDob, type Gender } from "@/lib/profile-fields";

/**
 * Profile: display name and avatar, which everyone signed in can see, and the
 * date of birth and gender, which others see only while the account shows
 * them. GET with ?userId= returns that user's profile; without it returns your
 * own. POST updates your own. Never message content.
 */

const MAX_NAME = 40;
const MAX_AVATAR = 96 * 1024; // base64 data URL cap (~64 KB of image bytes)

export async function GET(req: Request) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const userId = new URL(req.url).searchParams.get("userId") ?? session.userId;
  if (userId.length > 64) {
    return NextResponse.json({ error: "invalid userId" }, { status: 400 });
  }

  const user = await getUserById(userId);
  if (!user) {
    return NextResponse.json({ error: "not found" }, { status: 404 });
  }
  return NextResponse.json({ profile: toProfile(user, user.id === session.userId) });
}

export async function POST(req: Request) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  let body: {
    displayName?: unknown;
    avatar?: unknown;
    dob?: unknown;
    gender?: unknown;
    showPersonal?: unknown;
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid body" }, { status: 400 });
  }

  // Normalize display name: trim, empty -> null.
  let displayName: string | null = null;
  if (typeof body.displayName === "string") {
    const t = body.displayName.trim();
    if (t.length > MAX_NAME) {
      return NextResponse.json({ error: "name too long" }, { status: 400 });
    }
    displayName = t.length > 0 ? t : null;
  }

  // Normalize avatar: must be a small image data URL, or null to clear.
  let avatar: string | null = null;
  if (typeof body.avatar === "string" && body.avatar.length > 0) {
    if (!body.avatar.startsWith("data:image/")) {
      return NextResponse.json({ error: "invalid avatar" }, { status: 400 });
    }
    if (body.avatar.length > MAX_AVATAR) {
      return NextResponse.json({ error: "avatar too large" }, { status: 400 });
    }
    avatar = body.avatar;
  }

  // Personal details: only when this request sends them (the older profile
  // editor sends name and avatar alone, and must not clear them).
  const personal = "dob" in body || "gender" in body || "showPersonal" in body;
  let dob: string | null = null;
  let gender: Gender | null = null;
  const showPersonal = body.showPersonal === true;
  if (personal) {
    if (body.dob !== null && body.dob !== undefined && body.dob !== "") {
      if (!isValidDob(body.dob)) {
        return NextResponse.json({ error: "Enter a real date of birth, not in the future." }, { status: 400 });
      }
      dob = body.dob;
    }
    if (body.gender !== null && body.gender !== undefined && body.gender !== "") {
      if (!isGender(body.gender)) {
        return NextResponse.json({ error: "invalid gender" }, { status: 400 });
      }
      gender = body.gender;
    }
  }

  await updateProfile(session.userId, { displayName, avatar });
  if (personal) await updatePersonal(session.userId, { dob, gender, showPersonal });
  return NextResponse.json({
    ok: true,
    profile: personal ? { displayName, avatar, dob, gender, showPersonal } : { displayName, avatar },
  });
}
