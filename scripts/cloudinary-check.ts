/**
 * Profile pictures on Cloudinary, standalone (no network, no account): the
 * request signature against Cloudinary's own documented examples, the shape
 * of the upload and delete requests (with fetch replaced), which addresses
 * count as a user's avatar, the resized delivery URL, and what the profile
 * route does with each kind of `avatar` a save can send.
 * Run: npx tsx scripts/cloudinary-check.ts
 */
import {
  avatarPublicIdFromUrl,
  sizedAvatarUrl,
} from "../src/lib/avatar-url";
import { decideAvatar, MAX_STORED_AVATAR, MAX_UPLOAD_AVATAR } from "../src/lib/avatar-input";
import {
  cloudinaryConfig,
  deleteAvatar,
  newAvatarPublicId,
  signParams,
  uploadAvatar,
  type CloudinaryConfig,
} from "../src/lib/cloudinary";

let pass = 0;
let fail = 0;
const check = (name: string, ok: boolean) => {
  console.log(`${ok ? "✓" : "✗"} ${name}`);
  if (ok) pass++;
  else fail++;
};

type Sent = { url: string; fields: Record<string, string> };
const sent: Sent[] = [];
let reply: { status: number; body: unknown } = { status: 200, body: {} };
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const fields: Record<string, string> = {};
  (init?.body as FormData).forEach((v, k) => (fields[k] = String(v)));
  sent.push({ url: String(input), fields });
  return new Response(JSON.stringify(reply.body), { status: reply.status });
}) as typeof fetch;

