import type { ConvActivity } from "@/lib/client/lobby";
import type { PreviewKind } from "@/lib/protocol";

/** Neutral labels for a last message whose content the list does not have. */
const MEDIA_LABEL: Record<Exclude<PreviewKind, "text">, string> = {
  image: "📷 Photo",
  audio: "🎤 Voice message",
  file: "📎 File",
  media: "📎 Attachment",
};

/**
 * The line under a contact's name. The server holds the last message's
 * ciphertext only for conversations that save history; for those the decrypted
 * text is shown. Otherwise the list knows just the kind and the sender.
 */
export function previewLine(
  preview: NonNullable<ConvActivity["preview"]>,
  selfUserId: string,
): string {
  const mine = preview.from !== "" && preview.from === selfUserId;
  if (preview.kind === "text") {
    if (preview.text) return mine ? `You: ${preview.text}` : preview.text;
    return mine ? "You sent a message" : "New message";
  }
  const label = preview.text
    ? `${MEDIA_LABEL[preview.kind]} · ${preview.text}`
    : MEDIA_LABEL[preview.kind];
  return mine ? `You: ${label}` : label;
}
