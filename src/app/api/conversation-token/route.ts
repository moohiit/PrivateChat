import { NextResponse } from "next/server";
import { getSession, mintConversationTicket } from "@/lib/session";
import { conversationId } from "@/lib/conversation-id";
import { getUserById } from "@/lib/users";
import { checkContact } from "@/lib/contacts";
import { env } from "@/lib/env";

/**
 * Mints a conversation ticket for the session user to join a specific
 * conversation room on the Worker (and to use its media endpoints).
 *
 * Two checks happen here, on the server:
 *  1. The conversation id is recomputed from (me, peer). The room only accepts
 *     a ticket whose `cid` equals the room id, so a ticket can only ever be for
 *     a room the session user is one half of.
 *  2. The lobby must confirm that the two users have an accepted connection.
 *     Without it no ticket is issued, so a signed-in user cannot open a room
 *     with (or upload to, or raise the unread count of) someone who never
 *     accepted their request. If the lobby cannot be reached the answer is
 *     also "no ticket".
 */
export async function POST(req: Request) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const body = (await req.json().catch(() => null)) as {
    peerUserId?: unknown;
  } | null;
  const peerUserId = body?.peerUserId;
  if (
    typeof peerUserId !== "string" ||
    !peerUserId ||
    peerUserId.length > 64 ||
    peerUserId === session.userId
  ) {
    return NextResponse.json({ error: "invalid peer" }, { status: 400 });
  }

  // The session's account must still exist (it may have been deleted).
  if (!(await getUserById(session.userId))) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  // Peer must be a real user.
  if (!(await getUserById(peerUserId))) {
    return NextResponse.json({ error: "peer not found" }, { status: 404 });
  }

  const contact = await checkContact(session.userId, peerUserId);
  if (contact === "unavailable") {
    return NextResponse.json(
      { error: "realtime server unavailable" },
      { status: 503 },
    );
  }
  if (contact !== "connected") {
    return NextResponse.json(
      { error: "no accepted connection with this user" },
      { status: 403 },
    );
  }

  const cid = conversationId(env.JWT_SECRET, session.userId, peerUserId);
  const token = await mintConversationTicket(session, cid, peerUserId);

  return NextResponse.json({
    token,
    conversationId: cid,
    host: env.NEXT_PUBLIC_PARTYKIT_HOST,
  });
}
