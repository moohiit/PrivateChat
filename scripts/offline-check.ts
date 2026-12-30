/**
 * Verifies offline delivery and receipts in a conversation room:
 *  - saving off: a message sent while the other person is away waits on the
 *    server and reaches them, with its original send time, when they open the
 *    chat; their receipts reach the sender live; once delivered it is no
 *    longer held, and the sender is never sent their own queued messages;
 *  - a receipt from the author's own other tab does not drop the queued copy;
 *  - deleting a queued message removes it before delivery;
 *  - saving on: the history the sender loads later says the message was seen.
 * Requires `npm run party:dev` (wrangler dev). Run: npx tsx scripts/offline-check.ts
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
type Stored = { id: string; from: string; sentAt: number; ciphertext?: string; receipt?: string };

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

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const send = (ws: WebSocket, m: object) => ws.send(JSON.stringify(m));

async function main() {
  let pass = 0;
  let fail = 0;
  const check = (n: string, ok: boolean) => {
    console.log(`${ok ? "✓" : "✗"} ${n}`);
    ok ? pass++ : fail++;
  };

  const cid = conversationId(SECRET as string, A, B);
  const tickets = {
    a: await ticket(A, "alice", cid, B),
    b: await ticket(B, "bob", cid, A),
  };
  const room = (who: "a" | "b", sink: Msg[]) =>
    open(`ws://${HOST}/parties/main/${cid}?token=${encodeURIComponent(tickets[who])}`, sink);
  /** Open the room, read the history it sends, and keep the socket open. */
  async function enter(who: "a" | "b") {
    const sink: Msg[] = [];
    const ws = await room(who, sink);
    await wait(400);
    const h = sink.find((m) => m.type === "history") as { messages: Stored[] } | undefined;
    return { ws, sink, history: h?.messages ?? [] };
  }

  // Become contacts.
  const aLobby = await lobby(await connectToken(A, "alice"), []);
  const bLobby = await lobby(await connectToken(B, "bob"), []);
  await wait(300);
  send(aLobby, { type: "request:send", toUserId: B });
  await wait(300);
  send(bLobby, { type: "request:accept", fromUserId: A });
  await wait(400);
  bLobby.close();

  // --- Saving off (default): Bob is away while Alice sends. ---
  const sentAt = Date.now() - 60_000; // a minute ago
  let a = await enter("a");
  send(a.ws, { type: "message:send", id: "m1", ciphertext: "ENC1", iv: "IV1", sentAt });
  send(a.ws, { type: "message:send", id: "m2", ciphertext: "ENC2", iv: "IV2", sentAt: sentAt + 1 });
  // Alice's own other tab acknowledging m2 must not count as delivery.
  send(a.ws, { type: "receipt", id: "m2", state: "delivered" });
  send(a.ws, { type: "message:send", id: "m3", ciphertext: "ENC3", iv: "IV3", sentAt: sentAt + 2 });
  await wait(300);
  send(a.ws, { type: "message:delete", items: [{ id: "m3" }] });
  await wait(300);

  const a2 = await enter("a");
  check("the sender is not sent their own queued messages", a2.history.length === 0);
  a2.ws.close();

  let b = await enter("b");
  const got = (id: string) => b.history.find((m) => m.id === id);
  check("a message sent while away is waiting when the chat opens", !!got("m1"));
  check("it keeps its ciphertext and sender", got("m1")?.ciphertext === "ENC1" && got("m1")?.from === A);
  check("it keeps the time it was sent", got("m1")?.sentAt === sentAt);
  check("the author's own receipt did not drop a queued message", !!got("m2"));
  check("a deleted queued message is not delivered", !got("m3"));
  check("waiting messages arrive in send order", b.history.map((m) => m.id).join() === "m1,m2");

  // Bob's device confirms; Alice (still in the chat) sees each receipt live.
  a.sink.length = 0;
  for (const id of ["m1", "m2"]) {
    send(b.ws, { type: "receipt", id, state: "delivered" });
    send(b.ws, { type: "receipt", id, state: "read" });
  }
  await wait(400);
  const receipts = a.sink.filter((m) => m.type === "receipt");
  check(
    "the sender gets delivered then read for each",
    ["m1", "m2"].every(
      (id) =>
        receipts.some((r) => r.id === id && r.state === "delivered") &&
        receipts.some((r) => r.id === id && r.state === "read"),
    ),
  );
  b.ws.close();
  await wait(200);
  b = await enter("b");
  check("once delivered, the message is no longer held", b.history.length === 0);

  // Live delivery still works and is not delivered twice.
  a.sink.length = 0;
  b.sink.length = 0;
  send(a.ws, { type: "message:send", id: "m4", ciphertext: "ENC4", iv: "IV4", sentAt: Date.now() });
  await wait(300);
  check("with both in the chat the message is relayed live", b.sink.some((m) => m.type === "message:relay" && m.id === "m4"));
  send(b.ws, { type: "receipt", id: "m4", state: "delivered" });
  await wait(300);
  b.ws.close();
  await wait(200);
  b = await enter("b");
  check("a message delivered live is not sent again", b.history.length === 0);
  b.ws.close();

  // --- Saving on: receipts are kept with history. ---
  send(a.ws, { type: "persist:set", on: true });
  b = await enter("b");
  send(b.ws, { type: "persist:set", on: true });
  await wait(300);
  b.ws.close();
  await wait(200);
  send(a.ws, { type: "message:send", id: "s1", ciphertext: "S1", iv: "IV", sentAt: Date.now() });
  send(a.ws, { type: "message:send", id: "s2", ciphertext: "S2", iv: "IV", sentAt: Date.now() + 1 });
  await wait(300);
  a.ws.close();

  b = await enter("b");
  const s1 = b.history.find((m) => m.id === "s1");
  check("saving on: a message sent while away is in history", !!s1 && !s1.receipt);
  send(b.ws, { type: "receipt", id: "s1", state: "delivered" });
  send(b.ws, { type: "receipt", id: "s1", state: "read" });
  send(b.ws, { type: "receipt", id: "s2", state: "delivered" });
  await wait(400);
  b.ws.close();

  a = await enter("a");
  const r = Object.fromEntries(a.history.map((m) => [m.id, m.receipt]));
  check("saving on: the sender's history shows s1 seen", r.s1 === "read");
  check("saving on: and s2 delivered, not seen", r.s2 === "delivered");
  send(a.ws, { type: "receipt", id: "s2", state: "read" });
  await wait(300);
  a.ws.close();
  a = await enter("a");
  check(
    "the author's own read receipt does not mark their message seen",
    a.history.find((m) => m.id === "s2")?.receipt === "delivered",
  );
  send(a.ws, { type: "history:clear" });
  await wait(300);
  a.ws.close();
  aLobby.close();

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
