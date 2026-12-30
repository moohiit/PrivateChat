import {
  Server,
  getServerByName,
  type Connection,
  type ConnectionContext,
  type WSMessage,
} from "partyserver";
import { verifyConversationTicket } from "./auth";
import type { Env } from "./env";
import {
  DISAPPEAR_MAX_MS,
  DISAPPEAR_MIN_MS,
  type ChatClientMessage,
  type ChatServerMessage,
  type ReceiptState,
  type StoredMessage,
} from "../src/lib/protocol";
import { buildPreview, type StoredPreview } from "./preview";

/**
 * Conversation room (bound as "Main" → /parties/main/<conversationId>). One
 * instance per conversation, named by the conversation id (this.name). Only the
 * two members may join (the signed ticket's `cid` must equal this.name). It
 * relays messages + receipts + typing and reports peer room-presence.
 *
 * Persistence: each member sets a persist preference; new messages are stored
 * only while both agree (effective = AND). With saving off a message is relayed,
 * and its ciphertext is also held in a delivery queue (pend:) until the
 * recipient's device confirms it arrived, then deleted. So a message sent while
 * the other person is away reaches them when they next open the chat. Queued
 * messages are dropped after PENDING_LIMIT_MS or beyond MAX_PENDING. The lobby
 * keeps only time, sender, kind and id for the conversation list.
 *
 * Receipts (rcpt:<id>) are kept for saved messages, so the history a member
 * loads shows whether each of their messages was delivered or seen.
 *
 * What this room can read: message text and media bytes are ciphertext (it has
 * no keys). Sender, timing, message ids, media name/type/size and reactions are
 * visible to it, and it is trusted to relay them honestly: nothing binds a
 * ciphertext to its sender, order, edit or delete beyond AES-GCM itself.
 */

type ConnState = { userId: string; username: string; peerId: string };

// Max base64 ciphertext length (~96 KB). Guards against oversized frames.
const MAX_CIPHERTEXT = 131_072;

const PREFS_KEY = "meta:prefs";
const MEMBERS_KEY = "meta:members";
const DISAPPEAR_KEY = "meta:disappear";
const MSG_PREFIX = "msg:";
const EXP_PREFIX = "exp:"; // exp:<paddedExpiresAt>:<id> -> ExpRecord
const SEEN_PREFIX = "seen:"; // seen:<id> -> UnseenRecord (timer not started yet)
const PEND_PREFIX = "pend:"; // pend:<paddedSentAt>:<id> -> StoredMessage awaiting delivery
const RCPT_PREFIX = "rcpt:"; // rcpt:<id> -> ReceiptState (saved messages only)
const MAX_HISTORY = 500;
/** Most undelivered messages held for one conversation; older ones are dropped. */
const MAX_PENDING = 500;
/** An undelivered message is dropped this long after it was sent. */
const PENDING_LIMIT_MS = DISAPPEAR_MAX_MS;
/**
 * A disappearing message's timer starts when the recipient sees it. One that
 * is never seen is removed this long after it was sent, so unread messages
 * cannot pile up for ever.
 */
const UNSEEN_LIMIT_MS = DISAPPEAR_MAX_MS;

/** A scheduled message expiry (disappearing messages). */
type ExpRecord = { id: string; mediaId?: string; msgKey?: string };

/**
 * A disappearing message whose recipient has not seen it yet. `fallbackKey` is
 * the exp: record that removes it if it is never seen.
 */
type UnseenRecord = ExpRecord & { from: string; ttl: number; fallbackKey: string };

export class ConversationServer extends Server<Env> {
  /** userId -> connection ids (one user may have multiple tabs/devices) */
  private readonly members = new Map<string, Set<string>>();

  /** persist preference per userId (durable, mirrored from storage) */
  private prefs: Record<string, boolean> = {};
  /** the two member userIds (durable) */
  private pair: string[] = [];
  /** disappearing-messages TTL in ms (0 = off), shared by the conversation */
  private disappearTtl = 0;
  private loaded = false;

  private async ensureLoaded() {
    if (this.loaded) return;
    this.prefs =
      (await this.ctx.storage.get<Record<string, boolean>>(PREFS_KEY)) ?? {};
    this.pair = (await this.ctx.storage.get<string[]>(MEMBERS_KEY)) ?? [];
    this.disappearTtl =
      (await this.ctx.storage.get<number>(DISAPPEAR_KEY)) ?? 0;
    this.loaded = true;
  }

