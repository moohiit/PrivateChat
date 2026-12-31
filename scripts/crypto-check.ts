/**
 * Crypto verification, standalone (no server needed):
 *  - the ECDH -> HKDF -> AES-GCM key agreement,
 *  - the safety number,
 *  - the check that a public key belongs to a private key (used when an
 *    identity is restored from the server's key backup),
 *  - the trust-on-first-use decision for a contact's public key,
 *  - ciphertexts bound to their message id and sender (AES-GCM additional
 *    data), with messages from before the binding still readable,
 *  - media details sealed inside the message, and media bytes bound to it.
 * Runs the actual browser crypto modules under Node's Web Crypto.
 * Run: npx tsx scripts/crypto-check.ts
 */
import {
  generateIdentityKeyPair,
  exportPublicKeyBase64,
  wrapPrivateKey,
  unwrapPrivateKey,
} from "../src/lib/crypto/keys";
import {
  publicKeyMatchesPrivateKey,
  decidePeerKey,
  firstUsePin,
  acceptedChangePin,
} from "../src/lib/crypto/trust";
import { bytesToBase64 } from "../src/lib/crypto/encoding";
import {
  importPeerPublicKey,
  deriveConversationKey,
  computeSafetyNumber,
  encryptMessage,
  decryptMessage,
  encryptBytes,
  decryptBytes,
  sealMediaDetails,
  openMediaDetails,
  type MessageContext,
} from "../src/lib/crypto/conversation";
import { conversationId as nodeConversationId } from "../src/lib/conversation-id";

/** Web Crypto re-implementation of the lobby's conversation-id derivation. */
async function webConversationId(secret: string, a: string, b: string) {
  const pair = [a, b].sort().join(":");
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(pair));
  return [...new Uint8Array(sig)]
    .map((x) => x.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, 32);
}

/** The mirror point −Q of a P-256 public key Q, as base64 SPKI. */
async function mirrorPublicKey(publicKey: CryptoKey): Promise<string> {
  // The P-256 field prime, 2^256 - 2^224 + 2^192 + 2^96 - 1.
  const P = BigInt(
    "0xffffffff00000001000000000000000000000000ffffffffffffffffffffffff",
  );
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", publicKey));
  const y = BigInt(
    "0x" + [...raw.slice(33)].map((b) => b.toString(16).padStart(2, "0")).join(""),
  );
  const negY = (P - y).toString(16).padStart(64, "0");
  const mirrored = new Uint8Array(raw);
  for (let i = 0; i < 32; i++) {
    mirrored[33 + i] = parseInt(negY.slice(i * 2, i * 2 + 2), 16);
  }
  const key = await crypto.subtle.importKey(
    "raw",
    mirrored,
    { name: "ECDH", namedCurve: "P-256" },
    true,
    [],
  );
  return bytesToBase64(new Uint8Array(await crypto.subtle.exportKey("spki", key)));
}

