/**
 * Recovery-code crypto, standalone (no server needed). Checks
 * src/lib/crypto/recovery.ts: the code's format and how typed input is read,
 * that the value sent to the server is not the key that locks the copy, and
 * that only the right code opens the copy.
 * Run: npx tsx scripts/recovery-check.ts
 */
import {
  generateRecoveryCode,
  normalizeRecoveryCode,
  recoveryAuthValue,
  unwrapWithRecoveryCode,
  wrapWithRecoveryCode,
} from "../src/lib/crypto/recovery";
import { generateIdentityKeyPair, exportPublicKeyBase64 } from "../src/lib/crypto/keys";
import { publicKeyMatchesPrivateKey } from "../src/lib/crypto/trust";
import { bytesToBase64 } from "../src/lib/crypto/encoding";

async function main() {
  let pass = 0;
  let fail = 0;
  const check = (name: string, ok: boolean) => {
    console.log(`${ok ? "✓" : "✗"} ${name}`);
    if (ok) pass++;
    else fail++;
  };

  // 1) format
  const code = generateRecoveryCode();
  check(
    "a code is five groups of five from Crockford's alphabet",
    /^[0-9A-HJKMNP-TV-Z]{5}(-[0-9A-HJKMNP-TV-Z]{5}){4}$/.test(code),
  );
  const many = new Set(Array.from({ length: 200 }, generateRecoveryCode));
  check("200 codes are all different", many.size === 200);

  // 2) reading what people type
  const canonical = code.replace(/-/g, "");
  check(
    "lower case, spaces and missing dashes are accepted",
    normalizeRecoveryCode(code.toLowerCase().replace(/-/g, " ")) === canonical &&
      normalizeRecoveryCode(canonical) === canonical,
  );
  check(
    "O, I and L are read as 0, 1 and 1",
    normalizeRecoveryCode("O".repeat(25)) === "0".repeat(25) &&
      normalizeRecoveryCode("IL".repeat(12) + "1") === "1".repeat(25),
  );
  check(
    "too short, too long and foreign characters are refused",
    normalizeRecoveryCode(canonical.slice(1)) === null &&
      normalizeRecoveryCode(canonical + "0") === null &&
      normalizeRecoveryCode(canonical.slice(1) + "U") === null,
  );

  // 3) the auth value
  const auth = await recoveryAuthValue(code);
  check(
    "the auth value is the same for every way of typing the code",
    auth === (await recoveryAuthValue(code.toLowerCase().replace(/-/g, ""))),
  );
  check(
    "a different code gives a different auth value",
    auth !== (await recoveryAuthValue(generateRecoveryCode())),
  );

  // 4) the locked copy
  const pair = await generateIdentityKeyPair();
  const publicKey = await exportPublicKeyBase64(pair.publicKey);
  const copy = await wrapWithRecoveryCode(pair.privateKey, code);
  const opened = await unwrapWithRecoveryCode(copy, code.toLowerCase());
  check(
    "the right code opens the copy, and it is the account's key",
    await publicKeyMatchesPrivateKey(opened, publicKey),
  );
  let wrongOpened = false;
  try {
    await unwrapWithRecoveryCode(copy, generateRecoveryCode());
    wrongOpened = true;
  } catch {
    /* expected */
  }
  check("a wrong code does not open it", !wrongOpened);

  // The server holds the auth value (before hashing) and the copy. Using the
  // auth value as if it were the locking key must not open the copy.
  const authBytes = Uint8Array.from(Buffer.from(auth, "base64"));
  const asKey = await crypto.subtle.importKey("raw", authBytes, "AES-GCM", false, ["unwrapKey"]);
  let authOpened = false;
  try {
    await crypto.subtle.unwrapKey(
      "pkcs8",
      copy.wrapped as BufferSource,
      asKey,
      { name: "AES-GCM", iv: copy.iv as BufferSource },
      { name: "ECDH", namedCurve: "P-256" },
      true,
      ["deriveBits"],
    );
    authOpened = true;
  } catch {
    /* expected */
  }
  check("the auth value the server sees cannot open the copy", !authOpened);

  const again = await wrapWithRecoveryCode(pair.privateKey, code);
  check(
    "locking the same key with the same code twice gives different bytes",
    bytesToBase64(again.wrapped) !== bytesToBase64(copy.wrapped) &&
      bytesToBase64(again.salt) !== bytesToBase64(copy.salt),
  );

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

void main();
