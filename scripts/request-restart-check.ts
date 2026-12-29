/**
 * Chat requests survive the lobby being restarted. In production the lobby
 * object is evicted from memory whenever everyone has disconnected; locally
 * the same thing is forced by stopping and starting the Worker.
 *
 *   1. npm run party:dev
 *   2. npx tsx scripts/request-restart-check.ts before
 *   3. stop the Worker (Ctrl+C) and start it again: npm run party:dev
 *   4. npx tsx scripts/request-restart-check.ts after
 *
 * "before" leaves three things in the lobby and writes the ids it used to a
 * temp file; "after" reads that file and checks each one is still there.
 * Not part of `npm run test:realtime`, because of the restart in the middle.
 */
import "dotenv/config";
import { readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SignJWT } from "jose";

const HOST = process.env.NEXT_PUBLIC_PARTYKIT_HOST ?? "127.0.0.1:8787";
const SECRET = process.env.JWT_SECRET;
if (!SECRET) throw new Error("JWT_SECRET missing");
const key = new TextEncoder().encode(SECRET);
const STATE_FILE =
  process.env.RESTART_CHECK_FILE ??
  join(tmpdir(), "privatechat-request-restart-check.json");

type Msg = { type: string; [k: string]: unknown };
type Ids = { asker: string; target: string; away: string; answerer: string };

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

async function before() {
  const run = String(Date.now());
  const ids: Ids = {
    asker: `u-asker-${run}`,
    target: `u-target-${run}`,
    away: `u-away-${run}`,
    answerer: `u-answerer-${run}`,
  };

  // 1) asker -> target, who is offline and stays offline.
  const asker = await open(await token(ids.asker, "asker"), []);
  await wait(300);
  send(asker, { type: "request:send", toUserId: ids.target });

  // 2) away -> answerer; away leaves; answerer accepts. The acceptance has to
  //    wait for away's next visit.
  const away = await open(await token(ids.away, "away"), []);
  const answererMsgs: Msg[] = [];
  const answerer = await open(await token(ids.answerer, "answerer"), answererMsgs);
  await wait(300);
  send(away, { type: "request:send", toUserId: ids.answerer });
  await wait(400);
  away.close();
  await wait(300);
  send(answerer, { type: "request:accept", fromUserId: ids.away });
  await wait(500);

  asker.close();
  answerer.close();
  await wait(200);

  writeFileSync(STATE_FILE, JSON.stringify(ids));
  const accepted = answererMsgs.some((m) => m.type === "request:accepted");
  console.log(
    accepted
      ? `left a waiting request and an undelivered acceptance; ids in ${STATE_FILE}\nnow restart the Worker and run: npx tsx scripts/request-restart-check.ts after`
      : "✗ set-up failed: the acceptance did not go through",
  );
  process.exit(accepted ? 0 : 1);
}

async function after() {
  const ids = JSON.parse(readFileSync(STATE_FILE, "utf8")) as Ids;
  let pass = 0;
  let fail = 0;
  const check = (name: string, ok: boolean) => {
    console.log(`${ok ? "✓" : "✗"} ${name}`);
    if (ok) pass++;
    else fail++;
  };

  const targetMsgs: Msg[] = [];
  const target = await open(await token(ids.target, "target"), targetMsgs);
  await wait(500);
  const incoming = targetMsgs.find((m) => m.type === "requests:snapshot") as
    | { incoming: { userId: string; username: string }[] }
    | undefined;
  check(
    "after a restart the offline person still finds the request waiting",
    !!incoming &&
      incoming.incoming.some(
        (u) => u.userId === ids.asker && u.username === "asker",
      ),
  );

  const askerMsgs: Msg[] = [];
  const asker = await open(await token(ids.asker, "asker"), askerMsgs);
  await wait(500);
  const outgoing = askerMsgs.find((m) => m.type === "requests:snapshot") as
    | { outgoing?: string[] }
    | undefined;
  check(
    "and the asker still sees it as unanswered",
    !!outgoing?.outgoing && outgoing.outgoing.includes(ids.target),
  );

  send(target, { type: "request:accept", fromUserId: ids.asker });
  await wait(500);
  check(
    "the request can still be accepted",
    askerMsgs.some(
      (m) =>
        m.type === "request:accepted" &&
        (m.with as { userId?: string })?.userId === ids.target,
    ),
  );

  const awayMsgs: Msg[] = [];
  const away = await open(await token(ids.away, "away"), awayMsgs);
  await wait(500);
  check(
    "an acceptance given before the restart is delivered after it",
    awayMsgs.some(
      (m) =>
        m.type === "request:accepted" &&
        (m.with as { userId?: string })?.userId === ids.answerer,
    ),
  );

  target.close();
  asker.close();
  away.close();
  await wait(200);
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

const phase = process.argv[2];
if (phase === "before") void before();
else if (phase === "after") void after();
else {
  console.error("usage: tsx scripts/request-restart-check.ts before|after");
  process.exit(2);
}
