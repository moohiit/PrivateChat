/**
 * Profile pictures stored on Cloudinary, shared by the server and the browser.
 *
 * An avatar is stored as the `secure_url` Cloudinary returns, for example
 *   https://res.cloudinary.com/<cloud>/image/upload/v1767250000/privatechat/avatars/<userId>/<32 hex>.webp
 * The public id holds a random part, so the address cannot be guessed from the
 * user id. Older avatars (and setups without Cloudinary) are small data URLs
 * kept in the database; those are shown as they are.
 */

/** Cloudinary cloud name, fixed at build time. Empty when Cloudinary is off. */
export const CLOUDINARY_CLOUD_NAME = process.env.NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME ?? "";

/** Folder every avatar is uploaded into. */
export const AVATAR_FOLDER = "privatechat/avatars";

/** Side of the square picture the browser uploads: large with Cloudinary, small without. */
export const AVATAR_UPLOAD_DIM = CLOUDINARY_CLOUD_NAME ? 512 : 128;

function uploadPrefix(cloudName: string): string {
  return `https://res.cloudinary.com/${cloudName}/image/upload/`;
}

/**
 * The public id of an avatar at `url` in `cloudName`, or null when the URL is
 * not one of ours. With `userId`, it must also belong to that user.
 */
export function avatarPublicIdFromUrl(
  url: string,
  cloudName: string,
  userId?: string,
): string | null {
  if (!cloudName) return null;
  const prefix = uploadPrefix(cloudName);
  if (!url.startsWith(prefix)) return null;
  const m = /^(?:v\d+\/)?(privatechat\/avatars\/([A-Za-z0-9_-]{1,64})\/[0-9a-f]{32})\.[a-z0-9]{2,5}$/.exec(
    url.slice(prefix.length),
  );
  if (!m) return null;
  if (userId !== undefined && m[2] !== userId) return null;
  return m[1];
}

/**
 * Cloudinary serves a square crop sized for where the avatar is shown. Sizes
 * are rounded up to three steps (at twice the CSS size, for sharp screens) so
 * each picture has few stored variants. Anything else is returned unchanged.
 */
export function sizedAvatarUrl(
  url: string,
  cssPx: number,
  cloudName: string = CLOUDINARY_CLOUD_NAME,
): string {
  if (!avatarPublicIdFromUrl(url, cloudName)) return url;
  const want = cssPx * 2;
  const side = want <= 96 ? 96 : want <= 256 ? 256 : 512;
  const prefix = uploadPrefix(cloudName);
  return `${prefix}c_fill,w_${side},h_${side},f_auto,q_auto/${url.slice(prefix.length)}`;
}
