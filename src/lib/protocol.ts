/**
 * Wire protocol shared between the browser and the realtime Worker.
 * Imported by both `src/**` (client) and `party/**` (server, via relative path).
 * All payloads are JSON. Message text, media bytes and (since message format
 * 2) media details travel as ciphertext; everything else in these types (ids,
 * times, the kind of media, reactions) is readable by the Worker.
 */

export type PresenceUser = {
  userId: string;
  username: string;
};

/**
 * JWT audience for the server-to-server "are these two users connected?"
 * question the Next.js API asks the Worker before minting a room ticket.
 */
export const CONTACT_CHECK_AUDIENCE = "privatechat:contact-check";

/** JWT audience for the server-to-server "this account was deleted" call. */
export const DELETE_USER_AUDIENCE = "privatechat:delete-user";

/** JWT audience for the server-to-server "this account changed its @username" call. */
export const RENAME_USER_AUDIENCE = "privatechat:rename-user";
/**
 * Server-to-server: a conversation's verification state changed; the lobby
 * tells both participants' open pages (see src/lib/verification-api.ts).
 */
export const VERIFICATION_UPDATE_AUDIENCE = "privatechat:verification-updated";

/** An established conversation between the local user and a peer. */
export type Conversation = {
  conversationId: string;
  peer: PresenceUser;
};

/** What the last message was, without its content. */
export type PreviewKind = "text" | "image" | "audio" | "file" | "media";

/**
 * Last-message preview for the conversation list. `kind` and `from` let the
 * client show a neutral line ("New message", "Photo"). `ciphertext`/`iv` are
 * present only while the conversation is saving history; the client decrypts
 * them with the conversation key. With saving off the lobby holds no message
 * content, so these fields are absent.
 */
export type ConversationPreview = {
  kind: PreviewKind;
  from: string; // sender user id ("" for records that predate this field)
  /**
   * The message id, which the ciphertext is bound to. Absent for records that
   * predate ids and from Workers before this field.
   */
  id?: string;
  ciphertext?: string;
  iv?: string;
};

/**
 * A pending request to start saving a Secure chat's history (switch it to
 * Normal), as seen by one member: "incoming" = the other person asked,
 * "outgoing" = I asked and they have not answered.
 */
export type SaveRequestState = "incoming" | "outgoing";

/** A conversation plus its unread count + last-activity preview. */
export type ConversationSummary = Conversation & {
  unread: number;
  preview?: ConversationPreview;
  lastAt: number;
  /** Absent when no request is pending (or the Worker predates the field). */
  saveRequest?: SaveRequestState;
  /** I blocked this person: the chat cannot be opened until I unblock them. */
  blocked?: boolean;
};

/* ------------------------------- Lobby ---------------------------------- */

/** Lobby: messages the browser sends to the server. */
export type LobbyClientMessage =
  | { type: "request:send"; toUserId: string }
  | { type: "request:accept"; fromUserId: string }
  | { type: "request:reject"; fromUserId: string }
  | { type: "visibility:set"; on: boolean }
  /** Block or unblock someone: no requests, chat or presence between you. */
  | { type: "block:set"; userId: string; on: boolean };

/** Lobby: messages the server pushes to the browser. */
export type LobbyServerMessage =
  | { type: "presence:snapshot"; users: PresenceUser[] }
  | { type: "presence:online"; user: PresenceUser }
  | { type: "presence:offline"; userId: string }
  | {
      type: "requests:snapshot";
      incoming: PresenceUser[];
      // Ids the user has asked and who have not answered yet. Absent when the
      // Worker predates this field.
      outgoing?: string[];
    }
  | { type: "conversations:snapshot"; conversations: ConversationSummary[] }
  | {
      type: "conversation:activity";
      conversationId: string;
      unread: number;
      // omitted = unchanged; null = the previewed message is gone (deleted,
      // expired or history cleared) and nothing replaces it.
      preview?: ConversationPreview | null;
      lastAt: number;
    }
  | { type: "request:incoming"; from: PresenceUser }
  | { type: "request:sent"; toUserId: string }
  | { type: "request:accepted"; with: PresenceUser; conversationId: string }
  | { type: "request:rejected"; byUserId: string }
  | { type: "visibility:state"; on: boolean }
  /** A save-history request was made, answered or withdrawn (null = none pending). */
  | {
      type: "conversation:save-request";
      conversationId: string;
      state: SaveRequestState | null;
    }
  /** The people I have blocked. */
  | { type: "blocks:snapshot"; blocked: PresenceUser[] }
  /** A conversation is gone: the other person deleted their account. */
  | { type: "conversation:removed"; conversationId: string; reason: "deleted" }
  /** Someone (possibly me) changed their @username. */
  | { type: "user:renamed"; user: PresenceUser }
  /**
   * A conversation's verification changed (a code was generated, revoked or
   * entered). Only a hint to re-read /api/conversations/.../verification/status;
   * it never carries a code.
   */
  | {
      type: "conversation:verification-updated";
      conversationId: string;
      status: "NOT_VERIFIED" | "PARTIALLY_VERIFIED" | "MUTUALLY_VERIFIED";
      updatedAt: string | null;
    }
  | { type: "error"; message: string };

/* --------------------------- Conversation ------------------------------ */

export type ReceiptState = "delivered" | "read";

