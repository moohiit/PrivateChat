import type {
  ConversationPreview,
  MediaRef,
  PreviewKind,
} from "../src/lib/protocol";

/**
 * Conversation-list preview: what the lobby keeps about the last message of a
 * conversation. Pure functions only (no Workers APIs) so the rules can be
 * checked outside a Worker (scripts/preview-check.ts).
 *
 * Rules:
 *  - The record always holds time, sender, kind and the message id. The id is a
 *    random client-generated value; it is kept so a later delete or expiry can
 *    be matched to the preview.
 *  - Ciphertext is kept only while the conversation is saving history. With
 *    saving off the record has no message content at all.
 *  - Records written before these rules (no `v`) are rewritten without their
 *    ciphertext the first time they are read.
 */

export type StoredPreview = {
  v: 2;
  id: string;
  from: string;
  kind: PreviewKind;
  sentAt: number;
  expiresAt?: number;
  ciphertext?: string;
  iv?: string;
};

/** The parts of a message the preview is built from. */
export type PreviewSource = {
  id: string;
  from: string;
  sentAt: number;
  expiresAt?: number;
  ciphertext?: string;
  iv?: string;
  media?: MediaRef;
};

function kindOf(media: MediaRef | undefined): PreviewKind {
  if (!media) return "text";
  return media.kind ?? "image";
}

/** Build the preview for a message. Content is included only when asked. */
export function buildPreview(
  msg: PreviewSource,
  includeContent: boolean,
): StoredPreview {
  const preview: StoredPreview = {
    v: 2,
    id: msg.id,
    from: msg.from,
    kind: kindOf(msg.media),
    sentAt: msg.sentAt,
  };
  if (msg.expiresAt) preview.expiresAt = msg.expiresAt;
  if (includeContent && msg.ciphertext && msg.iv) {
    preview.ciphertext = msg.ciphertext;
    preview.iv = msg.iv;
  }
  return preview;
}

/** Drop the ciphertext from a preview, keeping time, sender and kind. */
export function stripContent(p: StoredPreview): StoredPreview {
  const out: StoredPreview = {
    v: 2,
    id: p.id,
    from: p.from,
    kind: p.kind,
    sentAt: p.sentAt,
  };
  if (p.expiresAt) out.expiresAt = p.expiresAt;
  return out;
}

export function hasContent(p: StoredPreview): boolean {
  return typeof p.ciphertext === "string" || typeof p.iv === "string";
}

/**
 * Read a stored record. Returns the preview to use (or null when there is
 * none or it has expired) and whether storage should be updated to match.
 */
export function normalizeStoredPreview(
  raw: unknown,
  now: number,
): { preview: StoredPreview | null; changed: boolean } {
  if (!raw || typeof raw !== "object") return { preview: null, changed: false };
  const r = raw as Record<string, unknown>;

  if (r.v === 2) {
    const p = raw as StoredPreview;
    if (p.expiresAt && p.expiresAt <= now) {
      return { preview: null, changed: true };
    }
    return { preview: p, changed: false };
  }

  // Legacy record { hasMedia, ciphertext?, iv?, sentAt }: written for every
  // conversation whether or not it was saving history. Keep only the time and
  // a coarse kind; the ciphertext is dropped.
  const sentAt = typeof r.sentAt === "number" ? r.sentAt : 0;
  return {
    preview: {
      v: 2,
      id: "",
      from: "",
      kind: r.hasMedia === true ? "media" : "text",
      sentAt,
    },
    changed: true,
  };
}

/**
 * Decide what the preview becomes after messages were removed or changed.
 * `affected` is the list of message ids (or "all" when history was cleared);
 * `replacement` is the newest message still stored, if any. Returns
 * `undefined` when the current preview is for a message that was not affected
 * and must stay.
 *
 * With no current preview the answer is the replacement (or nothing). That
 * covers a preview that was already dropped on read because its message had
 * expired: browsers that still show it need to be told.
 */
export function previewAfterChange(
  current: StoredPreview | null,
  affected: string[] | "all",
  replacement: StoredPreview | null,
): StoredPreview | null | undefined {
  if (!current) return replacement;
  if (affected !== "all" && !affected.includes(current.id)) return undefined;
  return replacement;
}

/**
 * The shape sent to browsers. The message id goes along because the
 * ciphertext is bound to it: the browser needs it to decrypt the preview.
 */
export function toPublicPreview(p: StoredPreview): ConversationPreview {
  const out: ConversationPreview = { kind: p.kind, from: p.from };
  if (p.id) out.id = p.id;
  if (p.ciphertext && p.iv) {
    out.ciphertext = p.ciphertext;
    out.iv = p.iv;
  }
  return out;
}