  async onConnect(connection: Connection, ctx: ConnectionContext) {
    // Ticket + membership were validated pre-upgrade; re-read claims here.
    let userId: string;
    let username: string;
    let peerId: string;
    try {
      const token = new URL(ctx.request.url).searchParams.get("token") ?? "";
      const claims = await verifyConversationTicket(token, this.env.JWT_SECRET);
      if (claims.conversationId !== this.name) {
        connection.close(1008, "forbidden");
        return;
      }
      userId = claims.userId;
      username = claims.username;
      peerId = claims.peerId;
    } catch {
      connection.close(1008, "unauthorized");
      return;
    }
    connection.setState({ userId, username, peerId } satisfies ConnState);
    await this.ensureLoaded();

    if (this.pair.length < 2 && peerId) {
      this.pair = [userId, peerId].sort();
      await this.ctx.storage.put(MEMBERS_KEY, this.pair);
    }

    const firstConnForUser = (this.members.get(userId)?.size ?? 0) === 0;
    const conns = this.members.get(userId) ?? new Set<string>();
    conns.add(connection.id);
    this.members.set(userId, conns);

    this.send(connection, {
      type: "peer:presence",
      online: this.peerOnline(userId),
    });
    if (firstConnForUser) {
      this.toPeer(userId, { type: "peer:presence", online: true });
    }

    this.send(connection, {
      type: "persist:state",
      mine: this.prefs[userId] === true,
      effective: this.effectivePersist(),
    });
    this.send(connection, { type: "disappear:state", ttl: this.disappearTtl });
    // Saved history, plus messages that were sent to this user while they
    // were away and are still waiting to be delivered.
    const history = await this.loadHistory();
    const waiting = await this.loadPending(userId);
    this.send(connection, {
      type: "history",
      messages: waiting.length
        ? [...history, ...waiting].sort((a, b) => a.sentAt - b.sentAt)
        : history,
    });

    // Opening the conversation clears this user's unread badge in the lobby.
    await this.notifyLobbyClear(userId);
  }

