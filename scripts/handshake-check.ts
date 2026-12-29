/**
 * Phase 3+7 verification: chat-request handshake + server-authoritative
 * conversation snapshot, and the rules for requests kept in storage (repeats,
 * refusals, crossed requests, answers given while the asker is away, the limit
 * per person). Requires `npm run party:dev` (wrangler dev).
 * Run: npx tsx scripts/handshake-check.ts
 */
import "dotenv/config";
import { SignJWT } from "jose";

const HOST = process.env.NEXT_PUBLIC_PARTYKIT_HOST ?? "127.0.0.1:8787";
const SECRET = process.env.JWT_SECRET;
if (!SECRET) throw new Error("JWT_SECRET missing");
const key = new TextEncoder().encode(SECRET);

// Unique ids per run so the lobby's persisted contacts start clean.
const RUN = String(Date.now());
const A = `u-alice-${RUN}`;
const B = `u-bob-${RUN}`;
const C = `u-carol-${RUN}`;

type Msg = { type: string; [k: string]: unknown };

async function token(userId: string, username: string) {
  return new SignJWT({ username })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(userId)
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(key);
}

function open(tok: string, sink: Msg[]): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(
      `ws://${HOST}/parties/lobby/main?token=${encodeURIComponent(tok)}`,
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
  const check = (name: string, ok: boolean) => {
    console.log(`${ok ? "✓" : "✗"} ${name}`);
    ok ? pass++ : fail++;
  };

  const aMsgs: Msg[] = [];
  const bMsgs: Msg[] = [];

  const alice = await open(await token(A, "alice"), aMsgs);
  const bob = await open(await token(B, "bob"), bMsgs);
  await wait(300);

  send(alice, { type: "request:send", toUserId: B });
  await wait(400);
  check(
    "bob receives request:incoming from alice",
    bMsgs.some(
      (m) =>
        m.type === "request:incoming" &&
        (m.from as { userId?: string })?.userId === A,
    ),
  );
  check(
    "alice receives request:sent ack",
    aMsgs.some((m) => m.type === "request:sent" && m.toUserId === B),
  );

  send(bob, { type: "request:accept", fromUserId: A });
  await wait(400);
  const aAcc = aMsgs.find((m) => m.type === "request:accepted");
  const bAcc = bMsgs.find((m) => m.type === "request:accepted");
  check("both sides receive request:accepted", !!aAcc && !!bAcc);
  check(
    "both sides share one conversationId",
    !!aAcc && !!bAcc && aAcc.conversationId === bAcc.conversationId,
  );

  // Contacts see each other online even though both are hidden (default).
  check(
    "contacts see each other online after accept (both hidden)",
    aMsgs.some(
      (m) =>
        m.type === "presence:online" &&
        (m.user as { userId?: string })?.userId === B,
    ),
  );

  // Server-authoritative: a fresh connection (e.g. after reload) gets the
  // conversation in its snapshot — for BOTH the accepter and the requester.
  const aReconnect: Msg[] = [];
  const alice2 = await open(await token(A, "alice"), aReconnect);
  await wait(400);
  const snap = aReconnect.find((m) => m.type === "conversations:snapshot") as
    | { conversations: { peer: { userId: string } }[] }
    | undefined;
  check(
    "requester gets the conversation in conversations:snapshot on reconnect",
    !!snap && snap.conversations.some((c) => c.peer.userId === B),
  );
  const presSnap = aReconnect.find((m) => m.type === "presence:snapshot") as
    | { users: { userId: string }[] }
    | undefined;
  check(
    "hidden contact appears in presence snapshot on reconnect",
    !!presSnap && presSnap.users.some((u) => u.userId === B),
  );

  // offline delivery of a pending request.
  send(alice, { type: "request:send", toUserId: C });
  await wait(300);
  const cMsgs: Msg[] = [];
  const carol = await open(await token(C, "carol"), cMsgs);
  await wait(400);
  const reqSnap = cMsgs.find((m) => m.type === "requests:snapshot") as
    | { incoming: { userId: string }[] }
    | undefined;
  check(
    "carol (was offline) gets pending request in snapshot",
    !!reqSnap && reqSnap.incoming.some((u) => u.userId === A),
  );

  send(carol, { type: "request:reject", fromUserId: A });
  await wait(400);
  check(
    "alice receives request:rejected from carol",
    aMsgs.some((m) => m.type === "request:rejected" && m.byUserId === C),
  );

  /* ---- requests are kept in storage, with limits (party/requests.ts) ---- */

  const errorsOf = (msgs: Msg[]) =>
    msgs.filter((m) => m.type === "error").map((m) => String(m.message));

  // A request to an offline person shows up in the sender's snapshot after a
  // reload, and asking twice does not store it twice.
  const D = `u-dave-${RUN}`;
  send(alice, { type: "request:send", toUserId: D });
  await wait(300);
  send(alice, { type: "request:send", toUserId: D });
  await wait(300);
  const aReload: Msg[] = [];
  const alice3 = await open(await token(A, "alice"), aReload);
  await wait(400);
  const aReq = aReload.find((m) => m.type === "requests:snapshot") as
    | { outgoing?: string[] }
    | undefined;
  check(
    "sender's snapshot lists the unanswered request after a reload",
    !!aReq?.outgoing && aReq.outgoing.includes(D),
  );
  check(
    "an answered request (carol declined) is no longer listed",
    !!aReq?.outgoing && !aReq.outgoing.includes(C),
  );
  const dMsgs: Msg[] = [];
  const dave = await open(await token(D, "dave"), dMsgs);
  await wait(400);
  const dReq = dMsgs.find((m) => m.type === "requests:snapshot") as
    | { incoming: { userId: string }[] }
    | undefined;
  check(
    "asking the same person twice leaves one request waiting",
    !!dReq && dReq.incoming.filter((u) => u.userId === A).length === 1,
  );

  // Refusals.
  const before = errorsOf(aMsgs).length;
  send(alice, { type: "request:send", toUserId: B });
  await wait(300);
  check(
    "a request to an existing contact is refused",
    errorsOf(aMsgs)
      .slice(before)
      .some((e) => /already connected/.test(e)),
  );
  send(alice, { type: "request:send", toUserId: "not an id!" });
  send(alice, { type: "request:send", toUserId: { userId: B } });
  await wait(300);
  check(
    "a malformed target is refused",
    errorsOf(aMsgs).filter((e) => /Invalid request target/.test(e)).length === 2,
  );

  // Crossed requests: each asked the other, so they are connected.
  const E = `u-erin-${RUN}`;
  const F = `u-finn-${RUN}`;
  const eMsgs: Msg[] = [];
  const fMsgs: Msg[] = [];
  const erin = await open(await token(E, "erin"), eMsgs);
  const finn = await open(await token(F, "finn"), fMsgs);
  await wait(300);
  send(erin, { type: "request:send", toUserId: F });
  await wait(300);
  send(finn, { type: "request:send", toUserId: E });
  await wait(400);
  const eAcc = eMsgs.find((m) => m.type === "request:accepted");
  const fAcc = fMsgs.find((m) => m.type === "request:accepted");
  check(
    "asking someone who already asked you connects the two",
    !!eAcc && !!fAcc && eAcc.conversationId === fAcc.conversationId,
  );
  const fReload: Msg[] = [];
  const finn2 = await open(await token(F, "finn"), fReload);
  await wait(400);
  const fReq = fReload.find((m) => m.type === "requests:snapshot") as
    | { incoming: unknown[]; outgoing?: string[] }
    | undefined;
  check(
    "and leaves no request behind on either side",
    !!fReq && fReq.incoming.length === 0 && (fReq.outgoing ?? []).length === 0,
  );

  // An answer given while the asker is away reaches them on their next visit.
  const H = `u-hana-${RUN}`;
  const I = `u-ivan-${RUN}`;
  const hMsgs: Msg[] = [];
  const iMsgs: Msg[] = [];
  const hana = await open(await token(H, "hana"), hMsgs);
  const ivan = await open(await token(I, "ivan"), iMsgs);
  await wait(300);
  send(hana, { type: "request:send", toUserId: I });
  await wait(300);
  hana.close();
  await wait(300);
  send(ivan, { type: "request:accept", fromUserId: H });
  await wait(400);
  const hBack: Msg[] = [];
  const hana2 = await open(await token(H, "hana"), hBack);
  await wait(400);
  const hReq = hBack.find((m) => m.type === "requests:snapshot") as
    | { outgoing?: string[] }
    | undefined;
  check(
    "an acceptance given while the asker was away is delivered when they return",
    hBack.some(
      (m) =>
        m.type === "request:accepted" &&
        (m.with as { userId?: string })?.userId === I,
    ),
  );
  check(
    "and the request is no longer listed as unanswered",
    !!hReq && !(hReq.outgoing ?? []).includes(I),
  );
  const hThird: Msg[] = [];
  const hana3 = await open(await token(H, "hana"), hThird);
  await wait(400);
  check(
    "the notice is delivered once, not on every visit",
    !hThird.some((m) => m.type === "request:accepted"),
  );

  // The limit on unanswered requests from one person.
  const G = `u-gina-${RUN}`;
  const gMsgs: Msg[] = [];
  const gina = await open(await token(G, "gina"), gMsgs);
  await wait(300);
  for (let n = 0; n < 26; n++) {
    send(gina, { type: "request:send", toUserId: `u-nobody-${n}-${RUN}` });
  }
  await wait(1200);
  check(
    "25 unanswered requests are accepted from one person",
    gMsgs.filter((m) => m.type === "request:sent").length === 25,
  );
  check(
    "the 26th is refused",
    errorsOf(gMsgs).filter((e) => /too many unanswered/.test(e)).length === 1,
  );

  alice.close();
  bob.close();
  alice2.close();
  alice3.close();
  carol.close();
  dave.close();
  erin.close();
  finn.close();
  finn2.close();
  ivan.close();
  hana2.close();
  hana3.close();
  gina.close();
  await wait(200);

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

void main();
