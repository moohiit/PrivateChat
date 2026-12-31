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
  type MediaRef,
  type ModeState,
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
 * Modes (see ChatMode in src/lib/protocol.ts): in Normal every message is
 * stored as ciphertext so the history survives reloads, like WhatsApp; new
 * conversations start there. In Secure a message is relayed and not written
 * anywhere by this Worker: the room stores nothing and the lobby keeps only
 * its time, sender, kind and id for the conversation list. Either member can
 * switch to Secure at once (clearing the saved history or keeping it); going
 * back to Normal needs the other member to accept a request, and the lobby
 * shows that request in their conversation list.
 *
 * Receipts (rcpt:<id>) are kept for stored messages, so the history a member
 * loads shows whether each of their messages was delivered or seen.
 *
 * What this room can read: message text, media bytes and (for messages from
 * current clients) media details are ciphertext (it has no keys). Sender,
 * timing, message ids, the kind of media and reactions are visible to it.
 * Current clients bind each ciphertext to its conversation, message id and
 * sender (AES-GCM additional data), so moving one to another id or sender
 * makes it fail to decrypt. The room is still trusted with order, timing,
 * receipts, reactions and deletes; it could re-send a message unchanged, or
 * move one saved before the binding.
 */

type ConnState = { userId: string; username: string; peerId: string };

// Max base64 ciphertext length (~96 KB). Guards against oversized frames.
const MAX_CIPHERTEXT = 131_072;

