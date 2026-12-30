"use client";

import { encryptBytes, decryptBytes } from "@/lib/crypto/conversation";
import { getConversationKey } from "@/lib/crypto/keystore";
import type { MediaRef } from "@/lib/protocol";
import { partyHttpOrigin } from "@/lib/party-host";

/**
 * Encrypted media sharing (photos, voice notes, files). The bytes are
 * AES-GCM-encrypted in the browser with the conversation key, then the
 * ciphertext is uploaded to R2 via the Worker, so R2 holds bytes it cannot
 * read. The accompanying MediaRef (file name, type, size, dimensions,
 * duration) is sent with the message in the clear.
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

/** Encrypt raw bytes with the conversation key and upload the ciphertext to R2. */
async function uploadEncrypted(
  conversationId: string,
  peerUserId: string,
  bytes: Uint8Array,
  persist: boolean,
): Promise<{ id: string; iv: string }> {
  const key = getConversationKey(conversationId);
  if (!key) throw new Error("conversation key unavailable");
  const { ciphertext, iv } = await encryptBytes(key, bytes);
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

/** Compress → encrypt → upload an image. Returns the MediaRef to attach. */
export async function uploadImage(
  conversationId: string,
  peerUserId: string,
  file: File,
  persist: boolean,
): Promise<MediaRef> {
  if (file.size > MAX_IMAGE_BYTES) throw new Error("image too large");
  const { bytes, mime, width, height } = await compressImage(file);
  const { id, iv } = await uploadEncrypted(conversationId, peerUserId, bytes, persist);
  return { id, iv, mime, width, height, size: bytes.length, kind: "image" };
}

/** Encrypt → upload an arbitrary file (no compression). Returns the MediaRef. */
export async function uploadFile(
  conversationId: string,
  peerUserId: string,
  file: File,
  persist: boolean,
): Promise<MediaRef> {
  if (file.size > MAX_FILE_BYTES) throw new Error("file too large");
  const bytes = new Uint8Array(await file.arrayBuffer());
  const { id, iv } = await uploadEncrypted(conversationId, peerUserId, bytes, persist);
  return {
    id,
    iv,
    mime: file.type || "application/octet-stream",
    size: bytes.length,
    kind: "file",
    name: file.name,
  };
}

/** Encrypt → upload a recorded voice clip. Returns the MediaRef to attach. */
export async function uploadAudio(
  conversationId: string,
  peerUserId: string,
  blob: Blob,
  mime: string,
  duration: number,
  persist: boolean,
): Promise<MediaRef> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const { id, iv } = await uploadEncrypted(conversationId, peerUserId, bytes, persist);
  return { id, iv, mime, size: bytes.length, kind: "audio", duration };
}

/** Download → decrypt → object URL for display/playback/save. */
export async function downloadMedia(
  conversationId: string,
  peerUserId: string,
  media: MediaRef,
): Promise<string> {
  const key = getConversationKey(conversationId);
  if (!key) throw new Error("conversation key unavailable");

  const token = await conversationTicket(peerUserId);
  const res = await fetch(
    `${mediaBase()}/media/${conversationId}/${media.id}?token=${encodeURIComponent(token)}`,
  );
  if (!res.ok) throw new Error("download failed");
  const ciphertext = new Uint8Array(await res.arrayBuffer());
  const bytes = await decryptBytes(key, ciphertext, media.iv);
  return URL.createObjectURL(new Blob([bytes as BlobPart], { type: media.mime }));
}
