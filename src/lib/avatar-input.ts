/**
 * What the profile route does with the `avatar` a save sends. The editor sends
 * the avatar with every save: a new picture as an image data URL, the stored
 * value unchanged, or nothing to remove it.
 */

/** Data URL cap when the picture goes to Cloudinary (a 512 px WebP is far smaller). */
export const MAX_UPLOAD_AVATAR = 1024 * 1024;
/** Data URL cap when the picture is kept in the database (~64 KB of image bytes). */
export const MAX_STORED_AVATAR = 96 * 1024;

const DATA_URL = /^data:image\/(webp|png|jpeg);base64,[A-Za-z0-9+/]+=*$/;

export type AvatarAction =
  | { kind: "keep" }
  | { kind: "clear" }
  | { kind: "upload"; dataUrl: string }
  | { kind: "store"; dataUrl: string }
  | { kind: "error"; error: "invalid avatar" | "avatar too large" };

export function decideAvatar(
  input: unknown,
  current: string | null,
  cloudinary: boolean,
): AvatarAction {
  if (typeof input !== "string" || input.length === 0) return { kind: "clear" };
  if (input.startsWith("data:")) {
    if (input.length > (cloudinary ? MAX_UPLOAD_AVATAR : MAX_STORED_AVATAR)) {
      return { kind: "error", error: "avatar too large" };
    }
    if (!DATA_URL.test(input)) return { kind: "error", error: "invalid avatar" };
    // With Cloudinary on, a picture still kept in the database moves there
    // the next time the profile is saved.
    if (cloudinary) return { kind: "upload", dataUrl: input };
    return input === current ? { kind: "keep" } : { kind: "store", dataUrl: input };
  }
  // A URL is accepted only as the one already stored: a client cannot point
  // its avatar at an address of its choosing.
  return input === current ? { kind: "keep" } : { kind: "error", error: "invalid avatar" };
}
