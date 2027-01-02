/**
 * Conversation verification (src/lib/verification.ts) on a throwaway local
 * database: code format and storage, one waiting code per direction,
 * validation outcomes (right, wrong, expired, revoked, locked, reused, other
 * conversation, other recipient), races, directional states, the key-change
 * reset, retention and account deletion.
 * Run: npx tsx scripts/verification-check.ts
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "pc-verify-"));
process.env.TURSO_DATABASE_URL = `file:${join(dir, "check.db")}`;
process.env.JWT_SECRET ??= "verification-check";

let pass = 0;
let fail = 0;
const check = (name: string, ok: boolean, extra = "") => {
  console.log(`${ok ? "✓" : "✗"} ${name}${extra ? `  (${extra})` : ""}`);
  if (ok) pass++;
  else fail++;
};
const cleanup = () => {
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    /* Windows keeps the database file open until exit */
  }
};

async function main() {
  const V = await import("../src/lib/verification");
  const { db } = await import("../src/lib/db");
  const { createUser, deleteUserRows } = await import("../src/lib/users");

  const SECRET = "test-secret-0123456789abcdef0123456789abcdef";
  const config = { ttlMs: 5 * 60_000, maxAttempts: 5 };
  const errCode = async (p: Promise<unknown>) => {
    try {
      await p;
      return "OK";
    } catch (e) {
      return e instanceof V.VerificationError ? e.code : `THROW ${String(e)}`;
    }
  };

  // --- Code generation -------------------------------------------------
  const codes = Array.from({ length: 20000 }, () => V.generateVerificationCode());
  check("codes are always exactly six digits", codes.every((c) => /^\d{6}$/.test(c)));
  check("leading zeros happen and are kept", codes.some((c) => c.startsWith("0")));
  check("codes spread over the range", new Set(codes).size > 19000, `${new Set(codes).size} distinct of 20000`);
  check("generated with crypto.randomInt, not Math.random", /randomInt/.test(V.generateVerificationCode.toString()) && !/Math\.random/.test(V.generateVerificationCode.toString()));
  for (const bad of ["", "12345", "1234567", "abcdef", "12 345", "１２３４５６", 123456, null]) {
    check(`format refuses ${JSON.stringify(bad)}`, !V.isCodeFormat(bad));
  }
  check("format accepts 012345 as a string", V.isCodeFormat("012345"));
  const c0 = { id: "x", conversationId: "c", generatedBy: "a", intendedFor: "b" };
  check("HMAC depends on the secret", V.hashVerificationCode(SECRET, c0, "123456") !== V.hashVerificationCode(SECRET + "x", c0, "123456"));
  check("HMAC is bound to the challenge and direction", V.hashVerificationCode(SECRET, c0, "123456") !== V.hashVerificationCode(SECRET, { ...c0, intendedFor: "z" }, "123456"));

  // --- Setup --------------------------------------------------------------
  await db.execute(
    "CREATE TABLE users (id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE, public_key TEXT NOT NULL, pwd_hash TEXT NOT NULL, created_at INTEGER NOT NULL, display_name TEXT, avatar TEXT)",
  );
  await db.execute("CREATE TABLE key_backups (user_id TEXT PRIMARY KEY, wrapped TEXT, salt TEXT, iv TEXT)");
  for (const [id, pk] of [["ua", "pkA"], ["ub", "pkB"], ["uc", "pkC"]]) {
    await createUser({ id: id!, username: `user_${id}`, publicKey: pk!, pwdHash: "h", createdAt: 1 });
  }
  const AB = "a".repeat(32);
  const AC = "c".repeat(32);
  const A_B = { conversationId: AB, me: "ua", peer: "ub" };
  const B_A = { conversationId: AB, me: "ub", peer: "ua" };
  let now = 1_900_000_000_000;

  // --- Initial state --------------------------------------------------------
  let s = await V.getVerificationState(A_B, now);
  check("starts NOT_VERIFIED", s.status === "NOT_VERIFIED" && s.directions.every((d) => d.status === "NOT_VERIFIED"));

  // --- Generation -------------------------------------------------------------
  const g1 = await V.createChallenge(A_B, { secret: SECRET, now, config });
  check("generate returns a six-digit code, PENDING", /^\d{6}$/.test(g1.code) && g1.status === "PENDING");
  check("expires 5 minutes later", Date.parse(g1.expiresAt) === now + 5 * 60_000, g1.expiresAt);
  const row = (await db.execute({ sql: "SELECT * FROM chat_verification_challenges WHERE id = ?", args: [g1.id] })).rows[0] as Record<string, unknown>;
  check("the code is not stored, only its HMAC", !Object.values(row).some((v) => String(v).includes(g1.code)) && /^[0-9a-f]{64}$/.test(String(row.code_hmac)));
  check("stored for the right direction", row.generated_by === "ua" && row.intended_for === "ub" && row.conversation_id === AB);
  s = await V.getVerificationState(B_A, now);
  const pendingDir = s.directions.find((d) => d.generatorId === "ua");
  check("status shows the waiting code's expiry, never the code", pendingDir?.status === "PENDING" && pendingDir.expiresAt === g1.expiresAt && !JSON.stringify(s).includes(g1.code));

  const g2 = await V.createChallenge(A_B, { secret: SECRET, now: now + 1000, config });
  const statuses = (await db.execute({ sql: "SELECT id, status FROM chat_verification_challenges WHERE conversation_id = ? AND generated_by = 'ua' ORDER BY created_at", args: [AB] })).rows as unknown as { id: string; status: string }[];
  check("a new code revokes the previous one", statuses.length === 2 && statuses[0]!.status === "REVOKED" && statuses[1]!.status === "PENDING");
  check("the replaced code no longer works", g1.code === g2.code || (await errCode(V.validateChallenge(B_A, g1.code, { secret: SECRET, now: now + 2000 }))) === "INVALID_CODE");

  check("the same request id twice is refused", (await errCode(V.createChallenge(A_B, { secret: SECRET, now: now + 3000, config, requestId: "req-aaaaaaaa" }))) === "OK" && (await errCode(V.createChallenge(A_B, { secret: SECRET, now: now + 4000, config, requestId: "req-aaaaaaaa" }))) === "DUPLICATE_REQUEST");

  // Concurrent generations leave one waiting code.
  now += 10_000;
  const many = await Promise.all(Array.from({ length: 6 }, (_, i) => V.createChallenge(A_B, { secret: SECRET, now: now + i, config }).then(() => "ok", (e) => String(e))));
  const pendingCount = Number(((await db.execute({ sql: "SELECT COUNT(*) AS n FROM chat_verification_challenges WHERE conversation_id = ? AND generated_by = 'ua' AND status = 'PENDING'", args: [AB] })).rows[0] as unknown as { n: number }).n);
  check("simultaneous generations: exactly one waiting code", pendingCount === 1, `${pendingCount} pending; ${many.filter((m) => m !== "ok").length} errors`);

  // --- Validation -------------------------------------------------------------
  now += 60_000;
  const g = await V.createChallenge(A_B, { secret: SECRET, now, config });
  const wrong = g.code === "000000" ? "000001" : "000000";
  check("the generator cannot enter their own code", (await errCode(V.validateChallenge(A_B, g.code, { secret: SECRET, now }))) === "NO_ACTIVE_CHALLENGE");
  check("a code from another conversation does not work", (await errCode(V.validateChallenge({ conversationId: AC, me: "uc", peer: "ua" }, g.code, { secret: SECRET, now }))) === "NO_ACTIVE_CHALLENGE");
  check("someone else in another conversation with the generator cannot use it", (await errCode(V.validateChallenge({ conversationId: AC, me: "ua", peer: "uc" }, g.code, { secret: SECRET, now }))) === "NO_ACTIVE_CHALLENGE");
  check("bad format is refused before any lookup", (await errCode(V.validateChallenge(B_A, "12345", { secret: SECRET, now }))) === "INVALID_FORMAT");
  try {
    await V.validateChallenge(B_A, wrong, { secret: SECRET, now });
    check("wrong code refused", false);
  } catch (e) {
    check("wrong code refused with tries left", e instanceof V.VerificationError && e.code === "INVALID_CODE" && e.attemptsLeft === 4, String((e as { attemptsLeft?: number }).attemptsLeft));
  }
  const ok1 = await V.validateChallenge(B_A, g.code, { secret: SECRET, now: now + 1000 });
  check("right code: PARTIALLY_VERIFIED", ok1.status === "PARTIALLY_VERIFIED");
  const d1 = ok1.directions.find((d) => d.generatorId === "ua" && d.verifierId === "ub");
  check("the direction recorded is B verified A's code", d1?.status === "VERIFIED" && ok1.directions.find((d) => d.generatorId === "ub")?.status === "NOT_VERIFIED");
  check("a used code cannot be used again", (await errCode(V.validateChallenge(B_A, g.code, { secret: SECRET, now: now + 2000 }))) === "NO_ACTIVE_CHALLENGE");
  const sA = await V.getVerificationState(A_B, now + 3000);
  const sB = await V.getVerificationState(B_A, now + 3000);
  check("both participants get the same state", JSON.stringify(sA) === JSON.stringify(sB));

  // Attempts and locking.
  now += 60_000;
  const gL = await V.createChallenge(A_B, { secret: SECRET, now, config });
  const wrongL = gL.code === "999999" ? "999998" : "999999";
  const results: string[] = [];
  for (let i = 0; i < 5; i++) results.push(await errCode(V.validateChallenge(B_A, wrongL, { secret: SECRET, now: now + i })));
  check("5 wrong entries: 4 x INVALID_CODE then TOO_MANY_ATTEMPTS", JSON.stringify(results) === JSON.stringify(["INVALID_CODE", "INVALID_CODE", "INVALID_CODE", "INVALID_CODE", "TOO_MANY_ATTEMPTS"]), JSON.stringify(results));
  check("locked: even the right code fails", (await errCode(V.validateChallenge(B_A, gL.code, { secret: SECRET, now: now + 10 }))) === "TOO_MANY_ATTEMPTS");
  const lockedRow = (await db.execute({ sql: "SELECT status, attempts FROM chat_verification_challenges WHERE id = ?", args: [gL.id] })).rows[0] as unknown as { status: string; attempts: number };
  check("stored as LOCKED after 5 attempts", lockedRow.status === "LOCKED" && Number(lockedRow.attempts) === 5);

  // Expiry.
  now += 60_000;
  const gE = await V.createChallenge(A_B, { secret: SECRET, now, config });
  check("expired code refused", (await errCode(V.validateChallenge(B_A, gE.code, { secret: SECRET, now: now + 5 * 60_000 }))) === "CHALLENGE_EXPIRED");
  const expRow = (await db.execute({ sql: "SELECT status FROM chat_verification_challenges WHERE id = ?", args: [gE.id] })).rows[0] as unknown as { status: string };
  check("and marked EXPIRED", expRow.status === "EXPIRED");

  // Revocation.
  now += 60_000;
  const gR = await V.createChallenge(A_B, { secret: SECRET, now, config });
  check("the other participant cannot revoke it", (await V.revokeChallenge(B_A, now)) === false);
  check("the generator can revoke it", (await V.revokeChallenge(A_B, now)) === true);
  check("revoked code refused", (await errCode(V.validateChallenge(B_A, gR.code, { secret: SECRET, now: now + 1 }))) === "CHALLENGE_REVOKED");

  // Concurrent correct entries: one success, one record.
  now += 60_000;
  const gC = await V.createChallenge(A_B, { secret: SECRET, now, config });
  const before = Number(((await db.execute("SELECT COUNT(*) AS n FROM chat_verification_records")).rows[0] as unknown as { n: number }).n);
  const race = await Promise.all(Array.from({ length: 5 }, () => errCode(V.validateChallenge(B_A, gC.code, { secret: SECRET, now: now + 5 }))));
  const after = Number(((await db.execute("SELECT COUNT(*) AS n FROM chat_verification_records")).rows[0] as unknown as { n: number }).n);
  check("simultaneous right entries: one wins", race.filter((r) => r === "OK").length === 1, JSON.stringify(race));
  check("and exactly one record is written", after - before === 1, `${after - before}`);

  // --- Both directions -------------------------------------------------------
  now += 60_000;
  const gB = await V.createChallenge(B_A, { secret: SECRET, now, config });
  const both = await V.validateChallenge(A_B, gB.code, { secret: SECRET, now: now + 1 });
  check("both directions: MUTUALLY_VERIFIED", both.status === "MUTUALLY_VERIFIED" && both.directions.every((d) => d.status === "VERIFIED"));
  check("a new code after that does not undo it", (await V.createChallenge(A_B, { secret: SECRET, now: now + 2, config })) && (await V.getVerificationState(A_B, now + 3)).status === "MUTUALLY_VERIFIED");
  check("the other conversation is untouched", (await V.getVerificationState({ conversationId: AC, me: "ua", peer: "uc" }, now)).status === "NOT_VERIFIED");

  // --- Reset when a key changes ---------------------------------------------
  await db.execute({ sql: "UPDATE users SET public_key = 'pkB2' WHERE id = 'ub'", args: [] });
  const reset = await V.getVerificationState(A_B, now + 10);
  check("a changed public key resets verification", reset.status === "NOT_VERIFIED", reset.status);
  const resetRows = (await db.execute("SELECT COUNT(*) AS n FROM chat_verification_records WHERE status = 'RESET'")).rows[0] as unknown as { n: number };
  check("old records are marked RESET, not counted again", Number(resetRows.n) > 0 && (await V.getVerificationState(B_A, now + 11)).status === "NOT_VERIFIED");

  // --- Retention and deletion ------------------------------------------------
  await V.pruneChallenges(now + 8 * 24 * 60 * 60 * 1000);
  const leftover = (await db.execute("SELECT status FROM chat_verification_challenges")).rows as unknown as { status: string }[];
  check("old ended challenges are pruned", !leftover.some((r) => ["REVOKED", "EXPIRED", "LOCKED"].includes(r.status)), JSON.stringify(leftover.map((r) => r.status)));

  await deleteUserRows("ub");
  const gone = Number(((await db.execute("SELECT (SELECT COUNT(*) FROM chat_verification_challenges WHERE generated_by = 'ub' OR intended_for = 'ub') + (SELECT COUNT(*) FROM chat_verification_records WHERE verifier_id = 'ub' OR code_generator_id = 'ub') AS n")).rows[0] as unknown as { n: number }).n);
  check("deleting an account removes its verification rows", gone === 0, `${gone} left`);
}

main()
  .catch((e) => {
    console.error(e);
    fail++;
  })
  .finally(() => {
    console.log(`\n${pass} passed, ${fail} failed`);
    cleanup();
    process.exit(fail ? 1 : 0);
  });
