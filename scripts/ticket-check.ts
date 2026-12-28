/**
 * End-to-end check of the consent rule through the real API: a room ticket is
 * issued only when the two users have an accepted connection. Also checks the
 * Worker's internal contact endpoint rejects tokens that browsers hold, and
 * the two health routes.
 *
 * Needs the Next.js app, the Worker (`npm run party:dev`) and the database
 * from `.env`. It signs up three throwaway users and deletes them afterwards.
 * Run: APP_URL=http://localhost:3000 npx tsx scripts/ticket-check.ts
 */
import "dotenv/config";
import { createClient } from "@libsql/client";
import {
  generateIdentityKeyPair,
  exportPublicKeyBase64,
  wrapPrivateKey,
} from "../src/lib/crypto/keys";
import { bytesToBase64 } from "../src/lib/crypto/encoding";

const APP = (process.env.APP_URL ?? "http://localhost:3000").replace(/\/$/, "");
const HOST = process.env.NEXT_PUBLIC_PARTYKIT_HOST ?? "127.0.0.1:8787";
const DB_URL = process.env.TURSO_DATABASE_URL;
if (!DB_URL) throw new Error("TURSO_DATABASE_URL missing");

type Msg = { type: string; [k: string]: unknown };
type User = { userId: string; username: string; cookie: string };

const RUN = Date.now().toString(36);
// The signup limiter counts per forwarded address; give each run its own.
const FORWARDED = `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.7`;

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function signup(name: string): Promise<User> {
  const username = `${name}_${RUN}`.slice(0, 20);
  const password = `check-${RUN}-passphrase`;
  const kp = await generateIdentityKeyPair();
  const wrapped = await wrapPrivateKey(kp.privateKey, password);
  const res = await fetch(`${APP}/api/auth/signup`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": FORWARDED },
    body: JSON.stringify({
      username,
      password,
      publicKey: await exportPublicKeyBase64(kp.publicKey),
      wrappedKey: {
        wrapped: bytesToBase64(wrapped.wrapped),
        salt: bytesToBase64(wrapped.salt),
        iv: bytesToBase64(wrapped.iv),
      },
    }),
  });
  if (!res.ok) throw new Error(`signup ${username} failed: ${res.status}`);
  const cookie = (res.headers.get("set-cookie") ?? "").split(";")[0];
  const { userId } = (await res.json()) as { userId: string };
  return { userId, username, cookie };
}

function post(path: string, cookie: string | null, body?: unknown) {
  return fetch(`${APP}${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(cookie ? { cookie } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

const ticketFor = (user: User, peerUserId: string) =>
  post("/api/conversation-token", user.cookie, { peerUserId });

function openWs(url: string, sink: Msg[] = []): Promise<WebSocket> {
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

async function lobbySocket(user: User, sink: Msg[]): Promise<WebSocket> {
  const res = await post("/api/connect-token", user.cookie);
  const { token } = (await res.json()) as { token: string };
  return openWs(
    `ws://${HOST}/parties/lobby/main?token=${encodeURIComponent(token)}`,
    sink,
  );
}

async function main() {
  let pass = 0;
  let fail = 0;
  const check = (name: string, ok: boolean) => {
    console.log(`${ok ? "✓" : "✗"} ${name}`);
    if (ok) pass++;
    else fail++;
  };

  const db = createClient({
    url: DB_URL as string,
    authToken: process.env.TURSO_AUTH_TOKEN || undefined,
  });
  const created: User[] = [];

  try {
    // Health routes: unauthenticated, JSON, nothing private.
    const appHealth = await fetch(`${APP}/api/health`);
    const appBody = (await appHealth.json()) as Record<string, unknown>;
    check(
      "app /api/health reports the database is reachable",
      appHealth.status === 200 && appBody.ok === true && appBody.db === "up",
    );
    const workerHealth = await fetch(`http://${HOST}/health`);
    const workerBody = (await workerHealth.json()) as Record<string, unknown>;
    check(
      "worker /health answers with JSON",
      workerHealth.status === 200 && workerBody.ok === true,
    );

    const alice = await signup("alice");
    const bob = await signup("bob");
    const carol = await signup("carol");
    created.push(alice, bob, carol);

    // No session, bad peers.
    check(
      "no session -> 401",
      (await post("/api/conversation-token", null, { peerUserId: bob.userId })).status === 401,
    );
    check("self as peer -> 400", (await ticketFor(alice, alice.userId)).status === 400);
    check("unknown peer -> 404", (await ticketFor(alice, "no-such-user")).status === 404);

    // The rule: no accepted connection, no ticket.
    const before = await ticketFor(alice, bob.userId);
    check("before any request: no ticket (403)", before.status === 403);
    check(
      "refusal carries no token",
      !("token" in ((await before.json()) as Record<string, unknown>)),
    );

    const aMsgs: Msg[] = [];
    const bMsgs: Msg[] = [];
    const aLobby = await lobbySocket(alice, aMsgs);
    const bLobby = await lobbySocket(bob, bMsgs);
    await wait(300);

    aLobby.send(JSON.stringify({ type: "request:send", toUserId: bob.userId }));
    await wait(400);
    check(
      "request sent but not accepted: still no ticket, either direction",
      (await ticketFor(alice, bob.userId)).status === 403 &&
        (await ticketFor(bob, alice.userId)).status === 403,
    );

    bLobby.send(JSON.stringify({ type: "request:accept", fromUserId: alice.userId }));
    await wait(500);
    const accepted = aMsgs.find((m) => m.type === "request:accepted");
    check("request accepted", !!accepted);

    const aTicket = await ticketFor(alice, bob.userId);
    const aBody = (await aTicket.json()) as { token?: string; conversationId?: string };
    check("after accept: alice gets a ticket", aTicket.status === 200 && !!aBody.token);
    check(
      "ticket is for the conversation the lobby created",
      !!accepted && aBody.conversationId === accepted.conversationId,
    );
    check("after accept: bob gets a ticket too", (await ticketFor(bob, alice.userId)).status === 200);

    // The ticket really opens the room.
    let roomOpened = false;
    try {
      const room = await openWs(
        `ws://${HOST}/parties/main/${aBody.conversationId}?token=${encodeURIComponent(aBody.token ?? "")}`,
      );
      roomOpened = true;
      room.close();
    } catch {
      /* stays false */
    }
    check("the ticket opens the conversation room", roomOpened);

    // A third user who never connected with alice gets nothing.
    check(
      "a user with no accepted connection gets no ticket",
      (await ticketFor(carol, alice.userId)).status === 403 &&
        (await ticketFor(alice, carol.userId)).status === 403,
    );

    // The Worker's internal endpoint must not accept tokens a browser holds.
    const connect = (await (await post("/api/connect-token", alice.cookie)).json()) as {
      token: string;
    };
    const internal = (token?: string) =>
      fetch(`http://${HOST}/internal/contact`, {
        headers: token ? { authorization: `Bearer ${token}` } : {},
      });
    check("internal contact check: no token -> 401", (await internal()).status === 401);
    check(
      "internal contact check: a connect token is not accepted",
      (await internal(connect.token)).status === 401,
    );
    check(
      "internal contact check: a room ticket is not accepted",
      (await internal(aBody.token)).status === 401,
    );

    aLobby.close();
    bLobby.close();
    await wait(200);
  } finally {
    for (const u of created) {
      await db.execute({ sql: "DELETE FROM key_backups WHERE user_id = ?", args: [u.userId] });
      await db.execute({ sql: "DELETE FROM users WHERE id = ?", args: [u.userId] });
    }
    db.close();
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

void main();