const PREFS_KEY = "meta:prefs"; // legacy per-member save switches (before modes)
const MODE_KEY = "meta:mode";
const MEMBERS_KEY = "meta:members";
const DISAPPEAR_KEY = "meta:disappear";
const MSG_PREFIX = "msg:";
const EXP_PREFIX = "exp:"; // exp:<paddedExpiresAt>:<id> -> ExpRecord
const SEEN_PREFIX = "seen:"; // seen:<id> -> UnseenRecord (timer not started yet)
const RCPT_PREFIX = "rcpt:"; // rcpt:<id> -> ReceiptState (stored messages only)
const MAX_HISTORY = 500;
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

  /** legacy persist preference per userId, read once to choose the mode */
  private prefs: Record<string, boolean> = {};
  /** Normal / Secure, a pending request to save, a recent decline (durable) */
  private modeState: ModeState = { mode: "normal" };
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
    const stored = await this.ctx.storage.get<ModeState>(MODE_KEY);
    if (stored) {
      this.modeState = stored;
    } else if (this.pair.length === 2) {
      // A conversation from before modes keeps what its members had chosen:
      // saving on for both = Normal; otherwise Secure, and a member who had
      // switched saving on is shown as asking the other to save.
      const on = this.pair.filter((id) => this.prefs[id] === true);
      this.modeState =
        on.length === 2
          ? { mode: "normal" }
          : on.length === 1
            ? { mode: "secure", request: { from: on[0]!, at: Date.now() } }
            : { mode: "secure" };
      await this.ctx.storage.put(MODE_KEY, this.modeState);
    } else {
      // A brand-new conversation starts in Normal.
      this.modeState = { mode: "normal" };
    }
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
      await this.ctx.storage.put(MODE_KEY, this.modeState);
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

    this.send(connection, { type: "mode:state", ...this.modeState });
    this.send(connection, this.legacyPersistState(userId));
    this.send(connection, { type: "disappear:state", ttl: this.disappearTtl });
    const history = await this.loadHistory();
    this.send(connection, { type: "history", messages: history });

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
        const media = cleanMediaRef(msg.media);
        if (media === null) return; // malformed media reference
        msg.media = media;
        const hasMedia = !!media;
        if (!hasText && !hasMedia) return;
        if (typeof msg.id !== "string" || msg.id.length > 64) return;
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

        // Store before relaying, so a receipt that comes straight back
        // always finds the message to record it against.
        let msgKey: string | undefined;
        if (this.effectivePersist()) {
          msgKey = this.msgKey(stored);
          await this.ctx.storage.put(msgKey, stored);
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
      case "mode:request":
        await this.requestNormal(me.userId);
        return;
      case "mode:cancel":
        if (this.modeState.request?.from === me.userId) {
          await this.setMode({ mode: this.modeState.mode });
        }
        return;
      case "mode:respond":
        await this.respondToRequest(me.userId, msg.accept === true);
        return;
      case "mode:secure":
        await this.goSecure(msg.clear === true);
        return;
      case "mode:dismiss":
        if (this.modeState.declined && this.modeState.request === undefined) {
          await this.setMode({ mode: this.modeState.mode });
        }
        return;
      case "persist:set":
        // Clients from before modes: "on" asks to save (or accepts the other
        // person's request); "off" stops saving and keeps the history.
        if (msg.on === true) {
          await this.requestNormal(me.userId);
        } else if (this.modeState.mode === "normal") {
          await this.goSecure(false);
        } else if (this.modeState.request?.from === me.userId) {
          await this.setMode({ mode: "secure" });
        }
        return;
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
    return this.modeState.mode === "normal";
  }

  /**
   * RPC (an account in this conversation was deleted): remove every stored
   * message, timer and media object, and close the open connections.
   */
  async purge(): Promise<void> {
    for (const conn of this.getConnections()) conn.close(4004, "conversation removed");
    for (const scope of ["p", "e"]) {
      let cursor: string | undefined;
      do {
        const page = await this.env.MEDIA.list({ prefix: `${scope}/${this.name}/`, cursor });
        if (page.objects.length) await this.env.MEDIA.delete(page.objects.map((o) => o.key));
        cursor = page.truncated ? page.cursor : undefined;
      } while (cursor);
    }
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
    this.members.clear();
    this.prefs = {};
    this.pair = [];
    this.modeState = { mode: "normal" };
    this.disappearTtl = 0;
    this.loaded = false;
  }

  /** RPC (one member blocked the other): close the open connections. */
  async endSessions(): Promise<void> {
    for (const conn of this.getConnections()) conn.close(4003, "unavailable");
  }

  /** RPC (media upload): should new media in this conversation be kept? */
  async isSaving(): Promise<boolean> {
    await this.ensureLoaded();
    return this.effectivePersist();
  }

  /* -------------------------------- modes -------------------------------- */

  private async setMode(next: ModeState): Promise<void> {
    const before = this.modeState;
    this.modeState = next;
    await this.ctx.storage.put(MODE_KEY, next);
    this.broadcastAll({ type: "mode:state", ...next });
    this.broadcastLegacyPersistState();
    // Keep the conversation list's "wants to save" signal in step.
    if (before.request?.from !== next.request?.from) {
      await this.notifyLobbySaveRequest(next.request?.from ?? null);
    }
  }

  /** Ask to switch a Secure chat to Normal; if the other person asked already, that's a yes. */
  private async requestNormal(userId: string): Promise<void> {
    const { mode, request } = this.modeState;
    if (mode === "normal") return;
    if (request && request.from !== userId) {
      await this.setMode({ mode: "normal" });
      return;
    }
    await this.setMode({ mode: "secure", request: { from: userId, at: Date.now() } });
  }

  private async respondToRequest(userId: string, accept: boolean): Promise<void> {
    const { mode, request } = this.modeState;
    if (mode !== "secure" || !request || request.from === userId) return;
    if (accept) await this.setMode({ mode: "normal" });
    else await this.setMode({ mode: "secure", declined: { by: userId, at: Date.now() } });
  }

  /** Switch to Secure now: nothing new is stored; the saved history is cleared or kept. */
  private async goSecure(clear: boolean): Promise<void> {
    if (this.modeState.mode !== "normal") return;
    await this.setMode({ mode: "secure" });
    if (clear) {
      await this.clearHistory();
      this.broadcastAll({ type: "history:cleared" });
      await this.syncLobbyPreview("all");
    } else {
      // The lobby must not keep the last message's ciphertext for a
      // conversation that no longer saves.
      await this.dropLobbyPreviewContent();
    }
  }

  /** The pre-modes "persist:state" for one member (old clients only understand this). */
  private legacyPersistState(userId: string): ChatServerMessage {
    const effective = this.effectivePersist();
    return {
      type: "persist:state",
      mine: effective || this.modeState.request?.from === userId,
      effective,
    };
  }

  private msgKey(m: StoredMessage): string {
    return `${MSG_PREFIX}${String(m.sentAt).padStart(16, "0")}:${m.id}`;
  }

  /* ------------------------------- receipts ------------------------------ */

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
      return updated;
    }
    return null;
  }

  /** A stored message by id, with its storage key. */
  private async findStored(
    id: string,
  ): Promise<[string, StoredMessage] | null> {
    const map = await this.ctx.storage.list<StoredMessage>({ prefix: MSG_PREFIX });
    for (const entry of map) if (entry[1].id === id) return entry;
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
    // Receipts and timers for messages that no longer exist.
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
    const map = await this.ctx.storage.list<StoredMessage>({ prefix: MSG_PREFIX });
    for (const [k, m] of map) {
      if (ids.has(m.id)) {
        ops.push(this.ctx.storage.delete(k));
        if (m.media?.id) mediaKeys.add(this.mediaKey(m.media.id));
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

  private broadcastLegacyPersistState() {
    for (const [userId, conns] of this.members) {
      const data = JSON.stringify(this.legacyPersistState(userId));
      for (const connId of conns) this.getConnection(connId)?.send(data);
    }
  }

  /** Tell the lobby who (if anyone) is asking to save, so both lists can show it. */
  private async notifyLobbySaveRequest(fromUserId: string | null): Promise<void> {
    if (this.pair.length < 2) return;
    try {
      const lobby = await getServerByName(this.env.Lobby, "main");
      await lobby.setSaveRequest(this.name, this.pair, fromUserId);
    } catch {
      /* best-effort; the room shows the request when the chat is opened */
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

/**
 * Keep only the media fields the app uses, with sane bounds, so a client
 * cannot store arbitrary or oversized data in a message. Returns undefined for
 * no media and null for a reference that is not acceptable.
 */
export function cleanMediaRef(m: unknown): MediaRef | undefined | null {
  if (m === undefined || m === null) return undefined;
  if (typeof m !== "object") return null;
  const r = m as Record<string, unknown>;
  const str = (v: unknown, max: number) => typeof v === "string" && v.length > 0 && v.length <= max;
  const num = (v: unknown, max: number) => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= max;
  if (typeof r.id !== "string" || !/^[pe][0-9a-f]{32}$/.test(r.id)) return null;
  if (!str(r.iv, 64) || !str(r.mime, 100) || !num(r.size, 64 * 1024 * 1024)) return null;
  const kind = r.kind === undefined ? undefined : r.kind;
  if (kind !== undefined && kind !== "image" && kind !== "audio" && kind !== "file") return null;
  const out: MediaRef = { id: r.id, iv: r.iv as string, mime: r.mime as string, size: r.size as number };
  if (kind) out.kind = kind;
  if (r.width !== undefined) {
    if (!num(r.width, 20000)) return null;
    out.width = r.width as number;
  }
  if (r.height !== undefined) {
    if (!num(r.height, 20000)) return null;
    out.height = r.height as number;
  }
  if (r.duration !== undefined) {
    if (!num(r.duration, 24 * 3600)) return null;
    out.duration = r.duration as number;
  }
  if (r.name !== undefined) {
    if (!str(r.name, 255)) return null;
    out.name = r.name as string;
  }
  return out;
}
