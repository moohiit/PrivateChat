/**
 * The About text and its limit (src/lib/profile-fields.ts, saveAbout in
 * src/lib/users.ts), on a throwaway local database:
 *  - it can change 3 times in any 24 hours; the 4th is refused with the time
 *    the next change is allowed (24 hours after the oldest of the three);
 *  - saving the same text again does not use up a change;
 *  - once the oldest change is more than 24 hours old, one more is allowed;
 *  - everyone reads the About; only the account sees its allowance.
 * Run: npx tsx scripts/about-check.ts
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "pc-about-"));
process.env.TURSO_DATABASE_URL = `file:${join(dir, "check.db")}`;
process.env.JWT_SECRET ??= "about-check";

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
  const { aboutAllowance, normalizeAbout, ABOUT_WINDOW_MS } = await import("../src/lib/profile-fields");
  const { db } = await import("../src/lib/db");
  const { createUser, getUserById, saveAbout, toProfile } = await import("../src/lib/users");

  const H = 60 * 60 * 1000;
  const t0 = 1_800_000_000_000;
  check("no edits: 3 left", aboutAllowance([], t0).remaining === 3);
  const full = aboutAllowance([t0, t0 + H, t0 + 2 * H], t0 + 3 * H);
  check("3 edits in a day: none left, next at oldest + 24h", full.remaining === 0 && full.retryAt === t0 + ABOUT_WINDOW_MS);
  check("edits older than 24h do not count", aboutAllowance([t0 - 25 * H, t0, t0 + H], t0 + 2 * H).remaining === 1);
  check("text is trimmed and blank lines folded", normalizeAbout("  hi\r\n\r\n\r\n\r\nthere  ") === "hi\n\nthere");

  await db.execute(
    "CREATE TABLE users (id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE, public_key TEXT NOT NULL, pwd_hash TEXT NOT NULL, created_at INTEGER NOT NULL, display_name TEXT, avatar TEXT)",
  );
  await createUser({ id: "u1", username: "writer", publicKey: "pk", pwdHash: "h", createdAt: t0 });

  const s1 = await saveAbout("u1", "first", t0);
  check("1st change saved, 2 left", s1.ok && s1.remaining === 2);
  const same = await saveAbout("u1", "first", t0 + 1000);
  check("same text again does not count", same.ok && same.remaining === 2);
  const s2 = await saveAbout("u1", "second", t0 + H);
  const s3 = await saveAbout("u1", null, t0 + 2 * H);
  check("2nd and 3rd change saved (3rd clears it)", s2.ok && s3.ok && s3.remaining === 0 && s3.about === null);
  const s4 = await saveAbout("u1", "fourth", t0 + 3 * H);
  check("4th change in the day refused", !s4.ok && s4.retryAt === t0 + ABOUT_WINDOW_MS, JSON.stringify(s4));
  check("…and nothing was written", (await getUserById("u1"))?.about === null);
  const s5 = await saveAbout("u1", "next day", t0 + ABOUT_WINDOW_MS + 1);
  check("once the oldest is 24h old, one more is allowed", s5.ok && s5.remaining === 0);

  const row = (await getUserById("u1"))!;
  const mine = toProfile(row, true);
  const theirs = toProfile(row, false);
  check("others read the About", theirs.about === "next day");
  check("only the account sees its allowance", mine.aboutEditsLeft !== undefined && theirs.aboutEditsLeft === undefined);

  console.log(`\n${pass} passed, ${fail} failed`);
  cleanup();
  if (fail) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  cleanup();
  process.exit(1);
});
