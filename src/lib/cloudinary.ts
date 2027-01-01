import { createHash, randomBytes } from "node:crypto";

import { AVATAR_FOLDER, avatarPublicIdFromUrl } from "./avatar-url";

/**
 * Server-side Cloudinary access for profile pictures, over its REST API (no
 * SDK). Only avatars go here: they are public to signed-in users anyway. Chat
 * photos, voice notes and files stay end-to-end encrypted in R2 and never
 * reach Cloudinary.
 *
 * Configuration: NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY and
 * CLOUDINARY_API_SECRET. With none of them set, avatars stay in the database
 * as before. The API secret is used only here, on the server.
 */

export type CloudinaryConfig = { cloudName: string; apiKey: string; apiSecret: string };

/** The configuration, or null when Cloudinary is off. Throws when only part of it is set. */
export function cloudinaryConfig(): CloudinaryConfig | null {
  const cloudName = process.env.NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME ?? "";
  const apiKey = process.env.CLOUDINARY_API_KEY ?? "";
  const apiSecret = process.env.CLOUDINARY_API_SECRET ?? "";
  if (!cloudName && !apiKey && !apiSecret) return null;
  if (!cloudName || !apiKey || !apiSecret) {
    throw new Error(
      "Cloudinary is partly configured: set NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY and CLOUDINARY_API_SECRET together",
    );
  }
  return { cloudName, apiKey, apiSecret };
}

/**
 * Cloudinary's request signature: the signed parameters sorted by name,
 * joined as `a=1&b=2`, the API secret appended, SHA-1 as hex. `file`,
 * `api_key`, `cloud_name` and `resource_type` are never part of it.
 */
export function signParams(params: Record<string, string>, apiSecret: string): string {
  const toSign = Object.keys(params)
    .sort()
    .map((k) => `${k}=${params[k]}`)
    .join("&");
  return createHash("sha1").update(toSign + apiSecret).digest("hex");
}

/** A new, unguessable public id for one of this user's avatars. */
export function newAvatarPublicId(userId: string): string {
  return `${AVATAR_FOLDER}/${userId}/${randomBytes(16).toString("hex")}`;
}

async function signedPost(
  cfg: CloudinaryConfig,
  action: "upload" | "destroy",
  params: Record<string, string>,
  file?: string,
): Promise<Record<string, unknown>> {
  const form = new FormData();
  if (file !== undefined) form.set("file", file);
  for (const [k, v] of Object.entries(params)) form.set(k, v);
  form.set("api_key", cfg.apiKey);
  form.set("signature", signParams(params, cfg.apiSecret));
  const res = await fetch(
    `https://api.cloudinary.com/v1_1/${encodeURIComponent(cfg.cloudName)}/image/${action}`,
    { method: "POST", body: form, cache: "no-store", signal: AbortSignal.timeout(15_000) },
  );
  const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (!res.ok || !data) {
    const message = (data?.error as { message?: string } | undefined)?.message ?? "";
    throw new Error(`Cloudinary ${action} failed (${res.status})${message ? `: ${message}` : ""}`);
  }
  return data;
}

function timestamp(): string {
  return String(Math.floor(Date.now() / 1000));
}

/** Upload an avatar given as an image data URL. Resolves to its https URL. */
export async function uploadAvatar(
  cfg: CloudinaryConfig,
  userId: string,
  dataUrl: string,
): Promise<string> {
  const data = await signedPost(
    cfg,
    "upload",
    { public_id: newAvatarPublicId(userId), timestamp: timestamp() },
    dataUrl,
  );
  if (typeof data.secure_url !== "string") throw new Error("Cloudinary upload returned no URL");
  return data.secure_url;
}

/**
 * Delete an avatar that was replaced or removed, with its resized copies.
 * Best effort: a failure is logged and never fails the request that caused it.
 * Does nothing for a data URL or an address that is not this user's avatar.
 */
export async function deleteAvatar(
  cfg: CloudinaryConfig | null,
  userId: string,
  url: string | null,
): Promise<void> {
  if (!cfg || !url) return;
  const publicId = avatarPublicIdFromUrl(url, cfg.cloudName, userId);
  if (!publicId) return;
  try {
    await signedPost(cfg, "destroy", { invalidate: "true", public_id: publicId, timestamp: timestamp() });
  } catch (err) {
    console.warn("avatar delete failed", err instanceof Error ? err.message : err);
  }
}
