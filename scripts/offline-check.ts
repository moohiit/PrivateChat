/**
 * Verifies messages sent while the other person is away, and receipts:
 *  - Normal: the message waits in the stored history and reaches them, with
 *    its original send time, when they open the chat; their receipts reach the
 *    sender live and are kept, so the history the sender loads later says
 *    delivered or seen; the author's own receipts (another tab) do not count;
 *  - Secure: nothing is stored, so there is nothing waiting.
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
  /** Open the room, read the history it sends, and keep the socket open. */
  async function enter(who: "a" | "b") {
    const sink: Msg[] = [];
    const ws = await open(
      `ws://${HOST}/parties/main/${cid}?token=${encodeURIComponent(tickets[who])}`,
      sink,
    );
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

  // --- Normal (the default): Bob is away while Alice sends. ---
  const sentAt = Date.now() - 60_000; // a minute ago
  let a = await enter("a");
  send(a.ws, { type: "message:send", id: "m1", ciphertext: "ENC1", iv: "IV1", sentAt });
  send(a.ws, { type: "message:send", id: "m2", ciphertext: "ENC2", iv: "IV2", sentAt: sentAt + 1 });
  // Alice's own other tab acknowledging her message must not count.
  send(a.ws, { type: "receipt", id: "m2", state: "read" });
  await wait(400);

  let b = await enter("b");
  const got = (id: string) => b.history.find((m) => m.id === id);
  check("a message sent while away is waiting when the chat opens", !!got("m1"));
  check("it keeps its ciphertext and sender", got("m1")?.ciphertext === "ENC1" && got("m1")?.from === A);
  check("it keeps the time it was sent", got("m1")?.sentAt === sentAt);
  check("it arrives unconfirmed, so the recipient's app confirms it", !got("m1")?.receipt && !got("m2")?.receipt);
  check("the author's own receipt did not mark it seen", got("m2")?.receipt === undefined);

  // Bob's device confirms; Alice (still in the chat) sees each receipt live.
  a.sink.length = 0;
  send(b.ws, { type: "receipt", id: "m1", state: "delivered" });
  send(b.ws, { type: "receipt", id: "m1", state: "read" });
  send(b.ws, { type: "receipt", id: "m2", state: "delivered" });
  await wait(400);
  const live = a.sink.filter((m) => m.type === "receipt");
  check(
    "the sender gets the receipts live",
    live.some((r) => r.id === "m1" && r.state === "read") &&
      live.some((r) => r.id === "m2" && r.state === "delivered"),
  );
  b.ws.close();
  a.ws.close();
  await wait(200);

  a = await enter("a");
  const r = Object.fromEntries(a.history.map((m) => [m.id, m.receipt]));
  check("the sender's history later shows m1 seen", r.m1 === "read");
  check("and m2 delivered, not seen", r.m2 === "delivered");
  // A later "delivered" does not take a message back from seen.
  b = await enter("b");
  check("the recipient's history marks m1 as already seen", b.history.find((m) => m.id === "m1")?.receipt === "read");
  send(b.ws, { type: "receipt", id: "m1", state: "delivered" });
  await wait(300);
  b.ws.close();
  a.ws.close();
  a = await enter("a");
  check("a receipt never goes back from seen", a.history.find((m) => m.id === "m1")?.receipt === "read");

  // Deleting a message removes it and its receipt with it.
  send(a.ws, { type: "message:delete", items: [{ id: "m1" }] });
  await wait(300);
  a.ws.close();
  a = await enter("a");
  check("a deleted message is gone from history", !a.history.some((m) => m.id === "m1"));

  // --- Secure: nothing stored, so nothing waits. ---
  send(a.ws, { type: "mode:secure", clear: true });
  await wait(300);
  send(a.ws, { type: "message:send", id: "x1", ciphertext: "X1", iv: "IV", sentAt: Date.now() });
  await wait(300);
  a.ws.close();
  b = await enter("b");
  check("Secure: nothing is kept for someone who was away", b.history.length === 0);
  b.ws.close();
  aLobby.close();

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