async function main() {
  // --- Signature: the two worked examples in Cloudinary's docs (secret "abcd").
  check(
    "signature matches the documented timestamp-only example",
    signParams({ timestamp: "1315060510" }, "abcd") === "a21ad0f63beb4de2e5575204b79ab90bffb02c10",
  );
  check(
    "signature sorts parameters (documented eager/public_id example)",
    signParams(
      {
        timestamp: "1315060510",
        public_id: "sample_image",
        eager: "w_400,h_300,c_pad|w_260,h_200,c_crop",
      },
      "abcd",
    ) === "bfd09f95f331f558cbd1320e67aa8d488770583e",
  );

  // --- Configuration.
  const saved = {
    c: process.env.NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME,
    k: process.env.CLOUDINARY_API_KEY,
    s: process.env.CLOUDINARY_API_SECRET,
  };
  delete process.env.NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME;
  delete process.env.CLOUDINARY_API_KEY;
  delete process.env.CLOUDINARY_API_SECRET;
  check("no variables: Cloudinary is off", cloudinaryConfig() === null);
  process.env.NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME = "democloud";
  let threw = false;
  try {
    cloudinaryConfig();
  } catch {
    threw = true;
  }
  check("only part of the variables: fails loudly", threw);
  process.env.CLOUDINARY_API_KEY = "123456789012345";
  process.env.CLOUDINARY_API_SECRET = "s3cret";
  const cfg = cloudinaryConfig() as CloudinaryConfig;
  check("all three variables: configured", cfg?.cloudName === "democloud" && cfg.apiSecret === "s3cret");

  // --- Public ids and addresses.
  const uid = "6f1c2a9e-3b4d-4c5e-8f70-1a2b3c4d5e6f";
  const pid = newAvatarPublicId(uid);
  check("public id is in the user's folder with a random part", /^privatechat\/avatars\/[0-9a-f-]{36}\/[0-9a-f]{32}$/.test(pid));
  check("public ids differ each time", newAvatarPublicId(uid) !== pid);
  const url = `https://res.cloudinary.com/democloud/image/upload/v1767250000/${pid}.webp`;
  check("own avatar URL gives its public id", avatarPublicIdFromUrl(url, "democloud", uid) === pid);
  check("URL without a version also parses", avatarPublicIdFromUrl(url.replace("v1767250000/", ""), "democloud") === pid);
  check("another user's avatar is not yours", avatarPublicIdFromUrl(url, "democloud", "someone-else") === null);
  check("another cloud is rejected", avatarPublicIdFromUrl(url, "othercloud") === null);
  check("a data URL is not a Cloudinary avatar", avatarPublicIdFromUrl("data:image/webp;base64,AAAA", "democloud") === null);
  check(
    "a path outside the avatar folder is rejected",
    avatarPublicIdFromUrl("https://res.cloudinary.com/democloud/image/upload/v1/other/x.webp", "democloud") === null,
  );

  // --- Delivery sizes.
  check(
    "small avatar is fetched at 96 px",
    sizedAvatarUrl(url, 32, "democloud") ===
      `https://res.cloudinary.com/democloud/image/upload/c_fill,w_96,h_96,f_auto,q_auto/v1767250000/${pid}.webp`,
  );
  check("profile page avatar is fetched at 256 px", sizedAvatarUrl(url, 112, "democloud").includes("/c_fill,w_256,h_256,"));
  check("profile card is fetched at 512 px", sizedAvatarUrl(url, 304, "democloud").includes("/c_fill,w_512,h_512,"));
  check("data URLs are shown unchanged", sizedAvatarUrl("data:image/webp;base64,AAAA", 32, "democloud") === "data:image/webp;base64,AAAA");
  check("with Cloudinary off, URLs are unchanged", sizedAvatarUrl(url, 32, "") === url);

  // --- Upload request.
  const dataUrl = "data:image/webp;base64,UklGRiIAAABXRUJQ";
  const returned = `https://res.cloudinary.com/democloud/image/upload/v1767250001/privatechat/avatars/${uid}/${"a".repeat(32)}.webp`;
  reply = { status: 200, body: { secure_url: returned } };
  const got = await uploadAvatar(cfg, uid, dataUrl);
  const up = sent.at(-1)!;
  check("upload returns the secure URL", got === returned);
  check("upload goes to the image upload endpoint", up.url === "https://api.cloudinary.com/v1_1/democloud/image/upload");
  check("upload sends the file, key, public id and timestamp", up.fields.file === dataUrl && up.fields.api_key === cfg.apiKey && up.fields.public_id.startsWith(`privatechat/avatars/${uid}/`) && /^\d{10}$/.test(up.fields.timestamp));
  check(
    "upload signature covers public id and timestamp only",
    up.fields.signature === signParams({ public_id: up.fields.public_id, timestamp: up.fields.timestamp }, cfg.apiSecret),
  );
  check("the API secret is never sent", !Object.values(up.fields).includes(cfg.apiSecret));

  reply = { status: 401, body: { error: { message: "Invalid Signature" } } };
  let upErr = "";
  try {
    await uploadAvatar(cfg, uid, dataUrl);
  } catch (e) {
    upErr = (e as Error).message;
  }
  check("a rejected upload throws with Cloudinary's reason", upErr.includes("401") && upErr.includes("Invalid Signature"));

  // --- Delete request.
  reply = { status: 200, body: { result: "ok" } };
  const before = sent.length;
  await deleteAvatar(cfg, uid, url);
  const del = sent.at(-1)!;
  check("delete goes to the destroy endpoint", sent.length === before + 1 && del.url === "https://api.cloudinary.com/v1_1/democloud/image/destroy");
  check("delete names the public id and clears cached copies", del.fields.public_id === pid && del.fields.invalidate === "true");
  check(
    "delete signature covers invalidate, public id and timestamp",
    del.fields.signature === signParams({ invalidate: "true", public_id: pid, timestamp: del.fields.timestamp }, cfg.apiSecret),
  );
  const n = sent.length;
  await deleteAvatar(cfg, uid, "data:image/webp;base64,AAAA");
  await deleteAvatar(cfg, "someone-else", url);
  await deleteAvatar(cfg, uid, null);
  await deleteAvatar(null, uid, url);
  check("no delete for a data URL, another user's picture, nothing, or Cloudinary off", sent.length === n);
  reply = { status: 500, body: { error: { message: "boom" } } };
  let delThrew = false;
  try {
    await deleteAvatar(cfg, uid, url);
  } catch {
    delThrew = true;
  }
  check("a failed delete is logged, not thrown", !delThrew);

  // --- What a save does with the avatar it sends.
  const stored = url;
  check("nothing sent: picture removed", decideAvatar(undefined, stored, true).kind === "clear");
  check("empty string: picture removed", decideAvatar("", stored, true).kind === "clear");
  check("stored URL sent back: kept", decideAvatar(stored, stored, true).kind === "keep");
  check(
    "any other URL: refused",
    (decideAvatar("https://evil.example/x.png", stored, true) as { error?: string }).error === "invalid avatar",
  );
  check("new picture with Cloudinary on: uploaded", decideAvatar(dataUrl, stored, true).kind === "upload");
  check("old database picture with Cloudinary on: moved to Cloudinary", decideAvatar(dataUrl, dataUrl, true).kind === "upload");
  check("new picture with Cloudinary off: stored in the database", decideAvatar(dataUrl, null, false).kind === "store");
  check("same picture with Cloudinary off: kept", decideAvatar(dataUrl, dataUrl, false).kind === "keep");
  check("an SVG data URL is refused", decideAvatar("data:image/svg+xml;base64,PHN2Zz4=", null, true).kind === "error");
  check("a data URL that is not base64 image data is refused", decideAvatar("data:image/png;base64,<script>", null, true).kind === "error");
  const big = "data:image/webp;base64," + "A".repeat(MAX_STORED_AVATAR);
  check("over the database cap without Cloudinary: too large", (decideAvatar(big, null, false) as { error?: string }).error === "avatar too large");
  check("the same size with Cloudinary: accepted", decideAvatar(big, null, true).kind === "upload");
  const huge = "data:image/webp;base64," + "A".repeat(MAX_UPLOAD_AVATAR);
  check("over the upload cap: too large", (decideAvatar(huge, null, true) as { error?: string }).error === "avatar too large");

  for (const [k, v] of Object.entries({
    NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME: saved.c,
    CLOUDINARY_API_KEY: saved.k,
    CLOUDINARY_API_SECRET: saved.s,
  })) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  globalThis.fetch = realFetch;

  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