async function main() {
  let pass = 0;
  let fail = 0;
  const check = (name: string, ok: boolean) => {
    console.log(`${ok ? "✓" : "✗"} ${name}`);
    if (ok) pass++;
    else fail++;
  };

  const convId = "conv-abc123";

  const alice = await generateIdentityKeyPair();
  const bob = await generateIdentityKeyPair();
  const alicePubB64 = await exportPublicKeyBase64(alice.publicKey);
  const bobPubB64 = await exportPublicKeyBase64(bob.publicKey);

  // Each side derives the conversation key from its own private + peer's public.
  const aliceKey = await deriveConversationKey(
    alice.privateKey,
    await importPeerPublicKey(bobPubB64),
    convId,
  );
  const bobKey = await deriveConversationKey(
    bob.privateKey,
    await importPeerPublicKey(alicePubB64),
    convId,
  );

  // 1) alice encrypts, bob decrypts.
  const secret = "the eagle lands at midnight 🦅";
  const payload = await encryptMessage(aliceKey, secret);
  const decrypted = await decryptMessage(bobKey, payload);
  check("alice->bob message round-trips", decrypted === secret);

  // 2) ciphertext is not the plaintext.
  check(
    "payload is ciphertext (not plaintext)",
    !payload.ciphertext.includes("eagle") && payload.ciphertext.length > 0,
  );

  // 3) safety number is order-independent and identical for both.
  const snAB = await computeSafetyNumber(alicePubB64, bobPubB64);
  const snBA = await computeSafetyNumber(bobPubB64, alicePubB64);
  check("safety number is order-independent", snAB === snBA);
  check("safety number is 60 digits in 12 groups", /^(\d{5} ){11}\d{5}$/.test(snAB));

  // 4) a third party (mallory) derives a different key -> cannot decrypt.
  const mallory = await generateIdentityKeyPair();
  const malloryKey = await deriveConversationKey(
    mallory.privateKey,
    await importPeerPublicKey(alicePubB64),
    convId,
  );
  let malloryFailed = false;
  try {
    await decryptMessage(malloryKey, payload);
  } catch {
    malloryFailed = true;
  }
  check("eavesdropper key cannot decrypt", malloryFailed);

  // 5) different conversationId -> different key (no cross-conversation reuse).
  const aliceKeyOther = await deriveConversationKey(
    alice.privateKey,
    await importPeerPublicKey(bobPubB64),
    "different-conversation",
  );
  let wrongConvFailed = false;
  try {
    await decryptMessage(aliceKeyOther, payload);
  } catch {
    wrongConvFailed = true;
  }
  check("different conversationId yields a different key", wrongConvFailed);

  // 6) node (api route) and web-crypto (lobby) conversation ids must match.
  const hmacSecret = "test-secret-xyz";
  const nodeId = nodeConversationId(hmacSecret, "u-bob", "u-alice");
  const webId = await webConversationId(hmacSecret, "u-alice", "u-bob");
  check("node and web-crypto conversation ids match", nodeId === webId);

  // 7) public key ownership: the check a restore runs before saving anything.
  check(
    "own public key matches own private key",
    await publicKeyMatchesPrivateKey(alice.privateKey, alicePubB64),
  );
  check(
    "someone else's public key is rejected",
    !(await publicKeyMatchesPrivateKey(alice.privateKey, bobPubB64)),
  );
  check(
    "a string that is not a public key is rejected",
    !(await publicKeyMatchesPrivateKey(alice.privateKey, "bm90IGEga2V5")) &&
      !(await publicKeyMatchesPrivateKey(alice.privateKey, "")),
  );

  // The real restore path: the key comes back from the backup non-extractable.
  const passphrase = "correct horse battery staple";
  const restored = await unwrapPrivateKey(
    await wrapPrivateKey(alice.privateKey, passphrase),
    passphrase,
  );
  check("restored key is non-extractable", restored.extractable === false);
  check(
    "restore accepted: backup public key belongs to the unwrapped key",
    await publicKeyMatchesPrivateKey(restored, alicePubB64),
  );
  check(
    "restore refused: server sent a different public key with the backup",
    !(await publicKeyMatchesPrivateKey(restored, bobPubB64)),
  );

  // Known precision of the check: ECDH compares x-coordinates, so the mirror
  // point also passes. Show that it is harmless: it yields the same shared key.
  const aliceMirror = await mirrorPublicKey(alice.publicKey);
  const bobKeyViaMirror = await deriveConversationKey(
    bob.privateKey,
    await importPeerPublicKey(aliceMirror),
    convId,
  );
  check(
    "mirror point passes the check but derives the identical shared key",
    aliceMirror !== alicePubB64 &&
      (await publicKeyMatchesPrivateKey(alice.privateKey, aliceMirror)) &&
      (await decryptMessage(bobKeyViaMirror, payload)) === secret,
  );

  // 8) trust on first use for a contact's public key.
  const malloryPubB64 = await exportPublicKeyBase64(mallory.publicKey);
  check("no pin yet -> first-use", decidePeerKey(null, bobPubB64) === "first-use");
  const pin = firstUsePin("u-bob", bobPubB64, 1000);
  check(
    "first use pins the served key",
    pin.publicKeyBase64 === bobPubB64 && pin.changes === 0 && pin.firstSeenAt === 1000,
  );
  check("same key later -> match", decidePeerKey(pin.publicKeyBase64, bobPubB64) === "match");
  check(
    "different key later -> changed (not used)",
    decidePeerKey(pin.publicKeyBase64, malloryPubB64) === "changed",
  );
  const repinned = acceptedChangePin(pin, malloryPubB64, 2000);
  check(
    "accepting a change re-pins and records it",
    repinned.publicKeyBase64 === malloryPubB64 &&
      repinned.changes === 1 &&
      repinned.firstSeenAt === 1000 &&
      repinned.pinnedAt === 2000 &&
      decidePeerKey(repinned.publicKeyBase64, malloryPubB64) === "match",
  );

  // 9) a key swap shows up in the safety numbers when each side uses its OWN
  // locally stored public key: alice was given mallory's key as "bob".
  const snAliceSwapped = await computeSafetyNumber(alicePubB64, malloryPubB64);
  const snBobHonest = await computeSafetyNumber(bobPubB64, alicePubB64);
  check("swapped key -> safety numbers differ", snAliceSwapped !== snBobHonest);

  // 10) ciphertexts bound to their conversation, message id and sender.
  const fails = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      return false;
    } catch {
      return true;
    }
  };
  const ctx: MessageContext = { conversationId: convId, messageId: "m-1", senderId: "u-alice" };
  const bound = await encryptMessage(aliceKey, secret, ctx);
  check("bound message round-trips", (await decryptMessage(bobKey, bound, ctx)) === secret);
  check(
    "bound message moved to another id does not decrypt",
    await fails(() => decryptMessage(bobKey, bound, { ...ctx, messageId: "m-2" })),
  );
  check(
    "bound message claimed by the other sender does not decrypt",
    await fails(() => decryptMessage(bobKey, bound, { ...ctx, senderId: "u-bob" })),
  );
  check(
    "bound message under another conversation id does not decrypt",
    await fails(() => decryptMessage(bobKey, bound, { ...ctx, conversationId: "conv-other" })),
  );
  check(
    "bound message does not decrypt without its context",
    await fails(() => decryptMessage(bobKey, bound)),
  );
  // A message saved before the binding (no additional data) still reads.
  check(
    "message from before the binding still decrypts with a context",
    (await decryptMessage(bobKey, payload, ctx)) === secret &&
      (await decryptMessage(bobKey, payload, { ...ctx, messageId: "m-9" })) === secret,
  );
  // Ids are kept apart, so "a" + "b|c" is not the same context as "a|b" + "c".
  const tricky = await encryptMessage(aliceKey, secret, { ...ctx, messageId: "a", senderId: "b|c" });
  check(
    "context fields cannot be shifted between id and sender",
    await fails(() => decryptMessage(bobKey, tricky, { ...ctx, messageId: "a|b", senderId: "c" })),
  );

  // 11) media details sealed in the message; bytes bound to the message.
  const details = { mime: "application/pdf", size: 1234, name: "plan.pdf" };
  const sealed = await sealMediaDetails(aliceKey, details, ctx);
  check(
    "sealed details hide the name and type",
    !sealed.ciphertext.includes("plan") && !sealed.ciphertext.includes("pdf"),
  );
  const opened = await openMediaDetails(bobKey, sealed, ctx);
  check(
    "sealed details open for the right message",
    opened.mime === details.mime && opened.size === details.size && opened.name === details.name,
  );
  check(
    "sealed details moved to another message do not open",
    await fails(() => openMediaDetails(bobKey, sealed, { ...ctx, messageId: "m-2" })),
  );
  check(
    "plain message text is not accepted as media details",
    await fails(() => openMediaDetails(bobKey, bound, ctx)),
  );
  check(
    "sealed details are not accepted as message text",
    await fails(() => decryptMessage(bobKey, sealed, ctx)),
  );
  const bytes = new Uint8Array([1, 2, 3, 4, 5, 250]);
  const enc = await encryptBytes(aliceKey, bytes, ctx);
  const dec = await decryptBytes(bobKey, enc.ciphertext, enc.iv, ctx);
  check("bound media bytes round-trip", dec.length === bytes.length && dec.every((b, i) => b === bytes[i]));
  check(
    "bound media bytes under another message do not decrypt",
    await fails(() => decryptBytes(bobKey, enc.ciphertext, enc.iv, { ...ctx, messageId: "m-2" })),
  );
  check(
    "bound media bytes do not decrypt without the context",
    await fails(() => decryptBytes(bobKey, enc.ciphertext, enc.iv)),
  );
  const oldEnc = await encryptBytes(aliceKey, bytes);
  check(
    "media bytes from before the binding still decrypt",
    (await decryptBytes(bobKey, oldEnc.ciphertext, oldEnc.iv)).length === bytes.length,
  );

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

void main();
