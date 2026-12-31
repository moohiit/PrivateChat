"use client";

import {
  encryptBytes,
  decryptBytes,
  sealMediaDetails,
  type EncryptedPayload,
  type MediaDetails,
  type MessageContext,
} from "@/lib/crypto/conversation";
import { getConversationKey } from "@/lib/crypto/keystore";
import { SEALED_MEDIA_MIME, type MediaRef } from "@/lib/protocol";
import { partyHttpOrigin } from "@/lib/party-host";

/**
 * Encrypted media sharing (photos, voice notes, files). The bytes are
 * AES-GCM-encrypted in the browser with the conversation key and bound to the
 * message that carries them, then the ciphertext is uploaded to R2 via the
 * Worker, so R2 holds bytes it cannot read. The file's details (name, type,
 * size, dimensions, duration) are encrypted into the message itself; the
 * Worker sees only the object id, the IV and the kind (photo, voice, file).
 */

function mediaBase(): string {
  return partyHttpOrigin();
}

async function conversationTicket(peerUserId: string): Promise<string> {
  const res = await fetch("/api/conversation-token", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ peerUserId }),
  });
  if (!res.ok) throw new Error("failed to authorize media");
  const { token } = (await res.json()) as { token: string };
  return token;
}

export const MAX_IMAGE_BYTES = 25 * 1024 * 1024; // reject huge originals
export const MAX_FILE_BYTES = 7 * 1024 * 1024; // fits the Worker's 8 MB upload cap

/** Compress an image to a bounded size using a canvas (WebP, quality 0.82). */
export async function compressImage(
  file: File,
  maxDim = 1600,
  quality = 0.82,
): Promise<{ bytes: Uint8Array; mime: string; width: number; height: number }> {
  const bitmap = await createImageBitmap(file);
  let { width, height } = bitmap;
  const longest = Math.max(width, height);
  if (longest > maxDim) {
    const scale = maxDim / longest;
    width = Math.round(width * scale);
    height = Math.round(height * scale);
  }
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("canvas unsupported");
  ctx.drawImage(bitmap, 0, 0, width, height);
  bitmap.close?.();

  const mime = "image/webp";
  const blob = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error("compression failed"))),
      mime,
      quality,
    ),
  );
  return { bytes: new Uint8Array(await blob.arrayBuffer()), mime, width, height };
}

/**
 * A media message ready to send: `local` is the full reference this device
 * keeps; `wire` is what goes to the Worker, with the details sealed into
 * `ciphertext` and only the id, IV and kind left in `media`.
 */
export type SealedMedia = {
  local: MediaRef;
  wire: EncryptedPayload & { media: MediaRef };
};

async function seal(
  key: CryptoKey,
  ref: MediaRef,
  ctx: MessageContext,
): Promise<SealedMedia> {
  const details: MediaDetails = { mime: ref.mime, size: ref.size };
  if (ref.name !== undefined) details.name = ref.name;
  if (ref.width !== undefined) details.width = ref.width;
  if (ref.height !== undefined) details.height = ref.height;
  if (ref.duration !== undefined) details.duration = ref.duration;
  const payload = await sealMediaDetails(key, details, ctx);
  return {
    local: ref,
    wire: {
      ...payload,
      // The Worker still checks for a type and a size, so it gets fixed values.
      media: { id: ref.id, iv: ref.iv, kind: ref.kind, mime: SEALED_MEDIA_MIME, size: 0 },
    },
  };
}

function keyFor(conversationId: string): CryptoKey {
  const key = getConversationKey(conversationId);
  if (!key) throw new Error("conversation key unavailable");
  return key;
}

/** Encrypt raw bytes with the conversation key and upload the ciphertext to R2. */
async function uploadEncrypted(
  key: CryptoKey,
  ctx: MessageContext,
  peerUserId: string,
  bytes: Uint8Array,
  persist: boolean,
): Promise<{ id: string; iv: string }> {
  const { ciphertext, iv } = await encryptBytes(key, bytes, ctx);
  const token = await conversationTicket(peerUserId);
  // The Worker decides whether the object is kept from the chat's mode; the
  // persist parameter only matters to Workers from before that change.
  const res = await fetch(
    `${mediaBase()}/media?token=${encodeURIComponent(token)}&persist=${persist ? 1 : 0}`,
    { method: "POST", body: ciphertext as BodyInit },
  );
  if (res.status === 429) {
    throw new Error("You've reached today's upload limit (200 MB). Try again tomorrow.");
  }
  if (!res.ok) throw new Error("upload failed");
  const { id } = (await res.json()) as { id: string };
  return { id, iv };
}

/** Compress → encrypt → upload an image, for message `ctx.messageId`. */
export async function uploadImage(
  ctx: MessageContext,
  peerUserId: string,
  file: File,
  persist: boolean,
): Promise<SealedMedia> {
  if (file.size > MAX_IMAGE_BYTES) throw new Error("image too large");
  const key = keyFor(ctx.conversationId);
  const { bytes, mime, width, height } = await compressImage(file);
  const { id, iv } = await uploadEncrypted(key, ctx, peerUserId, bytes, persist);
  return seal(key, { id, iv, mime, width, height, size: bytes.length, kind: "image" }, ctx);
}

/** Encrypt → upload an arbitrary file (no compression). */
export async function uploadFile(
  ctx: MessageContext,
  peerUserId: string,
  file: File,
  persist: boolean,
): Promise<SealedMedia> {
  if (file.size > MAX_FILE_BYTES) throw new Error("file too large");
  const key = keyFor(ctx.conversationId);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const { id, iv } = await uploadEncrypted(key, ctx, peerUserId, bytes, persist);
  return seal(
    key,
    {
      id,
      iv,
      mime: file.type || "application/octet-stream",
      size: bytes.length,
      kind: "file",
      name: file.name,
    },
    ctx,
  );
}

/** Encrypt → upload a recorded voice clip. */
export async function uploadAudio(
  ctx: MessageContext,
  peerUserId: string,
  blob: Blob,
  mime: string,
  duration: number,
  persist: boolean,
): Promise<SealedMedia> {
  const key = keyFor(ctx.conversationId);
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const { id, iv } = await uploadEncrypted(key, ctx, peerUserId, bytes, persist);
  return seal(key, { id, iv, mime, size: bytes.length, kind: "audio", duration }, ctx);
}

/**
 * Download → decrypt → object URL for display/playback/save. `ctx` is given
 * for media whose details came sealed: its bytes are bound to the message.
 */
export async function downloadMedia(
  conversationId: string,
  peerUserId: string,
  media: MediaRef,
  ctx?: MessageContext,
): Promise<string> {
  const key = keyFor(conversationId);

  const token = await conversationTicket(peerUserId);
  const res = await fetch(
    `${mediaBase()}/media/${conversationId}/${media.id}?token=${encodeURIComponent(token)}`,
  );
  if (!res.ok) throw new Error("download failed");
  const ciphertext = new Uint8Array(await res.arrayBuffer());
  const bytes = await decryptBytes(key, ciphertext, media.iv, ctx);
  return URL.createObjectURL(new Blob([bytes as BlobPart], { type: media.mime }));
}
