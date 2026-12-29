/**
 * End-to-end check of forgot-passphrase and change-passphrase through the real
 * API: a recovery code made at sign-up lets the owner set a new passphrase and
 * keep the same key; wrong codes, unknown names and old passphrases are
 * refused; making a new code needs the passphrase and retires the old one.
 *
 * Needs the Next.js app and the database from `.env` (no Worker). It signs up
 * throwaway users and deletes them afterwards.
 * Run: APP_URL=http://localhost:3000 npx tsx scripts/recovery-api-check.ts
 */
import "dotenv/config";
import { createClient } from "@libsql/client";
import {
  exportPublicKeyBase64,
  generateIdentityKeyPair,
  unwrapPrivateKey,
  wrapPrivateKey,
  type WrappedPrivateKey,
} from "../src/lib/crypto/keys";
import {
  generateRecoveryCode,
  recoveryAuthValue,
  unwrapWithRecoveryCode,
  wrapWithRecoveryCode,
} from "../src/lib/crypto/recovery";
import { publicKeyMatchesPrivateKey } from "../src/lib/crypto/trust";
import { base64ToBytes, bytesToBase64 } from "../src/lib/crypto/encoding";

const APP = (process.env.APP_URL ?? "http://localhost:3000").replace(/\/$/, "");
const DB_URL = process.env.TURSO_DATABASE_URL;
if (!DB_URL) throw new Error("TURSO_DATABASE_URL missing");
const RUN = Date.now().toString(36);
// Every request gets its own forwarded address, so the per-address limiter
// (checked on its own at the end) does not interfere with the other checks.
let addr = 0;
const RUN_NET = `10.${Math.floor(Math.random() * 250)}`;
const nextAddress = () => `${RUN_NET}.${Math.floor(++addr / 250) % 250}.${addr % 250}`;

const blob = (w: WrappedPrivateKey) => ({
  wrapped: bytesToBase64(w.wrapped),
  salt: bytesToBase64(w.salt),
  iv: bytesToBase64(w.iv),
});
const unblob = (b: { wrapped: string; salt: string; iv: string }): WrappedPrivateKey => ({
  wrapped: base64ToBytes(b.wrapped),
  salt: base64ToBytes(b.salt),
  iv: base64ToBytes(b.iv),
});

