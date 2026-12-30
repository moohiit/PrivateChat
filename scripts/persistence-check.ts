/**
 * Chat modes + ciphertext-only history + clear. A new conversation starts in
 * Normal (history kept); Secure stores nothing; going back to Normal needs the
 * other person to accept; going Secure can clear or keep what is saved; the
 * pre-modes "persist:set" still works for old clients; malformed media
 * references are refused.
 * Requires `npm run party:dev` (wrangler dev).
 * Run: npx tsx scripts/persistence-check.ts
 */
import "dotenv/config";
import { SignJWT } from "jose";
import { conversationId } from "../src/lib/conversation-id";
import {
  generateIdentityKeyPair,
  exportPublicKeyBase64,
} from "../src/lib/crypto/keys";
import {
  importPeerPublicKey,
  deriveConversationKey,
  encryptMessage,
  decryptMessage,
} from "../src/lib/crypto/conversation";

const HOST = process.env.NEXT_PUBLIC_PARTYKIT_HOST ?? "127.0.0.1:8787";
const SECRET = process.env.JWT_SECRET;
if (!SECRET) throw new Error("JWT_SECRET missing");
const jwtKey = new TextEncoder().encode(SECRET);

type Msg = { type: string; [k: string]: unknown };

async function ticket(userId: string, username: string, cid: string, peer: string) {
  return new SignJWT({ username, cid, peer })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(userId)
    .setIssuedAt()
    .setExpirationTime("10m")
    .sign(jwtKey);
}

