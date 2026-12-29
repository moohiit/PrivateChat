/**
 * Chat-request rules, standalone (no server needed). Checks the pure logic the
 * lobby uses for requests it keeps in storage (party/requests.ts): what a
 * "request:send" leads to, the limits, the 30-day expiry and the queue of
 * notices for people who were offline. The same rules are exercised against a
 * running Worker in scripts/handshake-check.ts, and across a Worker restart in
 * scripts/request-restart-check.ts.
 * Run: npx tsx scripts/requests-check.ts
 */
import {
  decideSend,
  ENTRY_TTL_MS,
  isUserId,
  liveEntries,
  MAX_INCOMING,
  MAX_OUTGOING,
  MAX_QUEUED,
  pushQueued,
  toPresenceUser,
  type QueuedNotice,
  type SentRequest,
  type StoredRequest,
} from "../party/requests";

function main() {
  let pass = 0;
  let fail = 0;
  const check = (name: string, ok: boolean) => {
    console.log(`${ok ? "✓" : "✗"} ${name}`);
    if (ok) pass++;
    else fail++;
  };

  const NOW = 1_800_000_000_000;
  const alice = { userId: "9b2f6c1e-0d3a-4c57-8a61-2f4b1c7d9e10", username: "alice" };
  const bob = { userId: "1c8e4a70-55d2-4b0f-9f3e-7a6d2b9c0e44", username: "bob" };
  const base = {
    from: alice,
    toUserId: bob.userId,
    alreadyContact: false,
    theirIncoming: [] as StoredRequest[],
    myIncoming: [] as StoredRequest[],
    mySent: [] as SentRequest[],
    now: NOW,
  };

  // 1) ids
  check(
    "an account id (a UUID) is accepted as a request target",
    isUserId(alice.userId),
  );
  check(
    "empty, over-long, non-string and odd-character ids are refused",
    !isUserId("") &&
      !isUserId("x".repeat(65)) &&
      !isUserId(42) &&
      !isUserId({ userId: "a" }) &&
      !isUserId("a:b") &&
      !isUserId("a b") &&
      !isUserId(null),
  );

  // 2) a new request stores both sides
  const fresh = decideSend(base);
  check(
    "a new request is stored under the target with name and time",
    fresh.action === "store" &&
      fresh.incoming.length === 1 &&
      fresh.incoming[0].userId === alice.userId &&
      fresh.incoming[0].username === "alice" &&
      fresh.incoming[0].at === NOW,
  );
  check(
    "and under the sender, so it counts towards their limit",
    fresh.action === "store" &&
      fresh.sent.length === 1 &&
      fresh.sent[0].to === bob.userId &&
      fresh.sent[0].at === NOW,
  );
  check(
    "storing does not change the lists it was given",
    base.theirIncoming.length === 0 && base.mySent.length === 0,
  );

  // 3) refusals
  const toSelf = decideSend({ ...base, toUserId: alice.userId });
  check("a request to yourself is refused", toSelf.action === "refuse");
  const badId = decideSend({ ...base, toUserId: "not an id" });
  check("a request to a malformed id is refused", badId.action === "refuse");
  const contact = decideSend({ ...base, alreadyContact: true });
  check(
    "a request to someone you are already connected with is refused",
    contact.action === "refuse" && /already connected/.test(contact.message),
  );

  // 4) repeats and crossed requests
  const waiting: StoredRequest[] = [{ ...alice, at: NOW - 1000 }];
  const again = decideSend({ ...base, theirIncoming: waiting });
  check(
    "asking the same person twice stores nothing new",
    again.action === "ack",
  );
  const crossed = decideSend({
    ...base,
    myIncoming: [{ ...bob, at: NOW - 1000 }],
  });
  check(
    "asking someone who already asked you counts as accepting",
    crossed.action === "accept",
  );
  const crossedAtLimit = decideSend({
    ...base,
    myIncoming: [{ ...bob, at: NOW - 1000 }],
    mySent: Array.from({ length: MAX_OUTGOING }, (_, i) => ({
      to: `t-${i}`,
      at: NOW,
    })),
  });
  check(
    "that works even when your own limit is reached",
    crossedAtLimit.action === "accept",
  );

  // 5) limits
  const fullSent: SentRequest[] = Array.from(
    { length: MAX_OUTGOING },
    (_, i) => ({ to: `t-${i}`, at: NOW }),
  );
  const tooManySent = decideSend({ ...base, mySent: fullSent });
  check(
    `the ${MAX_OUTGOING + 1}th unanswered request from one person is refused`,
    tooManySent.action === "refuse" && /too many/.test(tooManySent.message),
  );
  const oneLess = decideSend({ ...base, mySent: fullSent.slice(1) });
  check(
    `the ${MAX_OUTGOING}th is still stored`,
    oneLess.action === "store" && oneLess.sent.length === MAX_OUTGOING,
  );
  const fullIncoming: StoredRequest[] = Array.from(
    { length: MAX_INCOMING },
    (_, i) => ({ userId: `s-${i}`, username: `s${i}`, at: NOW }),
  );
  const targetFull = decideSend({ ...base, theirIncoming: fullIncoming });
  check(
    `a person with ${MAX_INCOMING} requests waiting gets no more`,
    targetFull.action === "refuse",
  );

  // 6) expiry
  const mixed = [
    { ...alice, at: NOW - ENTRY_TTL_MS - 1 },
    { ...bob, at: NOW - ENTRY_TTL_MS + 1000 },
  ];
  const live = liveEntries<StoredRequest>(mixed, NOW);
  check(
    "a request older than 30 days is dropped and the list is marked for rewriting",
    live.changed && live.list.length === 1 && live.list[0].userId === bob.userId,
  );
  const untouched = liveEntries<StoredRequest>([mixed[1]], NOW);
  check(
    "a list with nothing expired is left alone",
    !untouched.changed && untouched.list.length === 1,
  );
  check(
    "nothing stored reads as an empty list, with nothing to rewrite",
    liveEntries(undefined, NOW).list.length === 0 &&
      !liveEntries(undefined, NOW).changed,
  );
  const junk = liveEntries<StoredRequest>(
    [null, "x", { userId: "a" }, { ...alice, at: NOW }],
    NOW,
  );
  check(
    "malformed entries are dropped, good ones kept",
    junk.changed && junk.list.length === 1,
  );
  check(
    "a stored value that is not a list is replaced by an empty one",
    liveEntries({ a: 1 }, NOW).changed &&
      liveEntries({ a: 1 }, NOW).list.length === 0,
  );

  // 7) notices for people who were offline
  let queue: QueuedNotice[] = [];
  for (let i = 0; i < MAX_QUEUED + 5; i++) {
    queue = pushQueued(
      queue,
      { type: "request:rejected", byUserId: `u-${i}` },
      NOW + i,
    );
  }
  const first = queue[0].msg;
  const last = queue[queue.length - 1].msg;
  check(
    `the queue keeps the newest ${MAX_QUEUED} notices`,
    queue.length === MAX_QUEUED &&
      first.type === "request:rejected" &&
      first.byUserId === "u-5" &&
      last.type === "request:rejected" &&
      last.byUserId === `u-${MAX_QUEUED + 4}`,
  );

  // 8) what the browser is told
  const shown = toPresenceUser({ ...alice, at: NOW });
  check(
    "the browser gets id and name of a waiting request, not its timestamp",
    Object.keys(shown).sort().join(",") === "userId,username",
  );

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

main();