  async onMessage(connection: Connection, message: WSMessage) {
    const me = connection.state as ConnState | null;
    if (!me?.userId) return;
    await this.ensureLoaded();

    const raw =
      typeof message === "string"
        ? message
        : new TextDecoder().decode(message as ArrayBuffer);

    let msg: ChatClientMessage;
    try {
      msg = JSON.parse(raw) as ChatClientMessage;
    } catch {
      return;
    }

    switch (msg.type) {
      case "message:send": {
        // A message must carry text and/or an image; bound the text size.
        const hasText = typeof msg.ciphertext === "string" && msg.ciphertext.length > 0;
        const hasMedia = !!msg.media && typeof msg.media.id === "string";
        if (!hasText && !hasMedia) return;
        if (hasText && (msg.ciphertext!.length > MAX_CIPHERTEXT || typeof msg.iv !== "string")) {
          return;
        }
        // Disappearing: the message carries its timer, but the clock starts
        // only when the recipient has seen it (see the "receipt" case).
        const ttl = this.disappearTtl > 0 ? this.disappearTtl : undefined;
        const stored: StoredMessage = {
          id: msg.id,
          from: me.userId,
          ciphertext: msg.ciphertext,
          iv: msg.iv,
          media: msg.media,
          sentAt: typeof msg.sentAt === "number" ? msg.sentAt : Date.now(),
          ttl,
          replyTo: msg.replyTo,
        };

        // Write before relaying, so a delivery receipt that comes straight
        // back always finds the queued copy to remove.
        let msgKey: string;
        if (this.effectivePersist()) {
          msgKey = this.msgKey(stored);
          await this.ctx.storage.put(msgKey, stored);
        } else {
          msgKey = this.pendKey(stored);
          await this.ctx.storage.put(msgKey, stored);
          await this.trimPending();
        }

        this.broadcastExcept(connection.id, {
          type: "message:relay",
          id: stored.id,
          from: me.userId,
          ciphertext: stored.ciphertext,
          iv: stored.iv,
          media: stored.media,
          sentAt: stored.sentAt,
          ttl,
          replyTo: stored.replyTo,
        });
        if (ttl) {
          await this.awaitSeen({
            id: msg.id,
            mediaId: msg.media?.id,
            msgKey,
            from: me.userId,
            ttl,
          });
        }
        // Update the conversation list (unread + preview) via the lobby. The
        // ciphertext goes along only while this conversation saves history;
        // otherwise the lobby gets time, sender, kind and id, and no content.
        await this.notifyLobbyActivity(
          me,
          buildPreview(
            {
              id: msg.id,
              from: me.userId,
              sentAt: msg.sentAt,
              ciphertext: hasText ? msg.ciphertext : undefined,
              iv: hasText ? msg.iv : undefined,
              media: hasMedia ? msg.media : undefined,
            },
            this.effectivePersist(),
          ),
        );
        return;
      }
      case "message:delete":
        await this.handleDelete(msg.items);
        return;
      case "reaction": {
        if (typeof msg.emoji !== "string" || msg.emoji.length > 16) return;
        this.broadcastExcept(connection.id, {
          type: "reaction",
          id: msg.id,
          from: me.userId,
          emoji: msg.emoji,
          op: msg.op,
        });
        // Persist on the stored message so it survives reloads.
        if (this.effectivePersist()) {
          await this.updateStoredReaction(msg.id, me.userId, msg.emoji, msg.op);
        }
        return;
      }
      case "message:edit": {
        if (typeof msg.ciphertext !== "string" || msg.ciphertext.length > MAX_CIPHERTEXT) {
          return;
        }
        if (typeof msg.iv !== "string") return;
        const editedAt = Date.now();
        this.broadcastExcept(connection.id, {
          type: "message:edited",
          id: msg.id,
          from: me.userId,
          ciphertext: msg.ciphertext,
          iv: msg.iv,
          editedAt,
        });
        if (this.effectivePersist()) {
          const updated = await this.updateStoredText(
            msg.id,
            me.userId,
            msg.ciphertext,
            msg.iv,
            editedAt,
          );
          // If the edited message is the one previewed in the conversation
          // list, the stored preview must carry the new text, not the old.
          if (updated) {
            await this.syncLobbyPreview([msg.id], buildPreview(updated, true));
          }
        }
        return;
      }
      case "receipt":
        if (typeof msg.id !== "string") return;
        if (msg.state !== "delivered" && msg.state !== "read") return;
        this.broadcastExcept(connection.id, {
          type: "receipt",
          id: msg.id,
          state: msg.state,
        });
        // It reached the recipient: the queued copy is no longer needed.
        await this.dropDelivered(msg.id, me.userId);
        if (this.effectivePersist()) {
          await this.saveReceipt(msg.id, msg.state, me.userId);
        }
        // The recipient has seen it: a disappearing message's timer starts.
        if (msg.state === "read") await this.startTimer(msg.id, me.userId);
        return;
      case "typing":
        this.broadcastExcept(connection.id, {
          type: "peer:typing",
          on: msg.on,
        });
        return;
      case "persist:set": {
        const wasSaving = this.effectivePersist();
        this.prefs[me.userId] = msg.on === true;
        await this.ctx.storage.put(PREFS_KEY, this.prefs);
        this.broadcastPersistState();
        // Saving just went off: the lobby must not keep the last message's
        // ciphertext for a conversation that is no longer saving.
        if (wasSaving && !this.effectivePersist()) {
          await this.dropLobbyPreviewContent();
        }
        return;
      }
      case "disappear:set": {
        // Either member may set the conversation's disappearing timer: off
        // (0), a preset, or a custom value, kept within 5 seconds..30 days.
        const ttl =
          typeof msg.ttl === "number" && Number.isFinite(msg.ttl) && msg.ttl > 0
            ? Math.min(
                Math.max(Math.floor(msg.ttl), DISAPPEAR_MIN_MS),
                DISAPPEAR_MAX_MS,
              )
            : 0;
        this.disappearTtl = ttl;
        await this.ctx.storage.put(DISAPPEAR_KEY, ttl);
        this.broadcastAll({ type: "disappear:state", ttl });
        return;
      }
      case "history:clear":
        await this.clearHistory();
        this.broadcastAll({ type: "history:cleared" });
        await this.syncLobbyPreview("all");
        return;
    }
  }

  async onClose(connection: Connection) {
    this.handleLeave(connection);
  }

  async onError(connection: Connection) {
    this.handleLeave(connection);
  }

