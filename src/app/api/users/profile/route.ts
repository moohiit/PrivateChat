import { NextResponse } from "next/server";
import { getSession } from "@/lib/session";
import { getUserById, toProfile, updatePersonal, updateProfile } from "@/lib/users";
import { isGender, isValidDob, type Gender } from "@/lib/profile-fields";
import { decideAvatar } from "@/lib/avatar-input";
import { cloudinaryConfig, deleteAvatar, uploadAvatar } from "@/lib/cloudinary";

/**
 * Profile: display name and avatar, which everyone signed in can see, and the
 * date of birth and gender, which others see only while the account shows
 * them. GET with ?userId= returns that user's profile; without it returns your
 * own. POST updates your own. Never message content.
 *
 * A new avatar arrives as an image data URL. With Cloudinary configured it is
 * uploaded there and its URL stored; otherwise the data URL itself is stored.
 */

const MAX_NAME = 40;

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
    showDob?: unknown;
    showGender?: unknown;
    /** From pages before the two switches: both at once. */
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

  const user = await getUserById(session.userId);
  if (!user) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const current = user.avatar ?? null;
  const cloudinary = cloudinaryConfig();
  const action = decideAvatar(body.avatar, current, cloudinary !== null);
  if (action.kind === "error") {
    return NextResponse.json({ error: action.error }, { status: 400 });
  }

  // Personal details: only when this request sends them (the older profile
  // editor sends name and avatar alone, and must not clear them).
  const personal =
    "dob" in body || "gender" in body || "showDob" in body || "showGender" in body || "showPersonal" in body;
  let dob: string | null = null;
  let gender: Gender | null = null;
  const showDob = "showDob" in body ? body.showDob === true : body.showPersonal === true;
  const showGender = "showGender" in body ? body.showGender === true : body.showPersonal === true;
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

  // Upload last, once everything else is valid, so a rejected save leaves no
  // picture behind on Cloudinary.
  let avatar: string | null;
  if (action.kind === "keep") avatar = current;
  else if (action.kind === "clear") avatar = null;
  else if (action.kind === "store") avatar = action.dataUrl;
  else {
    try {
      avatar = await uploadAvatar(cloudinary!, session.userId, action.dataUrl);
    } catch (err) {
      console.error("avatar upload failed", err instanceof Error ? err.message : err);
      return NextResponse.json({ error: "picture upload failed" }, { status: 502 });
    }
  }

  try {
    await updateProfile(session.userId, { displayName, avatar });
  } catch (err) {
    // The new picture was never saved: don't leave it on Cloudinary.
    if (action.kind === "upload") await deleteAvatar(cloudinary, session.userId, avatar);
    throw err;
  }
  if (personal) await updatePersonal(session.userId, { dob, gender, showDob, showGender });
  // The picture it replaced (or that was removed) is deleted from Cloudinary.
  if (current !== avatar) await deleteAvatar(cloudinary, session.userId, current);
  return NextResponse.json({
    ok: true,
    profile: personal ? { displayName, avatar, dob, gender, showDob, showGender } : { displayName, avatar },
  });
}
