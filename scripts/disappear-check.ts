/**
 * Verifies disappearing messages: TTL negotiation and limits, the timer
 * starting only when the recipient has seen the message, and the server-side
 * DO alarm sweep. Requires `wrangler dev`.
 * Run: npx tsx scripts/disappear-check.ts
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

async function ticket(userId: string, username: string, cid: string, peer: string) {
  return new SignJWT({ username, cid, peer })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(userId)
    .setIssuedAt()
    .setExpirationTime("10m")
    .sign(key);
}

function room(cid: string, tok: string, sink: Msg[]): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(
      `ws://${HOST}/parties/main/${cid}?token=${encodeURIComponent(tok)}`,
    );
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
  const aMsgs: Msg[] = [];
  const bMsgs: Msg[] = [];
  const aWs = await room(cid, await ticket(A, "alice", cid, B), aMsgs);
  const bWs = await room(cid, await ticket(B, "bob", cid, A), bMsgs);
  await wait(300);

  // 1) A timer below the 5s minimum is raised to 5s; both members hear it.
  send(aWs, { type: "disappear:set", ttl: 1500 });
  await wait(300);
  check(
    "both members get disappear:state ttl=5000 (raised to the minimum)",
    aMsgs.some((m) => m.type === "disappear:state" && m.ttl === 5000) &&
      bMsgs.some((m) => m.type === "disappear:state" && m.ttl === 5000),
  );

  // 2) A sends a message → relay carries the ttl, but no expiresAt yet: the
  //    clock has not started because B has not seen it.
  send(aWs, { type: "message:send", id: "d1", ciphertext: "X", iv: "Y", sentAt: Date.now() });
  await wait(300);
  const relay = bMsgs.find((m) => m.type === "message:relay" && m.id === "d1");
  check("relay carries ttl=5000", relay?.ttl === 5000);
  check("relay has no expiresAt before it is seen", !!relay && relay.expiresAt === undefined);

  // 3) Not seen yet: nothing is deleted after the ttl has passed.
  await wait(5500);
  check(
    "an unseen message is not deleted when the ttl passes",
    !bMsgs.some((m) => m.type === "messages:deleted"),
  );

  // 4) The sender's own "read" does not start it; B's "read" does.
  send(aWs, { type: "receipt", id: "d1", state: "read" });
  await wait(300);
  check(
    "the sender cannot start their own message's timer",
    !aMsgs.some((m) => m.type === "message:expiry"),
  );
  const seenAt = Date.now();
  send(bWs, { type: "receipt", id: "d1", state: "read" });
  await wait(300);
  const expA = aMsgs.find((m) => m.type === "message:expiry" && m.id === "d1");
  const expB = bMsgs.find((m) => m.type === "message:expiry" && m.id === "d1");
  const exp = expB?.expiresAt as number | undefined;
  check("both members get message:expiry once it is seen", !!expA && !!expB);
  check(
    "expiresAt is ~seen + 5s",
    !!exp && exp >= seenAt + 4500 && exp <= seenAt + 6000,
  );

  // 5) After the timer, the DO alarm sweeps it → messages:deleted broadcast.
  await wait(6000);
  check(
    "alarm deleted the message for everyone after it was seen",
    bMsgs.some(
      (m) => m.type === "messages:deleted" && (m.ids as string[])?.includes("d1"),
    ),
  );

  // 6) Turning it off → new messages have no expiresAt.
  send(aWs, { type: "disappear:set", ttl: 0 });
  await wait(300);
  send(aWs, { type: "message:send", id: "d2", ciphertext: "X", iv: "Y", sentAt: Date.now() });
  await wait(300);
  const relay2 = bMsgs.find((m) => m.type === "message:relay" && m.id === "d2");
  check(
    "with timer off, message has no expiresAt",
    !!relay2 && relay2.expiresAt === undefined,
  );

  aWs.close();
  bWs.close();
  await wait(200);
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

void main();