/**
 * Reference to an encrypted blob (photo, voice note or file) stored in R2. The
 * bytes are AES-GCM-encrypted client-side.
 *
 * Message format 2 (media messages that also carry a ciphertext): the type,
 * size, file name, dimensions and duration are encrypted into the message's
 * ciphertext (see sealMediaDetails in src/lib/crypto/conversation.ts) and the
 * bytes are bound to the message id and sender. On the wire `mime` is then
 * SEALED_MEDIA_MIME, `size` is 0 and the optional fields are absent, so the
 * Worker sees only the object id, the IV and the kind. Older messages carry
 * every field below in the clear; browsers fill them in from the sealed
 * details after decrypting.
 */
export type MediaRef = {
  id: string; // R2 object id (within the conversation)
  iv: string; // AES-GCM iv (base64) for the bytes
  mime: string; // e.g. "image/webp" or "audio/webm"
  size: number; // plaintext byte size (for display)
  kind?: "image" | "audio" | "file"; // defaults to image (back-compat)
  width?: number; // images
  height?: number; // images
  duration?: number; // audio: seconds
  name?: string; // files: original filename
};

/** The `mime` a format-2 media message shows the Worker. */
export const SEALED_MEDIA_MIME = "application/octet-stream";

/**
 * A persisted message stored in DO storage. The text (or a media message's
 * sealed details) is ciphertext; sender, times, the media reference and
 * reactions are stored in the clear.
 */
export type StoredMessage = {
  id: string;
  from: string;
  ciphertext?: string; // optional text/caption
  iv?: string;
  media?: MediaRef; // optional image
  sentAt: number;
  /**
   * Disappearing messages: the timer (ms) the message was sent with. It starts
   * only when the recipient has seen the message; until then there is no
   * `expiresAt`.
   */
  ttl?: number;
  expiresAt?: number; // disappearing messages: epoch ms when it auto-deletes
  replyTo?: string; // id of the message this one quotes
  reactions?: Record<string, string>; // userId -> emoji (one per user)
  editedAt?: number; // set when the text was edited
  /**
   * Sent with history only: how far the recipient got with this message.
   * Absent = not confirmed yet (or the message is waiting to be delivered).
   */
  receipt?: ReceiptState;
};

/** Shortest and longest disappearing timer a conversation can use. */
export const DISAPPEAR_MIN_MS = 5_000;
export const DISAPPEAR_MAX_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

/** An item to delete: message id + its media id (so the blob can be removed). */
export type DeleteItem = { id: string; mediaId?: string };

/**
 * How a conversation treats its messages.
 * - "normal": like WhatsApp: every message is stored (as ciphertext) so the
 *   history survives reloads and new devices. New chats start here.
 * - "secure": messages are relayed and not stored. Switching back to Normal
 *   needs the other person to accept a request.
 */
export type ChatMode = "normal" | "secure";

/** The room's mode, a pending request to switch to Normal, and a recent decline. */
export type ModeState = {
  mode: ChatMode;
  request?: { from: string; at: number };
  declined?: { by: string; at: number };
};

/** Conversation room: messages the browser sends. Message text is ciphertext. */
export type ChatClientMessage =
  | {
      type: "message:send";
      id: string;
      ciphertext?: string;
      iv?: string;
      media?: MediaRef;
      sentAt: number;
      replyTo?: string;
    }
  | { type: "receipt"; id: string; state: ReceiptState }
  | { type: "typing"; on: boolean }
  /** Legacy (before modes): on = ask to save / accept; off = stop saving, keep history. */
  | { type: "persist:set"; on: boolean }
  /** Secure only: ask the other person to switch to Normal (accepts theirs if pending). */
  | { type: "mode:request" }
  /** Withdraw my pending request. */
  | { type: "mode:cancel" }
  /** Answer the other person's request. */
  | { type: "mode:respond"; accept: boolean }
  /** Normal only: switch to Secure now, clearing the saved history or keeping it. */
  | { type: "mode:secure"; clear: boolean }
  /** Hide the "they declined" notice. */
  | { type: "mode:dismiss" }
  | { type: "message:delete"; items: DeleteItem[] }
  | { type: "disappear:set"; ttl: number } // ttl ms; 0 = off, else DISAPPEAR_MIN_MS..DISAPPEAR_MAX_MS
  | { type: "reaction"; id: string; emoji: string; op: "add" | "remove" }
  | { type: "message:edit"; id: string; ciphertext: string; iv: string }
  | { type: "history:clear" };

/** Conversation room: messages the server pushes. */
export type ChatServerMessage =
  | {
      type: "message:relay";
      id: string;
      from: string;
      ciphertext?: string;
      iv?: string;
      media?: MediaRef;
      sentAt: number;
      /** Disappearing timer (ms); it starts once the recipient has seen it. */
      ttl?: number;
      expiresAt?: number;
      replyTo?: string;
    }
  | { type: "receipt"; id: string; state: ReceiptState }
  /** The recipient saw a disappearing message: it now goes at `expiresAt`. */
  | { type: "message:expiry"; id: string; expiresAt: number }
  | { type: "peer:typing"; on: boolean }
  | { type: "peer:presence"; online: boolean }
  /** Legacy mirror of mode:state for clients from before modes. */
  | { type: "persist:state"; mine: boolean; effective: boolean }
  | ({ type: "mode:state" } & ModeState)
  | { type: "disappear:state"; ttl: number }
  | {
      type: "reaction";
      id: string;
      from: string;
      emoji: string;
      op: "add" | "remove";
    }
  | {
      type: "message:edited";
      id: string;
      from: string;
      ciphertext: string;
      iv: string;
      editedAt: number;
    }
  | { type: "history"; messages: StoredMessage[] }
  | { type: "messages:deleted"; ids: string[] }
  | { type: "history:cleared" };