function open(cid: string, tok: string, sink: Msg[]): Promise<WebSocket> {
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
const lastHistory = (msgs: Msg[]) =>
  [...msgs].reverse().find((m) => m.type === "history") as
    | { messages: { id: string; ciphertext: string; iv: string }[] }
    | undefined;

async function main() {
  let pass = 0;
  let fail = 0;
  const check = (name: string, ok: boolean) => {
    console.log(`${ok ? "✓" : "✗"} ${name}`);
    ok ? pass++ : fail++;
  };

  // Unique members per run so the room's DO storage starts clean.
  const run = String(Date.now());
  const A = `u-alice-${run}`;
  const B = `u-bob-${run}`;
  const cid = conversationId(SECRET as string, A, B);

  const aliceKp = await generateIdentityKeyPair();
  const bobKp = await generateIdentityKeyPair();
  const aliceKey = await deriveConversationKey(
    aliceKp.privateKey,
    await importPeerPublicKey(await exportPublicKeyBase64(bobKp.publicKey)),
    cid,
  );

  const aMsgs: Msg[] = [];
  const bMsgs: Msg[] = [];
  const alice = await open(cid, await ticket(A, "alice", cid, B), aMsgs);
  const bob = await open(cid, await ticket(B, "bob", cid, A), bMsgs);
  await wait(400);

  const lastMode = (msgs: Msg[]) =>
    [...msgs].reverse().find((m) => m.type === "mode:state") as
      | { mode?: string; request?: { from: string }; declined?: { by: string } }
      | undefined;

  // 0) a brand-new conversation starts in Normal, for both.
  check("a new conversation starts in Normal", lastMode(aMsgs)?.mode === "normal" && lastMode(bMsgs)?.mode === "normal");

  // 1) alice goes Secure (keeping history): nothing new is stored.
  send(alice, { type: "mode:secure", clear: false });
  await wait(300);
  check("going Secure switches both members", lastMode(aMsgs)?.mode === "secure" && lastMode(bMsgs)?.mode === "secure");
  const aEff1 = [...aMsgs]
    .reverse()
    .find((m) => m.type === "persist:state") as { effective?: boolean } | undefined;
  check("old clients see saving off", aEff1?.effective === false);

  // message while NOT persisting -> must not be stored.
  const m1 = await encryptMessage(aliceKey, "ephemeral one");
  send(alice, { type: "message:send", id: "m1", ...m1, sentAt: 1 });
  await wait(300);

  // 2) alice asks to save; bob sees the request and declines.
  send(alice, { type: "mode:request" });
  await wait(300);
  check("bob sees alice's request to save", lastMode(bMsgs)?.request?.from === A && lastMode(bMsgs)?.mode === "secure");
  send(alice, { type: "mode:respond", accept: true });
  await wait(200);
  check("the asker cannot accept their own request", lastMode(bMsgs)?.mode === "secure");
  send(bob, { type: "mode:respond", accept: false });
  await wait(300);
  check("a decline keeps Secure and tells alice", lastMode(aMsgs)?.mode === "secure" && lastMode(aMsgs)?.declined?.by === B && !lastMode(aMsgs)?.request);

  // alice asks again; bob accepts -> Normal.
  send(alice, { type: "mode:request" });
  await wait(200);
  send(bob, { type: "mode:respond", accept: true });
  await wait(300);
  check("accepting switches to Normal", lastMode(aMsgs)?.mode === "normal" && lastMode(bMsgs)?.mode === "normal");
  const bEff = [...bMsgs]
    .reverse()
    .find((m) => m.type === "persist:state") as { effective?: boolean } | undefined;
  check("old clients see saving on", bEff?.effective === true);

  // A malformed media reference is refused (not relayed, not stored).
  send(alice, { type: "message:send", id: "bad-media", media: { id: "../../etc", iv: "x", mime: "image/webp", size: 1 }, sentAt: 3 });
  await wait(300);
  check("a malformed media reference is not relayed", !bMsgs.some((m) => m.type === "message:relay" && m.id === "bad-media"));

  // message while persisting -> stored.
  const m2 = await encryptMessage(aliceKey, "remembered two");
  send(alice, { type: "message:send", id: "m2", ...m2, sentAt: 2 });
  await wait(400);

  // 3) a fresh connection replays history: m2 only (m1 was ephemeral).
  const cMsgs: Msg[] = [];
  const alice2 = await open(cid, await ticket(A, "alice", cid, B), cMsgs);
  await wait(400);
  const hist = lastHistory(cMsgs);
  const ids = (hist?.messages ?? []).map((m) => m.id);
  check("history replays the persisted message", ids.includes("m2"));
  check("ephemeral message was NOT stored", !ids.includes("m1"));

  // stored body is ciphertext and decrypts to the original.
  const stored = hist?.messages.find((m) => m.id === "m2");
  let decrypted = "";
  if (stored) {
    decrypted = await decryptMessage(aliceKey, {
      ciphertext: stored.ciphertext,
      iv: stored.iv,
    });
  }
  check("stored history decrypts to original plaintext", decrypted === "remembered two");
  check(
    "stored body is ciphertext (server stored no plaintext)",
    !!stored && !stored.ciphertext.includes("remembered"),
  );

  // 4) clear history -> fresh connection sees empty history.
  send(alice2, { type: "history:clear" });
  await wait(400);
  check(
    "all members notified history:cleared",
    aMsgs.concat(bMsgs).some((m) => m.type === "history:cleared"),
  );
  const dMsgs: Msg[] = [];
  const alice3 = await open(cid, await ticket(A, "alice", cid, B), dMsgs);
  await wait(400);
  const hist2 = lastHistory(dMsgs);
  check("history is empty after clear", (hist2?.messages ?? []).length === 0);

  // 5) going Secure with "clear" deletes what is saved, for both.
  const m3 = await encryptMessage(aliceKey, "saved three");
  send(alice, { type: "message:send", id: "m3", ...m3, sentAt: 4 });
  await wait(300);
  const clearedBefore = bMsgs.filter((m) => m.type === "history:cleared").length;
  send(bob, { type: "mode:secure", clear: true });
  await wait(400);
  check("going Secure with clear tells both screens", bMsgs.filter((m) => m.type === "history:cleared").length > clearedBefore);
  const eMsgs: Msg[] = [];
  const alice4 = await open(cid, await ticket(A, "alice", cid, B), eMsgs);
  await wait(400);
  check("…and nothing saved is left", (lastHistory(eMsgs)?.messages ?? []).length === 0 && lastMode(eMsgs)?.mode === "secure");

  // 6) old clients: "persist:set on" from both while Secure = back to Normal.
  send(alice, { type: "persist:set", on: true });
  await wait(200);
  check("old client asking to save makes a request", lastMode(bMsgs)?.request?.from === A);
  send(bob, { type: "persist:set", on: true });
  await wait(300);
  check("the other old client saying yes switches to Normal", lastMode(aMsgs)?.mode === "normal");

  alice.close();
  bob.close();
  alice2.close();
  alice3.close();
  alice4.close();
  await wait(200);

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

void main();
