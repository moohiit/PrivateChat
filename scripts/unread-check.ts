/**
 * Verifies unread counts + the last-message preview via the lobby<-room DO RPC,
 * including what the lobby is allowed to keep:
 *  - Secure (saving off): the preview has time, sender and kind, and no
 *    ciphertext, both in the live push and in what a later connection is sent;
 *  - a request to save shows in both conversation lists until it is answered;
 *  - Normal (saving on): the ciphertext is kept, and it is replaced or removed
 *    when the message is edited, deleted, cleared or expires;
 *  - switching saving off strips the ciphertext.
 * Requires `npm run party:dev` (wrangler dev). Run: npx tsx scripts/unread-check.ts
 */
import "dotenv/config";
import { SignJWT } from "jose";
import { conversationId } from "../src/lib/conversation-id";

const HOST = process.env.NEXT_PUBLIC_PARTYKIT_HOST ?? "127.0.0.1:8787";
const SECRET = process.env.JWT_SECRET;
if (!SECRET) throw new Error("JWT_SECRET missing");
const key = new TextEncoder().encode(SECRET);

const RUN = String(Date.now());
const A = `u-alice-${RUN}`;
const B = `u-bob-${RUN}`;

type Msg = { type: string; [k: string]: unknown };

async function connectToken(userId: string, username: string) {
  return new SignJWT({ username })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(userId)
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(key);
}
async function ticket(userId: string, username: string, cid: string, peer: string) {
  return new SignJWT({ username, cid, peer })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(userId)
    .setIssuedAt()
    .setExpirationTime("10m")
    .sign(key);
}

function open(url: string, sink: Msg[]): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.addEventListener("open", () => resolve(ws));
    ws.addEventListener("error", () => reject(new Error("ws error")));
    ws.addEventListener("message", (e) => {
      try {
        sink.push(JSON.parse(String(e.data)) as Msg);
      } catch {
        /* ignore */
      }
    });
  });
}
const lobby = (tok: string, sink: Msg[]) =>
  open(`ws://${HOST}/parties/lobby/main?token=${encodeURIComponent(tok)}`, sink);
const room = (cid: string, tok: string, sink: Msg[]) =>
  open(`ws://${HOST}/parties/main/${cid}?token=${encodeURIComponent(tok)}`, sink);

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const send = (ws: WebSocket, m: object) => ws.send(JSON.stringify(m));
const lastActivity = (msgs: Msg[], cid: string) =>
  [...msgs].reverse().find(
    (m) => m.type === "conversation:activity" && m.conversationId === cid,
  );

type Preview = { kind?: string; from?: string; ciphertext?: string; iv?: string };
/** The preview of the newest activity push (undefined = none sent, null = cleared). */
const lastPreview = (msgs: Msg[], cid: string) =>
  lastActivity(msgs, cid)?.preview as Preview | null | undefined;

/** What a brand-new lobby connection is told about the conversation. */
async function storedPreview(
  userId: string,
  username: string,
  cid: string,
): Promise<Preview | undefined> {
  const sink: Msg[] = [];
  const ws = await lobby(await connectToken(userId, username), sink);
  await wait(400);
  ws.close();
  const snap = sink.find((m) => m.type === "conversations:snapshot") as
    | { conversations: { conversationId: string; preview?: Preview }[] }
    | undefined;
  return snap?.conversations.find((c) => c.conversationId === cid)?.preview;
}

