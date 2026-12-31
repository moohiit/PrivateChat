import { base64ToBytes, bytesToBase64 } from "./encoding";

/**
 * Per-conversation E2E crypto (Web Crypto, browser only).
 *
 * Key agreement: ECDH(P-256) between my private key and the peer's public key
 * yields a shared secret, which HKDF-SHA256 (salted by the conversationId)
 * stretches into a per-conversation AES-256-GCM key. Both sides compute the
 * exact same key without ever transmitting it.
 */

const HKDF_INFO = "privatechat/conversation/aesgcm/v1";

export function importPeerPublicKey(spkiBase64: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "spki",
    base64ToBytes(spkiBase64) as BufferSource,
    { name: "ECDH", namedCurve: "P-256" },
    false,
    [],
  );
}

export async function deriveConversationKey(
  myPrivateKey: CryptoKey,
  peerPublicKey: CryptoKey,
  conversationId: string,
): Promise<CryptoKey> {
  const shared = await crypto.subtle.deriveBits(
    { name: "ECDH", public: peerPublicKey },
    myPrivateKey,
    256,
  );
  const hkdfKey = await crypto.subtle.importKey(
    "raw",
    shared,
    "HKDF",
    false,
    ["deriveKey"],
  );
  return crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: new TextEncoder().encode(conversationId),
      info: new TextEncoder().encode(HKDF_INFO),
    },
    hkdfKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

/**
 * Human-verifiable safety number derived from both public keys (order-
 * independent). 60 digits, grouped in fives.
 *
 * It only means something if each side feeds in its OWN public key from its
 * own device (not a copy fetched from the server) together with the key it is
 * actually using for the peer. Then two users reading the same number aloud
 * have shown that neither key was swapped on the way. The caller is
 * responsible for that; see src/lib/client/lobby.tsx.
 */
export async function computeSafetyNumber(
  publicKeyA: string,
  publicKeyB: string,
): Promise<string> {
  const [x, y] = [publicKeyA, publicKeyB].sort();
  const hash = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`${x}|${y}`),
  );
  const bytes = new Uint8Array(hash);
  let digits = "";
  for (let i = 0; i < bytes.length && digits.length < 60; i++) {
    digits += bytes[i].toString().padStart(3, "0");
  }
  digits = digits.slice(0, 60);
  return (digits.match(/.{1,5}/g) ?? []).join(" ");
}

export type EncryptedPayload = { ciphertext: string; iv: string };

/**
 * What a message's ciphertext belongs to. It is passed to AES-GCM as
 * additional data, so the ciphertext opens only under the same conversation,
 * message id and sender: a relay that moves it to another message or claims
 * another person sent it makes decryption fail.
 */
export type MessageContext = {
  conversationId: string;
  messageId: string;
  senderId: string;
};

// One label per kind of ciphertext, so one kind cannot be passed off as
// another (a file's sealed details shown as message text, for example).
const MESSAGE_AAD_LABEL = "privatechat/message/v2";
const DETAILS_AAD_LABEL = "privatechat/media-details/v2";
const MEDIA_AAD_LABEL = "privatechat/media-bytes/v2";

function contextAad(label: string, ctx: MessageContext): Uint8Array {
  // A JSON array keeps the fields apart whatever characters the ids hold.
  return new TextEncoder().encode(
    JSON.stringify([label, ctx.conversationId, ctx.messageId, ctx.senderId]),
  );
}

function gcmParams(iv: Uint8Array, aad?: Uint8Array): AesGcmParams {
  return aad
    ? { name: "AES-GCM", iv: iv as BufferSource, additionalData: aad as BufferSource }
    : { name: "AES-GCM", iv: iv as BufferSource };
}

async function openText(
  key: CryptoKey,
  payload: EncryptedPayload,
  aad?: Uint8Array,
): Promise<string> {
  const pt = await crypto.subtle.decrypt(
    gcmParams(base64ToBytes(payload.iv), aad),
    key,
    base64ToBytes(payload.ciphertext) as BufferSource,
  );
  return new TextDecoder().decode(pt);
}

/**
 * Encrypt message text. With a context (every message the app sends) the
 * ciphertext is bound to its conversation, message id and sender. Without
 * one it is made the way messages were before binding (used by the checks).
 */
export function encryptMessage(
  key: CryptoKey,
  plaintext: string,
  ctx?: MessageContext,
): Promise<EncryptedPayload> {
  return sealText(key, plaintext, ctx ? contextAad(MESSAGE_AAD_LABEL, ctx) : undefined);
}