function post(path: string, body: unknown, cookie?: string, from = nextAddress()) {
  return fetch(`${APP}${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-forwarded-for": from,
      ...(cookie ? { cookie } : {}),
    },
    body: JSON.stringify(body),
  });
}
const cookieOf = (res: Response) => (res.headers.get("set-cookie") ?? "").split(";")[0];

async function main() {
  let pass = 0;
  let fail = 0;
  const check = (name: string, ok: boolean) => {
    console.log(`${ok ? "✓" : "✗"} ${name}`);
    if (ok) pass++;
    else fail++;
  };
  const db = createClient({ url: DB_URL as string, authToken: process.env.TURSO_AUTH_TOKEN || undefined });
  const created: string[] = [];

  try {
    // Sign up with a recovery code, as the browser does.
    const username = `rec_${RUN}`.slice(0, 20);
    const first = `first-${RUN}-passphrase`;
    const pair = await generateIdentityKeyPair();
    const publicKey = await exportPublicKeyBase64(pair.publicKey);
    const code = generateRecoveryCode();
    const signup = await post("/api/auth/signup", {
      username,
      password: first,
      publicKey,
      wrappedKey: blob(await wrapPrivateKey(pair.privateKey, first)),
      recovery: {
        auth: await recoveryAuthValue(code),
        wrappedKey: blob(await wrapWithRecoveryCode(pair.privateKey, code)),
      },
    });
    check("sign-up with a recovery code works", signup.ok);
    const { userId } = (await signup.json()) as { userId: string };
    created.push(userId);
    let cookie = cookieOf(signup);

    const status = await fetch(`${APP}/api/auth/recovery`, { headers: { cookie } });
    check("the account reports a recovery code", ((await status.json()) as { enabled: boolean }).enabled === true);

    const stored = await db.execute({ sql: "SELECT auth_hash FROM recovery_keys WHERE user_id = ?", args: [userId] });
    check(
      "the server keeps a hash of the auth value, not the value",
      String(stored.rows[0]?.auth_hash ?? "").startsWith("$argon2id$") &&
        stored.rows[0]?.auth_hash !== (await recoveryAuthValue(code)),
    );

    // Step 1 refusals all look the same.
    const wrongCode = await post("/api/auth/recovery/start", { username, auth: await recoveryAuthValue(generateRecoveryCode()) });
    const unknown = await post("/api/auth/recovery/start", { username: `nobody_${RUN}`.slice(0, 20), auth: await recoveryAuthValue(code) });
    const wrongBody = (await wrongCode.json()) as unknown;
    check(
      "a wrong code and an unknown username get the same 401",
      wrongCode.status === 401 && unknown.status === 401 &&
        JSON.stringify(wrongBody) === JSON.stringify(await unknown.json()),
    );

    // Step 1 with the right code.
    const start = await post("/api/auth/recovery/start", { username: username.toUpperCase(), auth: await recoveryAuthValue(code) });
    const found = (await start.json()) as { userId: string; publicKey: string; recovery: { wrapped: string; salt: string; iv: string } };
    check("the right code returns the recovery copy and the public key", start.ok && found.userId === userId && found.publicKey === publicKey);
    const opened = await unwrapWithRecoveryCode(unblob(found.recovery), code);
    check("the copy opens with the code and holds the account's key", await publicKeyMatchesPrivateKey(opened, publicKey));

    // Step 2: complete with a forged auth value is refused, then the real one.
    const second = `second-${RUN}-passphrase`;
    const newBackup = blob(await wrapPrivateKey(opened, second));
    const forged = await post("/api/auth/recovery/complete", {
      username,
      auth: await recoveryAuthValue(generateRecoveryCode()),
      password: second,
      wrappedKey: newBackup,
    });
    check("completing needs the code too", forged.status === 401);
    const done = await post("/api/auth/recovery/complete", { username, auth: await recoveryAuthValue(code), password: second, wrappedKey: newBackup });
    check("completing with the code signs the person in", done.ok && cookieOf(done).startsWith("pc_"));
    cookie = cookieOf(done) || cookie;

    const oldLogin = await post("/api/auth/login", { username, password: first });
    const newLogin = await post("/api/auth/login", { username, password: second });
    check("the old passphrase no longer signs in", oldLogin.status === 401);
    check("the new passphrase does", newLogin.ok);
    cookie = cookieOf(newLogin) || cookie;

    const backupRes = await fetch(`${APP}/api/auth/key-backup`, { headers: { cookie } });
    const { backup } = (await backupRes.json()) as { backup: { wrapped: string; salt: string; iv: string; publicKey: string } };
    const fromBackup = await unwrapPrivateKey(unblob(backup), second);
    check(
      "the key backup now opens with the new passphrase, same key pair",
      backup.publicKey === publicKey && (await publicKeyMatchesPrivateKey(fromBackup, publicKey)),
    );

    const reuse = await post("/api/auth/recovery/start", { username, auth: await recoveryAuthValue(code) });
    check("the recovery code still works after being used", reuse.ok);

    // A new code needs the passphrase and retires the old one.
    const code2 = generateRecoveryCode();
    const opened2 = await unwrapPrivateKey(unblob(backup), second, { extractable: true });
    const newCodeBody = {
      auth: await recoveryAuthValue(code2),
      wrappedKey: blob(await wrapWithRecoveryCode(opened2, code2)),
    };
    const noPass = await post("/api/auth/recovery", { ...newCodeBody, password: `wrong-${RUN}-passphrase` }, cookie);
    check("a new code is refused with a wrong passphrase", noPass.status === 401);
    const noSession = await post("/api/auth/recovery", { ...newCodeBody, password: second });
    check("and without a session", noSession.status === 401);
    const replaced = await post("/api/auth/recovery", { ...newCodeBody, password: second }, cookie);
    check("with the passphrase a new code is saved", replaced.ok);
    const oldCode = await post("/api/auth/recovery/start", { username, auth: await recoveryAuthValue(code) });
    const newCode = await post("/api/auth/recovery/start", { username, auth: await recoveryAuthValue(code2) });
    check("the old code stops working and the new one works", oldCode.status === 401 && newCode.ok);

    // Change passphrase while signed in.
    const third = `third-${RUN}-passphrase`;
    const thirdBackup = blob(await wrapPrivateKey(opened2, third));
    const badCurrent = await post("/api/auth/passphrase", { currentPassword: first, password: third, wrappedKey: thirdBackup }, cookie);
    check("changing the passphrase needs the current one", badCurrent.status === 401);
    const changed = await post("/api/auth/passphrase", { currentPassword: second, password: third, wrappedKey: thirdBackup }, cookie);
    const afterChange = await post("/api/auth/login", { username, password: third });
    check("with it the passphrase changes", changed.ok && afterChange.ok);

    // An account made without a code (before codes existed) has none to use.
    const plainName = `plain_${RUN}`.slice(0, 20);
    const plainPair = await generateIdentityKeyPair();
    const plain = await post("/api/auth/signup", {
      username: plainName,
      password: first,
      publicKey: await exportPublicKeyBase64(plainPair.publicKey),
      wrappedKey: blob(await wrapPrivateKey(plainPair.privateKey, first)),
    });
    created.push(((await plain.json()) as { userId: string }).userId);
    const plainStatus = await fetch(`${APP}/api/auth/recovery`, { headers: { cookie: cookieOf(plain) } });
    check("sign-up without a code still works, and reports none", plain.ok && ((await plainStatus.json()) as { enabled: boolean }).enabled === false);

    // Guessing codes from one address is cut off after five tries a minute.
    const one = nextAddress();
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) {
      const r = await post(
        "/api/auth/recovery/start",
        { username: `guess_${RUN}`.slice(0, 20), auth: await recoveryAuthValue(generateRecoveryCode()) },
        undefined,
        one,
      );
      statuses.push(r.status);
    }
    check(
      "five wrong tries from one address get 401, the sixth 429",
      statuses.slice(0, 5).every((st) => st === 401) && statuses[5] === 429,
    );
  } finally {
    for (const id of created) {
      await db.execute({ sql: "DELETE FROM recovery_keys WHERE user_id = ?", args: [id] }).catch(() => {});
      await db.execute({ sql: "DELETE FROM key_backups WHERE user_id = ?", args: [id] });
      await db.execute({ sql: "DELETE FROM users WHERE id = ?", args: [id] });
    }
    db.close();
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

void main();
