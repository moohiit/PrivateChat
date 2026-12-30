/**
 * Blocking, account deletion and where uploads are kept, against the Worker:
 *  - a block hides presence, refuses requests and room tickets, closes an open
 *    chat, and unblocking restores the connection;
 *  - deleting an account removes its conversations for the other person too,
 *    with everything stored in them;
 *  - whether an upload is kept follows the chat's mode, not the request.
 * Requires `wrangler dev`. Run: npx tsx scripts/block-delete-check.ts
 */
import "dotenv/config";
import { SignJWT } from "jose";
import { conversationId } from "../src/lib/conversation-id";
import { CONTACT_CHECK_AUDIENCE, DELETE_USER_AUDIENCE } from "../src/lib/protocol";

const HOST = process.env.NEXT_PUBLIC_PARTYKIT_HOST ?? "127.0.0.1:8787";
const SECRET = process.env.JWT_SECRET;
if (!SECRET) throw new Error("JWT_SECRET missing");
const key = new TextEncoder().encode(SECRET);
const run = Date.now();
const A = `u-blk-a-${run}`;
const B = `u-blk-b-${run}`;

type Msg = { type: string; [k: string]: unknown };

const sign = (claims: Record<string, unknown>, sub: string, aud?: string) => {
  let jwt = new SignJWT(claims).setProtectedHeader({ alg: "HS256" }).setSubject(sub).setIssuedAt().setExpirationTime("5m");
  if (aud) jwt = jwt.setAudience(aud);
  return jwt.sign(key);
};

function open(url: string, sink: Msg[], closes?: number[]): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.addEventListener("open", () => resolve(ws));
    ws.addEventListener("error", () => reject(new Error("ws error")));
    ws.addEventListener("close", (e) => closes?.push(e.code));
    ws.addEventListener("message", (e) => {
      try {
        sink.push(JSON.parse(String(e.data)) as Msg);
      } catch {
        /* ignore */
      }
    });
  });
}
const lobby = async (user: string, name: string, sink: Msg[]) =>
  open(`ws://${HOST}/parties/lobby/main?token=${encodeURIComponent(await sign({ username: name }, user))}`, sink);
const room = async (cid: string, user: string, name: string, peer: string, sink: Msg[], closes?: number[]) =>
  open(
    `ws://${HOST}/parties/main/${cid}?token=${encodeURIComponent(await sign({ username: name, cid, peer }, user))}`,
    sink,
    closes,
  );
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const send = (ws: WebSocket, m: object) => ws.send(JSON.stringify(m));

async function contact(user: string, peer: string): Promise<boolean> {
  const res = await fetch(`http://${HOST}/internal/contact`, {
    headers: { authorization: `Bearer ${await sign({ peer }, user, CONTACT_CHECK_AUDIENCE)}` },
  });
  return ((await res.json()) as { contact: boolean }).contact;
}

async function upload(cid: string, user: string, peer: string, persistParam: 0 | 1): Promise<string> {
  const tok = await sign({ username: "x", cid, peer }, user);
  const res = await fetch(`http://${HOST}/media?token=${encodeURIComponent(tok)}&persist=${persistParam}`, {
    method: "POST",
    body: new Uint8Array([1, 2, 3, 4]),
  });
  return ((await res.json()) as { id: string }).id;
}