  /* ------------------------ disappearing messages ------------------------ */

  private expKey(expiresAt: number, id: string): string {
    return `${EXP_PREFIX}${String(expiresAt).padStart(16, "0")}:${id}`;
  }

  private async scheduleExpiry(expiresAt: number, rec: ExpRecord): Promise<void> {
    await this.ctx.storage.put(this.expKey(expiresAt, rec.id), rec);
    const current = await this.ctx.storage.getAlarm();
    if (current === null || expiresAt < current) {
      await this.ctx.storage.setAlarm(expiresAt);
    }
  }

  /**
   * A disappearing message was sent: remember its timer until the recipient
   * sees it. A fallback expiry removes it if that never happens.
   */
  private async awaitSeen(rec: Omit<UnseenRecord, "fallbackKey">): Promise<void> {
    const fallbackAt = Date.now() + UNSEEN_LIMIT_MS;
    const fallbackKey = this.expKey(fallbackAt, rec.id);
    await this.scheduleExpiry(fallbackAt, {
      id: rec.id,
      mediaId: rec.mediaId,
      msgKey: rec.msgKey,
    });
    await this.ctx.storage.put(`${SEEN_PREFIX}${rec.id}`, {
      ...rec,
      fallbackKey,
    } satisfies UnseenRecord);
  }

  /**
   * `readerId` saw message `id`. If it is a disappearing message from the
   * other member whose timer has not started, start it now: schedule the
   * deletion, stamp the stored copy, and tell both screens when it goes.
   */
  private async startTimer(id: string, readerId: string): Promise<void> {
    const key = `${SEEN_PREFIX}${id}`;
    const rec = await this.ctx.storage.get<UnseenRecord>(key);
    if (!rec || rec.from === readerId) return;

    const expiresAt = Date.now() + rec.ttl;
    await this.ctx.storage.delete([key, rec.fallbackKey]);
    await this.scheduleExpiry(expiresAt, {
      id: rec.id,
      mediaId: rec.mediaId,
      msgKey: rec.msgKey,
    });
    if (rec.msgKey) {
      const stored = await this.ctx.storage.get<StoredMessage>(rec.msgKey);
      if (stored) await this.ctx.storage.put(rec.msgKey, { ...stored, expiresAt });
    }
    this.broadcastAll({ type: "message:expiry", id: rec.id, expiresAt });
  }

  /** DO alarm: delete messages whose timer elapsed (history + R2), notify, reschedule. */
  async onAlarm(): Promise<void> {
    await this.ensureLoaded();
    const now = Date.now();
    const entries = await this.ctx.storage.list<ExpRecord>({ prefix: EXP_PREFIX });
    const ids: string[] = [];
    const ops: Promise<unknown>[] = [];
    let nextAt: number | null = null;

    for (const [k, rec] of entries) {
      const expiresAt = Number(k.slice(EXP_PREFIX.length, EXP_PREFIX.length + 16));
      if (expiresAt <= now) {
        ids.push(rec.id);
        ops.push(
          this.ctx.storage.delete([
            k,
            `${SEEN_PREFIX}${rec.id}`,
            `${RCPT_PREFIX}${rec.id}`,
          ]),
        );
        if (rec.msgKey) ops.push(this.ctx.storage.delete(rec.msgKey));
        if (rec.mediaId) {
          ops.push(this.env.MEDIA.delete(this.mediaKey(rec.mediaId)));
        }
      } else {
        nextAt = nextAt === null ? expiresAt : Math.min(nextAt, expiresAt);
      }
    }

    await Promise.all(ops);
    if (ids.length) {
      this.broadcastAll({ type: "messages:deleted", ids });
      // An expired message must not live on as the conversation-list preview.
      await this.syncLobbyPreview(ids);
    }
    if (nextAt !== null) await this.ctx.storage.setAlarm(nextAt);
  }

  /* ----------------------------- persistence ----------------------------- */

  private effectivePersist(): boolean {
    return (
      this.pair.length === 2 && this.pair.every((id) => this.prefs[id] === true)
    );
  }

  private msgKey(m: StoredMessage): string {
    return `${MSG_PREFIX}${String(m.sentAt).padStart(16, "0")}:${m.id}`;
  }

  private pendKey(m: StoredMessage): string {
    return `${PEND_PREFIX}${String(m.sentAt).padStart(16, "0")}:${m.id}`;
  }

