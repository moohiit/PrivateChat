/**
 * Sign-in check, standalone (no server needed). Checks src/lib/auth-hash.ts:
 * the right passphrase passes, a wrong one fails, a name with no account
 * fails, and that last case does about as much hashing as the others, so the
 * response time does not show whether a username exists.
 * Run: npx tsx scripts/auth-hash-check.ts
 */
import { hashPassword, verifyLogin } from "../src/lib/auth-hash";

async function median(times: number, run: () => Promise<unknown>) {
  const samples: number[] = [];
  for (let i = 0; i < times; i++) {
    const started = performance.now();
    await run();
    samples.push(performance.now() - started);
  }
  samples.sort((a, b) => a - b);
  return samples[Math.floor(samples.length / 2)];
}

async function main() {
  let pass = 0;
  let fail = 0;
  const check = (name: string, ok: boolean) => {
    console.log(`${ok ? "✓" : "✗"} ${name}`);
    if (ok) pass++;
    else fail++;
  };

  const stored = await hashPassword("correct horse battery staple");

  check(
    "the right passphrase signs in",
    (await verifyLogin(stored, "correct horse battery staple")) === true,
  );
  check(
    "a wrong passphrase does not",
    (await verifyLogin(stored, "wrong")) === false,
  );
  check(
    "a name with no account does not, whatever is typed",
    (await verifyLogin(undefined, "correct horse battery staple")) === false &&
      (await verifyLogin(undefined, "")) === false,
  );

  // Timing: warm up once, then compare medians. The bound is loose on purpose;
  // the old code answered in well under a millisecond for an unknown name.
  await verifyLogin(stored, "warm-up");
  await verifyLogin(undefined, "warm-up");
  const known = await median(7, () => verifyLogin(stored, "wrong"));
  const unknown = await median(7, () => verifyLogin(undefined, "wrong"));
  console.log(
    `  wrong passphrase: ${known.toFixed(1)} ms, no account: ${unknown.toFixed(1)} ms`,
  );
  check(
    "no account takes about as long as a wrong passphrase",
    unknown > known * 0.5 && unknown < known * 2,
  );

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

void main();