async function sealText(
  key: CryptoKey,
  plaintext: string,
  aad?: Uint8Array,
): Promise<EncryptedPayload> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt(
    gcmParams(iv, aad),
    key,
    new TextEncoder().encode(plaintext),
  );
  return {
    ciphertext: bytesToBase64(new Uint8Array(ct)),
    iv: bytesToBase64(iv),
  };
}

/**
 * Decrypt message text. With a context, a bound ciphertext must match it.
 * Messages saved before ciphertexts were bound have no additional data, so
 * when the bound attempt fails the unbound one is tried. That cannot open a
 * bound ciphertext under the wrong context: AES-GCM checks the additional
 * data, and a bound ciphertext never opens with none.
 */
export async function decryptMessage(
  key: CryptoKey,
  payload: EncryptedPayload,
  ctx?: MessageContext,
): Promise<string> {
  if (!ctx) return openText(key, payload);
  try {
    return await openText(key, payload, contextAad(MESSAGE_AAD_LABEL, ctx));
  } catch {
    return openText(key, payload);
  }
}

/**
 * Encrypt raw bytes (a photo, voice note or file) with the conversation key.
 * With a context the bytes are bound to the message that carries them.
 */
export async function encryptBytes(
  key: CryptoKey,
  data: Uint8Array,
  ctx?: MessageContext,
): Promise<{ ciphertext: Uint8Array; iv: string }> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt(
    gcmParams(iv, ctx ? contextAad(MEDIA_AAD_LABEL, ctx) : undefined),
    key,
    data as BufferSource,
  );
  return { ciphertext: new Uint8Array(ct), iv: bytesToBase64(iv) };
}

/**
 * Decrypt media bytes. Pass the context for media whose details came sealed
 * (see openMediaDetails): those bytes are always bound, so there is no
 * fallback. Older media, sent with its details in the clear, has none.
 */
export async function decryptBytes(
  key: CryptoKey,
  ciphertext: Uint8Array,
  ivBase64: string,
  ctx?: MessageContext,
): Promise<Uint8Array> {
  const pt = await crypto.subtle.decrypt(
    gcmParams(
      base64ToBytes(ivBase64),
      ctx ? contextAad(MEDIA_AAD_LABEL, ctx) : undefined,
    ),
    key,
    ciphertext as BufferSource,
  );
  return new Uint8Array(pt);
}

/* --------------------------- media details ---------------------------- */

/**
 * A photo, voice note or file's details. Since message format 2 they travel
 * inside the message's ciphertext instead of in the clear.
 */
export type MediaDetails = {
  mime: string;
  size: number; // plaintext bytes
  name?: string; // files
  width?: number; // photos
  height?: number;
  duration?: number; // voice notes, seconds
};

/** Encrypt a media message's details, bound to the message like its text would be. */
export function sealMediaDetails(
  key: CryptoKey,
  details: MediaDetails,
  ctx: MessageContext,
): Promise<EncryptedPayload> {
  return sealText(
    key,
    JSON.stringify({ v: 2, media: details }),
    contextAad(DETAILS_AAD_LABEL, ctx),
  );
}

/**
 * Open a media message's sealed details. Only the bound form exists, so there
 * is no unbound fallback; anything that does not parse as details throws.
 */
export async function openMediaDetails(
  key: CryptoKey,
  payload: EncryptedPayload,
  ctx: MessageContext,
): Promise<MediaDetails> {
  const json = await openText(key, payload, contextAad(DETAILS_AAD_LABEL, ctx));
  const parsed = JSON.parse(json) as { v?: unknown; media?: unknown };
  const m = parsed?.media as Record<string, unknown> | undefined;
  if (parsed?.v !== 2 || !m || typeof m !== "object") {
    throw new Error("not media details");
  }
  const str = (v: unknown, max: number) =>
    typeof v === "string" && v.length > 0 && v.length <= max;
  const num = (v: unknown) =>
    typeof v === "number" && Number.isFinite(v) && v >= 0;
  if (!str(m.mime, 200) || !num(m.size)) throw new Error("bad media details");
  const out: MediaDetails = { mime: m.mime as string, size: m.size as number };
  if (str(m.name, 255)) out.name = m.name as string;
  if (num(m.width)) out.width = m.width as number;
  if (num(m.height)) out.height = m.height as number;
  if (num(m.duration)) out.duration = m.duration as number;
  return out;
}