  /* ---------------------------- delivery queue --------------------------- */

  /**
   * Messages from the other member still waiting to reach `userId`. Queued
   * messages past PENDING_LIMIT_MS are deleted here instead of delivered.
   */
  private async loadPending(userId: string): Promise<StoredMessage[]> {
    const map = await this.ctx.storage.list<StoredMessage>({
      prefix: PEND_PREFIX,
    });
    const cutoff = Date.now() - PENDING_LIMIT_MS;
    const stale: [string, StoredMessage][] = [];
    const out: StoredMessage[] = [];
    for (const [k, m] of map) {
      if (m.sentAt < cutoff) stale.push([k, m]);
      else if (m.from !== userId) out.push(m);
    }
    if (stale.length) {
      try {
        await this.dropStored(stale);
      } catch {
        /* best-effort; tried again on the next open */
      }
    }
    return out;
  }

  /** Keep the queue to MAX_PENDING messages by dropping the oldest. */
  private async trimPending(): Promise<void> {
    const map = await this.ctx.storage.list<StoredMessage>({
      prefix: PEND_PREFIX,
    });
    const overflow = map.size - MAX_PENDING;
    if (overflow <= 0) return;
    // Keys sort by send time, so the first ones are the oldest.
    await this.dropStored([...map.entries()].slice(0, overflow));
  }

  /**
   * `receiverId` confirmed message `id` arrived. Delete its queued copy, unless
   * the receipt came from the message's own author. Media stays: the
   * recipient still has to download it, and the e/ lifecycle rule removes it.
   */
  private async dropDelivered(id: string, receiverId: string): Promise<void> {
    const map = await this.ctx.storage.list<StoredMessage>({
      prefix: PEND_PREFIX,
    });
    for (const [k, m] of map) {
      if (m.id !== id) continue;
      if (m.from !== receiverId) await this.ctx.storage.delete(k);
      return;
    }
  }

  /**
   * Remember the furthest receipt for a saved message (delivered < read). Only
   * the recipient's receipts count, not the author's own other tabs.
   */
  private async saveReceipt(
    id: string,
    state: ReceiptState,
    receiverId: string,
  ): Promise<void> {
    const key = `${RCPT_PREFIX}${id}`;
    const current = await this.ctx.storage.get<ReceiptState>(key);
    if (current === "read" || current === state) return;
    const found = await this.findStored(id);
    if (!found || found[1].from === receiverId) return;
    await this.ctx.storage.put(key, state);
  }

  /**
   * The saved history a member gets when they open the chat: the newest
   * MAX_HISTORY messages. Anything older can never be shown again, so it is
   * deleted here, with its media, instead of staying on the server unread.
   */
  private async loadHistory(): Promise<StoredMessage[]> {
    const map = await this.ctx.storage.list<StoredMessage>({
      prefix: MSG_PREFIX,
    });
    const all = [...map.entries()].sort((a, b) => a[1].sentAt - b[1].sentAt);
    const overflow = all.length - MAX_HISTORY;
    if (overflow > 0) {
      try {
        await this.dropStored(all.slice(0, overflow));
      } catch {
        /* best-effort; the next open tries again */
      }
    }
    const kept = all.slice(-MAX_HISTORY).map(([, m]) => m);
    const receipts = await this.ctx.storage.list<ReceiptState>({
      prefix: RCPT_PREFIX,
    });
    if (receipts.size === 0) return kept;
    return kept.map((m) => {
      const receipt = receipts.get(`${RCPT_PREFIX}${m.id}`);
      return receipt ? { ...m, receipt } : m;
    });
  }

  /** Delete stored messages and the media objects they point at. */
  private async dropStored(entries: [string, StoredMessage][]): Promise<void> {
    const ops: Promise<unknown>[] = [];
    // storage.delete takes at most 128 keys in one call.
    const keys = entries.flatMap(([k, m]) => [k, `${RCPT_PREFIX}${m.id}`]);
    for (let i = 0; i < keys.length; i += 128) {
      ops.push(this.ctx.storage.delete(keys.slice(i, i + 128)));
    }
    for (const [, m] of entries) {
      if (m.media?.id) ops.push(this.env.MEDIA.delete(this.mediaKey(m.media.id)));
    }
    await Promise.all(ops);
  }