async function main() {
  let pass = 0;
  let fail = 0;
  const check = (n: string, ok: boolean) => {
    console.log(`${ok ? "✓" : "✗"} ${n}`);
    if (ok) pass++;
    else fail++;
  };
  const cid = conversationId(SECRET as string, A, B);
  const aMsgs: Msg[] = [];
  const bMsgs: Msg[] = [];
  const aLobby = await lobby(A, "alice", aMsgs);
  const bLobby = await lobby(B, "bob", bMsgs);
  await wait(300);
  send(aLobby, { type: "request:send", toUserId: B });
  await wait(300);
  send(bLobby, { type: "request:accept", fromUserId: A });
  await wait(400);
  check("connected", await contact(A, B));

  // Uploads: kept or not follows the mode, whatever the request says.
  const aRoomMsgs: Msg[] = [];
  const aRoom = await room(cid, A, "alice", B, aRoomMsgs);
  await wait(300);
  check("Normal chat: an upload asking for 'not kept' is kept", (await upload(cid, A, B, 0)).startsWith("p"));
  send(aRoom, { type: "mode:secure", clear: false });
  await wait(300);
  check("Secure chat: an upload asking for 'kept' is not kept", (await upload(cid, A, B, 1)).startsWith("e"));
  send(aRoom, { type: "mode:request" });
  await wait(200);
  const bRoomMsgs: Msg[] = [];
  const bCloses: number[] = [];
  const bRoom = await room(cid, B, "bob", A, bRoomMsgs, bCloses);
  await wait(300);
  send(bRoom, { type: "mode:respond", accept: true });
  await wait(300);
  const stored = await encryptedSend(aRoom);
  check("back in Normal, a message is stored", stored);

  // Block.
  send(aLobby, { type: "block:set", userId: B, on: true });
  await wait(500);
  const blocks = [...aMsgs].reverse().find((m) => m.type === "blocks:snapshot") as { blocked: { userId: string; username: string }[] } | undefined;
  check("alice's blocked list has bob, with his name", blocks?.blocked.some((u) => u.userId === B && u.username === "bob") === true);
  check("bob is told alice went offline", bMsgs.some((m) => m.type === "presence:offline" && m.userId === A));
  check("the open chat was closed", bCloses.includes(4003));
  check("no room ticket either way", !(await contact(A, B)) && !(await contact(B, A)));
  const errorsBefore = bMsgs.filter((m) => m.type === "error").length;
  send(bLobby, { type: "request:send", toUserId: A });
  await wait(300);
  check("bob cannot send alice a request", bMsgs.filter((m) => m.type === "error").length > errorsBefore);
  const a2: Msg[] = [];
  const aLobby2 = await lobby(A, "alice", a2);
  await wait(400);
  const snap = a2.find((m) => m.type === "conversations:snapshot") as { conversations: { conversationId: string; blocked?: boolean }[] } | undefined;
  check("the conversation list marks the chat as blocked", snap?.conversations.find((c) => c.conversationId === cid)?.blocked === true);
  aLobby2.close();

  send(aLobby, { type: "block:set", userId: B, on: false });
  await wait(400);
  check("unblocking restores the connection", await contact(A, B));

  // Delete alice's account.
  const res = await fetch(`http://${HOST}/internal/delete-user`, {
    method: "POST",
    headers: { authorization: `Bearer ${await sign({}, A, DELETE_USER_AUDIENCE)}` },
  });
  check("delete-user accepted", res.ok);
  await wait(500);
  check("bob is told the conversation was removed", bMsgs.some((m) => m.type === "conversation:removed" && m.conversationId === cid));
  check("no connection left", !(await contact(B, A)));
  const b2: Msg[] = [];
  const bLobby2 = await lobby(B, "bob", b2);
  await wait(400);
  const bsnap = b2.find((m) => m.type === "conversations:snapshot") as { conversations: { conversationId: string }[] } | undefined;
  check("the chat is gone from bob's list", !!bsnap && !bsnap.conversations.some((c) => c.conversationId === cid));
  const histMsgs: Msg[] = [];
  const bRoom2 = await room(cid, B, "bob", A, histMsgs);
  await wait(400);
  const hist = histMsgs.find((m) => m.type === "history") as { messages: unknown[] } | undefined;
  check("nothing stored is left in the room", (hist?.messages ?? []).length === 0);
  const bad = await fetch(`http://${HOST}/internal/delete-user`, { method: "POST", headers: { authorization: "Bearer nope" } });
  check("delete-user refuses a bad token", bad.status === 401);

  for (const ws of [aLobby, bLobby, aRoom, bRoom, bLobby2, bRoom2]) {
    try {
      ws.close();
    } catch {
      /* already closed */
    }
  }
  await wait(200);
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);

  async function encryptedSend(ws: WebSocket): Promise<boolean> {
    send(ws, { type: "message:send", id: `m-${run}`, ciphertext: "CIPHER", iv: "IV", sentAt: Date.now() });
    await wait(300);
    const sink: Msg[] = [];
    const probe = await room(cid, A, "alice", B, sink);
    await wait(400);
    probe.close();
    const h = sink.find((m) => m.type === "history") as { messages: { id: string }[] } | undefined;
    return !!h?.messages.some((m) => m.id === `m-${run}`);
  }
}

void main();