async function main() {
  let pass = 0;
  let fail = 0;
  const check = (n: string, ok: boolean) => {
    console.log(`${ok ? "✓" : "✗"} ${n}`);
    ok ? pass++ : fail++;
  };

  const cid = conversationId(SECRET as string, A, B);
  const aMsgs: Msg[] = [];
  const bMsgs: Msg[] = [];

  const aLobby = await lobby(await connectToken(A, "alice"), aMsgs);
  const bLobby = await lobby(await connectToken(B, "bob"), bMsgs);
  await wait(300);

  // Handshake → become contacts (creates the conversation in the lobby).
  send(aLobby, { type: "request:send", toUserId: B });
  await wait(300);
  send(bLobby, { type: "request:accept", fromUserId: A });
  await wait(400);
  check(
    "handshake established the conversation",
    aMsgs.some((m) => m.type === "request:accepted" && m.conversationId === cid),
  );

  // Alice opens the room and sends a message while Bob is NOT in the room.
  // New chats start in Normal; this part is about Secure, so switch first.
  const aRoom = await room(cid, await ticket(A, "alice", cid, B), []);
  await wait(300);
  send(aRoom, { type: "mode:secure", clear: false });
  await wait(300);
  send(aRoom, {
    type: "message:send",
    id: "m1",
    ciphertext: "ENC1",
    iv: "IV1",
    sentAt: Date.now(),
  });
  await wait(500);

  const act1 = lastActivity(bMsgs, cid);
  check("bob's lobby gets conversation:activity", !!act1);
  check("bob unread incremented to 1", act1?.unread === 1);
  const p1 = act1?.preview as Preview | undefined;
  check(
    "saving off: live preview says who and what kind",
    p1?.kind === "text" && p1?.from === A,
  );
  check(
    "saving off: live preview carries no ciphertext",
    !!p1 && !("ciphertext" in p1) && !("iv" in p1) && !JSON.stringify(act1).includes("ENC1"),
  );
  const stored1 = await storedPreview(B, "bob", cid);
  check(
    "saving off: nothing of the message is stored for the list",
    !!stored1 && stored1.kind === "text" && !JSON.stringify(stored1).includes("ENC1"),
  );
  check(
    "alice's own unread stays 0 (she sent it)",
    (lastActivity(aMsgs, cid)?.unread ?? 0) === 0,
  );

  // Bob opens the room → his unread clears.
  const bRoom = await room(cid, await ticket(B, "bob", cid, A), []);
  await wait(500);
  check("bob unread cleared to 0 on open", lastActivity(bMsgs, cid)?.unread === 0);

  // Bob is now in the room; a new message must NOT bump his unread.
  const before = bMsgs.length;
  send(aRoom, {
    type: "message:send",
    id: "m2",
    ciphertext: "ENC2",
    iv: "IV2",
    sentAt: Date.now(),
  });
  await wait(500);
  const bumpedWhileViewing = bMsgs
    .slice(before)
    .some((m) => m.type === "conversation:activity" && (m.unread as number) > 0);
  check("no unread bump while bob is viewing the chat", !bumpedWhileViewing);

  /* ---------------- what happens to the preview afterwards ---------------- */

  // Saving off: deleting the previewed message clears the preview.
  send(aRoom, { type: "message:delete", items: [{ id: "m2" }] });
  await wait(500);
  check(
    "saving off: deleting the last message clears the preview for both",
    lastPreview(aMsgs, cid) === null && lastPreview(bMsgs, cid) === null,
  );
  check(
    "saving off: the cleared preview is gone from storage too",
    (await storedPreview(B, "bob", cid)) === undefined,
  );

  // Alice asks to save: both conversation lists show the request.
  send(aRoom, { type: "mode:request" });
  await wait(400);
  const lastSaveReq = (msgs: Msg[]) =>
    [...msgs].reverse().find((m) => m.type === "conversation:save-request" && m.conversationId === cid) as
      | { state: string | null }
      | undefined;
  check("bob's list shows alice's request to save", lastSaveReq(bMsgs)?.state === "incoming");
  check("alice's list shows her request as outgoing", lastSaveReq(aMsgs)?.state === "outgoing");

  // Both switch saving on: now the ciphertext is kept for the list.
  send(aRoom, { type: "persist:set", on: true });
  send(bRoom, { type: "persist:set", on: true });
  await wait(400);
  const t = Date.now();
  send(aRoom, { type: "message:send", id: "p1", ciphertext: "ENC-P1", iv: "IV-P1", sentAt: t });
  await wait(300);
  send(aRoom, { type: "message:send", id: "p2", ciphertext: "ENC-P2", iv: "IV-P2", sentAt: t + 1 });
  await wait(500);
  check(
    "saving on: preview carries the ciphertext",
    lastPreview(bMsgs, cid)?.ciphertext === "ENC-P2",
  );
  check(
    "saving on: the stored preview carries the ciphertext",
    (await storedPreview(B, "bob", cid))?.ciphertext === "ENC-P2",
  );

  check("accepting clears the request from bob's list", lastSaveReq(bMsgs)?.state === null);

  // Edit the previewed message: the preview must show the new text, not the old.
  send(aRoom, { type: "message:edit", id: "p2", ciphertext: "ENC-P2-EDITED", iv: "IV-P2E" });
  await wait(500);
  check(
    "saving on: editing the last message updates the preview",
    lastPreview(bMsgs, cid)?.ciphertext === "ENC-P2-EDITED" &&
      (await storedPreview(B, "bob", cid))?.ciphertext === "ENC-P2-EDITED",
  );

  // Delete it: the preview falls back to the previous stored message.
  send(aRoom, { type: "message:delete", items: [{ id: "p2" }] });
  await wait(500);
  check(
    "saving on: deleting the last message falls back to the one before",
    lastPreview(bMsgs, cid)?.ciphertext === "ENC-P1" &&
      (await storedPreview(B, "bob", cid))?.ciphertext === "ENC-P1",
  );

  // One member switches saving off: the lobby must drop the ciphertext.
  send(aRoom, { type: "persist:set", on: false });
  await wait(500);
  const afterOff = await storedPreview(B, "bob", cid);
  check(
    "switching saving off strips the ciphertext from the preview",
    lastPreview(bMsgs, cid)?.kind === "text" &&
      lastPreview(bMsgs, cid)?.ciphertext === undefined &&
      !!afterOff &&
      !JSON.stringify(afterOff).includes("ENC-P1"),
  );

  // Clear history: no preview left.
  send(aRoom, { type: "history:clear" });
  await wait(500);
  check(
    "clearing the chat clears the preview",
    lastPreview(bMsgs, cid) === null && (await storedPreview(B, "bob", cid)) === undefined,
  );

  // Disappearing message: gone from the list when it expires. Its 5-second
  // timer (the minimum) starts when the recipient has seen it.
  send(aRoom, { type: "disappear:set", ttl: 5000 });
  await wait(300);
  send(aRoom, { type: "message:send", id: "d1", ciphertext: "ENC-D1", iv: "IV-D1", sentAt: Date.now() });
  await wait(400);
  check(
    "disappearing message appears in the list while it lives",
    lastPreview(bMsgs, cid)?.kind === "text",
  );
  send(bRoom, { type: "receipt", id: "d1", state: "read" });
  await wait(6000);
  check(
    "expired message clears the preview",
    lastPreview(bMsgs, cid) === null && (await storedPreview(B, "bob", cid)) === undefined,
  );
  send(aRoom, { type: "disappear:set", ttl: 0 });
  await wait(200);

  aRoom.close();
  bRoom.close();
  aLobby.close();
  bLobby.close();
  await wait(200);
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

void main();