  /**
   * Update a stored message's text (edit). Only the original author may edit.
   * Returns the updated record, or null when nothing was changed.
   */
  private async updateStoredText(
    id: string,
    userId: string,
    ciphertext: string,
    iv: string,
    editedAt: number,
  ): Promise<StoredMessage | null> {
    const found = await this.findStored(id);
    if (found) {
      const [k, m] = found;
      if (m.from !== userId) return null; // not the author
      const updated: StoredMessage = { ...m, ciphertext, iv, editedAt };
      await this.ctx.storage.put(k, updated);
      // A queued copy is not history: the list preview must not change.
      return k.startsWith(MSG_PREFIX) ? updated : null;
    }
    return null;
  }

  /** A saved or queued message by id, with its storage key. */
  private async findStored(
    id: string,
  ): Promise<[string, StoredMessage] | null> {
    for (const prefix of [MSG_PREFIX, PEND_PREFIX]) {
      const map = await this.ctx.storage.list<StoredMessage>({ prefix });
      for (const entry of map) if (entry[1].id === id) return entry;
    }
    return null;
  }

  /** Update a stored message's reaction (so it survives reloads). */
  private async updateStoredReaction(
    id: string,
    userId: string,
    emoji: string,
    op: "add" | "remove",
  ): Promise<void> {
    const found = await this.findStored(id);
    if (!found) return;
    const [k, m] = found;
    const reactions = { ...(m.reactions ?? {}) };
    if (op === "remove") delete reactions[userId];
    else reactions[userId] = emoji;
    await this.ctx.storage.put(k, { ...m, reactions });
  }

  /** R2 key for a media id: `<scope>/<cid>/<id>` (scope from the id's first char). */
  private mediaKey(mediaId: string): string {
    const scope = mediaId[0] === "p" ? "p" : "e";
    return `${scope}/${this.name}/${mediaId}`;
  }

  private async clearHistory(): Promise<void> {
    // Delete stored messages AND their R2 media blobs.
    const map = await this.ctx.storage.list<StoredMessage>({ prefix: MSG_PREFIX });
    const ops: Promise<unknown>[] = [];
    for (const [k, m] of map) {
      ops.push(this.ctx.storage.delete(k));
      if (m.media?.id) ops.push(this.env.MEDIA.delete(this.mediaKey(m.media.id)));
    }
    // Queued copies, receipts and timers for messages that no longer exist.
    const queued = await this.ctx.storage.list<StoredMessage>({ prefix: PEND_PREFIX });
    for (const [k, m] of queued) {
      ops.push(this.ctx.storage.delete(k));
      if (m.media?.id) ops.push(this.env.MEDIA.delete(this.mediaKey(m.media.id)));
    }
    for (const prefix of [SEEN_PREFIX, RCPT_PREFIX]) {
      const keys = await this.ctx.storage.list({ prefix });
      for (const k of keys.keys()) ops.push(this.ctx.storage.delete(k));
    }
    await Promise.all(ops);
  }

  /**
   * Delete specific messages for everyone: remove R2 blobs (from the provided
   * media ids and from any stored copies) + stored history rows, then broadcast.
   */
  private async handleDelete(items: { id: string; mediaId?: string }[]) {
    if (!Array.isArray(items) || items.length === 0) return;
    const ids = new Set(items.map((i) => i.id));
    const mediaKeys = new Set<string>();
    for (const it of items) {
      if (it.mediaId) mediaKeys.add(this.mediaKey(it.mediaId));
    }

    const ops: Promise<unknown>[] = [];
    for (const prefix of [MSG_PREFIX, PEND_PREFIX]) {
      const map = await this.ctx.storage.list<StoredMessage>({ prefix });
      for (const [k, m] of map) {
        if (ids.has(m.id)) {
          ops.push(this.ctx.storage.delete(k));
          if (m.media?.id) mediaKeys.add(this.mediaKey(m.media.id));
        }
      }
    }
    for (const key of mediaKeys) ops.push(this.env.MEDIA.delete(key));
    for (const id of ids) {
      ops.push(
        this.ctx.storage.delete([`${SEEN_PREFIX}${id}`, `${RCPT_PREFIX}${id}`]),
      );
    }
    await Promise.all(ops);

    this.broadcastAll({ type: "messages:deleted", ids: [...ids] });
    // A deleted message must not live on as the conversation-list preview.
    await this.syncLobbyPreview([...ids]);
  }

