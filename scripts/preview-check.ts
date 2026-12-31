/**
 * Conversation-list preview rules, standalone (no server needed). Checks the
 * pure logic the lobby and the conversation room share (party/preview.ts):
 * with saving off a preview holds no message content, legacy records lose
 * their ciphertext when read, and a deleted, expired or cleared message does
 * not live on as the preview. The same rules are exercised end to end against
 * a running Worker in scripts/unread-check.ts.
 * Run: npx tsx scripts/preview-check.ts
 */
import {
  buildPreview,
  hasContent,
  normalizeStoredPreview,
  previewAfterChange,
  stripContent,
  toPublicPreview,
  type StoredPreview,
} from "../party/preview";

function main() {
  let pass = 0;
  let fail = 0;
  const check = (name: string, ok: boolean) => {
    console.log(`${ok ? "✓" : "✗"} ${name}`);
    if (ok) pass++;
    else fail++;
  };

  const text = {
    id: "m1",
    from: "u-alice",
    sentAt: 1000,
    ciphertext: "ENC",
    iv: "IV",
  };

  // 1) saving off: time, sender, kind, id and nothing of the message.
  const off = buildPreview(text, false);
  check(
    "saving off: preview has time, sender, kind and id",
    off.sentAt === 1000 && off.from === "u-alice" && off.kind === "text" && off.id === "m1",
  );
  check(
    "saving off: preview holds no ciphertext or iv",
    !("ciphertext" in off) && !("iv" in off) && !JSON.stringify(off).includes("ENC"),
  );
  check(
    "saving off: nothing of the message reaches the browser copy either",
    !JSON.stringify(toPublicPreview(off)).includes("ENC") &&
      toPublicPreview(off).kind === "text" &&
      toPublicPreview(off).from === "u-alice",
  );

  // 2) saving on: the ciphertext is kept so the client can show the text.
  const on = buildPreview(text, true);
  check("saving on: preview carries the ciphertext", on.ciphertext === "ENC" && on.iv === "IV");
  check(
    "saving on: browser copy carries the ciphertext",
    toPublicPreview(on).ciphertext === "ENC" && toPublicPreview(on).iv === "IV",
  );
  // The ciphertext is bound to its message id, so the browser needs the id.
  check("browser copy carries the message id", toPublicPreview(on).id === on.id && !!on.id);

  // 3) kinds: the list can say "Photo", "Voice message", "File" without content.
  const media = (kind?: "image" | "audio" | "file") => ({
    id: "x",
    from: "u-bob",
    sentAt: 1,
    media: { id: "e1", iv: "IV", mime: "application/octet-stream", size: 3, kind, name: "secret-plan.pdf" },
  });
  check(
    "kinds: image / audio / file / legacy media without a kind",
    buildPreview(media("image"), false).kind === "image" &&
      buildPreview(media("audio"), false).kind === "audio" &&
      buildPreview(media("file"), false).kind === "file" &&
      buildPreview(media(undefined), false).kind === "image",
  );
  check(
    "the file name never enters the preview",
    !JSON.stringify(buildPreview(media("file"), true)).includes("secret-plan"),
  );

  // 4) saving switched off later: content is stripped, the rest stays.
  const stripped = stripContent(on);
  check(
    "switching saving off strips the ciphertext, keeps time/sender/kind",
    !hasContent(stripped) &&
      stripped.sentAt === on.sentAt &&
      stripped.from === on.from &&
      stripped.kind === on.kind &&
      stripped.id === on.id,
  );

  // 5) legacy records (written for every conversation, saving or not).
  const legacy = { hasMedia: false, ciphertext: "OLD-ENC", iv: "OLD-IV", sentAt: 77 };
  const fromLegacy = normalizeStoredPreview(legacy, 5000);
  check(
    "legacy record: ciphertext dropped on first read, storage marked for rewrite",
    fromLegacy.changed === true &&
      fromLegacy.preview !== null &&
      !JSON.stringify(fromLegacy.preview).includes("OLD-") &&
      fromLegacy.preview.sentAt === 77 &&
      fromLegacy.preview.kind === "text",
  );
  check(
    "legacy media record becomes a neutral attachment",
    normalizeStoredPreview({ hasMedia: true, sentAt: 5 }, 5000).preview?.kind === "media",
  );
  check(
    "current record is left as it is",
    normalizeStoredPreview(on, 5000).changed === false &&
      normalizeStoredPreview(on, 5000).preview === on,
  );
  check(
    "nothing stored -> no preview, nothing to rewrite",
    normalizeStoredPreview(undefined, 5000).preview === null &&
      normalizeStoredPreview(undefined, 5000).changed === false,
  );

  // 6) disappearing messages: an expired preview is removed when read.
  const expiring = buildPreview({ ...text, expiresAt: 4000 }, true);
  check(
    "preview of an expired message is dropped",
    normalizeStoredPreview(expiring, 5000).preview === null &&
      normalizeStoredPreview(expiring, 5000).changed === true,
  );
  check(
    "preview of a message that has not expired yet is kept",
    normalizeStoredPreview(expiring, 3000).preview === expiring,
  );

  // 7) delete / expiry / clear / edit of the previewed message.
  const older: StoredPreview = buildPreview({ ...text, id: "m0", sentAt: 500 }, true);
  check(
    "deleting the previewed message with nothing stored removes the preview",
    previewAfterChange(off, ["m1"], null) === null,
  );
  check(
    "deleting the previewed message falls back to the newest stored one",
    previewAfterChange(on, ["m1"], older) === older,
  );
  check(
    "deleting some other message leaves the preview alone",
    previewAfterChange(on, ["m0"], null) === undefined,
  );
  check(
    "clearing history removes the preview",
    previewAfterChange(on, "all", null) === null,
  );
  const edited = buildPreview({ ...text, ciphertext: "ENC-EDITED", iv: "IV2" }, true);
  check(
    "editing the previewed message replaces its ciphertext",
    (previewAfterChange(on, ["m1"], edited) as StoredPreview).ciphertext === "ENC-EDITED",
  );
  check(
    "no preview left (already dropped as expired): browsers still get the newest stored message, or nothing",
    previewAfterChange(null, ["m1"], older) === older &&
      previewAfterChange(null, ["m1"], null) === null,
  );

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

main();