  /* ----------------------- lobby (conversation list) --------------------- */

  /**
   * The newest message still in storage, as a preview. Null when nothing is
   * stored (always the case for a conversation that never saved history).
   */
  private async latestStoredPreview(): Promise<StoredPreview | null> {
    const map = await this.ctx.storage.list<StoredMessage>({
      prefix: MSG_PREFIX,
    });
    let latest: StoredMessage | null = null;
    for (const m of map.values()) {
      if (!latest || m.sentAt >= latest.sentAt) latest = m;
    }
    return latest ? buildPreview(latest, this.effectivePersist()) : null;
  }

  /**
   * After messages were deleted, expired, edited or cleared: if the lobby's
   * preview is one of them, replace it with `replacement` (default: the newest
   * message still stored), or remove it when there is none.
   */
  private async syncLobbyPreview(
    affected: string[] | "all",
    replacement?: StoredPreview,
  ): Promise<void> {
    if (this.pair.length < 2) return;
    try {
      const next = replacement ?? (await this.latestStoredPreview());
      const lobby = await getServerByName(this.env.Lobby, "main");
      await lobby.reconcilePreview(this.name, this.pair, affected, next);
    } catch {
      /* best-effort; the lobby also drops expired previews when it reads them */
    }
  }

  /** Saving was switched off: strip the ciphertext from the lobby's preview. */
  private async dropLobbyPreviewContent(): Promise<void> {
    if (this.pair.length < 2) return;
    try {
      const lobby = await getServerByName(this.env.Lobby, "main");
      await lobby.dropPreviewContent(this.name, this.pair);
    } catch {
      /* best-effort */
    }
  }

  /** Tell the lobby about a new message (updates unread + preview). */
  private async notifyLobbyActivity(
    sender: ConnState,
    preview: StoredPreview,
  ): Promise<void> {
    const recipientId = sender.peerId;
    if (!recipientId) return;
    // Don't bump unread if the recipient is currently viewing this room.
    const bump = (this.members.get(recipientId)?.size ?? 0) === 0;
    try {
      const lobby = await getServerByName(this.env.Lobby, "main");
      await lobby.recordActivity(
        sender.userId,
        recipientId,
        this.name,
        preview,
        bump,
      );
    } catch {
      /* best-effort; conversations:snapshot re-syncs on next connect */
    }
  }

  /** Tell the lobby this user opened the conversation (clear their unread). */
  private async notifyLobbyClear(userId: string): Promise<void> {
    try {
      const lobby = await getServerByName(this.env.Lobby, "main");
      await lobby.clearUnread(userId, this.name);
    } catch {
      /* best-effort */
    }
  }

  private broadcastPersistState() {
    const effective = this.effectivePersist();
    for (const [userId, conns] of this.members) {
      const mine = this.prefs[userId] === true;
      const data = JSON.stringify({
        type: "persist:state",
        mine,
        effective,
      } satisfies ChatServerMessage);
      for (const connId of conns) this.getConnection(connId)?.send(data);
    }
  }

  /* ------------------------------ presence ------------------------------- */

  private handleLeave(connection: Connection) {
    const userId = (connection.state as ConnState | null)?.userId;
    if (!userId) return;
    const conns = this.members.get(userId);
    if (!conns) return;
    conns.delete(connection.id);
    if (conns.size === 0) {
      this.members.delete(userId);
      this.toPeer(userId, { type: "peer:presence", online: false });
    }
  }

  private peerOnline(selfUserId: string): boolean {
    for (const [userId, conns] of this.members) {
      if (userId !== selfUserId && conns.size > 0) return true;
    }
    return false;
  }

  /* ------------------------------- helpers ------------------------------- */

  private send(connection: Connection, msg: ChatServerMessage) {
    connection.send(JSON.stringify(msg));
  }

  private broadcastAll(msg: ChatServerMessage) {
    this.broadcast(JSON.stringify(msg));
  }

  private broadcastExcept(connId: string, msg: ChatServerMessage) {
    this.broadcast(JSON.stringify(msg), [connId]);
  }

  private toPeer(selfUserId: string, msg: ChatServerMessage) {
    const exclude = [...(this.members.get(selfUserId) ?? [])];
    super.broadcast(JSON.stringify(msg), exclude);
  }
}
