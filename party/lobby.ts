import {
  Server,
  getServerByName,
  type Connection,
  type ConnectionContext,
  type WSMessage,
} from "partyserver";
import { verifyConnectToken } from "./auth";
import type { Env } from "./env";
import type {
  ConversationSummary,
  LobbyClientMessage,
  LobbyServerMessage,
  PresenceUser,
} from "../src/lib/protocol";
import {
  hasContent,
  normalizeStoredPreview,
  previewAfterChange,
  stripContent,
  toPublicPreview,
  type StoredPreview,
} from "./preview";
import {
  decideSend,
  isUserId,
  liveEntries,
  pushQueued,
  toPresenceUser,
  type QueuedNotice,
  type SentRequest,
  type StoredRequest,
} from "./requests";

/**
 * Presence lobby (bound as "Lobby" → /parties/lobby/main). A single shared room
 * that tracks who is online, routes chat requests, persists contacts, and (on
 * accept) derives a stable, unguessable conversation id. Presence is tailored
 * per recipient: you see a user if they are publicly visible OR your contact.
 *
 * Who is online lives in memory. Everything that has to outlast this object
 * being evicted (contacts, unread counts, previews, unanswered requests and
 * notices for people who were offline) lives in storage; the maps below are a
 * cache of it.
 */

type ConnState = { userId: string; username: string };

type OnlineEntry = { username: string; conns: Set<string>; visible: boolean };

type Contact = {
  conversationId: string;
  peerUserId: string;
  peerUsername: string;
};

export class LobbyServer extends Server<Env> {
  /** userId -> online connections */
  private readonly online = new Map<string, OnlineEntry>();
  /** userId -> requests waiting for their answer (durable, see requests.ts) */
  private readonly pending = new Map<string, StoredRequest[]>();
  /** userId -> requests they sent that nobody answered yet (durable) */
  private readonly sent = new Map<string, SentRequest[]>();
  /** userId -> notices to deliver on their next connect (durable) */
  private readonly outbox = new Map<string, QueuedNotice[]>();
  /** userId -> established conversations (durable, server-authoritative) */
  private readonly contacts = new Map<string, Contact[]>();
  private readonly contactsLoaded = new Set<string>();
  /** userId -> { conversationId -> unread count } (durable) */
  private readonly unread = new Map<string, Record<string, number>>();
  private readonly unreadLoaded = new Set<string>();
  /**
   * conversationId -> last-message preview (durable). Holds time, sender, kind
   * and message id; ciphertext only while the conversation saves history
   * (see party/preview.ts). null = known to have no preview.
   */
  private readonly previews = new Map<string, StoredPreview | null>();
  /** userId -> people they blocked (durable; loaded for everyone online) */
  private readonly blocks = new Map<string, PresenceUser[]>();

  private async loadBlocks(userId: string): Promise<PresenceUser[]> {
    if (!this.blocks.has(userId)) {
      this.blocks.set(userId, (await this.ctx.storage.get<PresenceUser[]>(`blocks:${userId}`)) ?? []);
    }
    return this.blocks.get(userId)!;
  }

  /** Either of the two blocked the other. Both must have been loaded (see loadBlocks). */
  private blockedCached(a: string, b: string): boolean {
    return (
      (this.blocks.get(a) ?? []).some((u) => u.userId === b) ||
      (this.blocks.get(b) ?? []).some((u) => u.userId === a)
    );
  }

  private async isBlockedPair(a: string, b: string): Promise<boolean> {
    await this.loadBlocks(a);
    await this.loadBlocks(b);
    return this.blockedCached(a, b);
  }

  private async loadContacts(userId: string): Promise<Contact[]> {
    if (!this.contactsLoaded.has(userId)) {
      const stored =
        (await this.ctx.storage.get<Contact[]>(`contacts:${userId}`)) ?? [];
      this.contacts.set(userId, stored);
      this.contactsLoaded.add(userId);
    }
    return this.contacts.get(userId) ?? [];
  }

  private async loadUnread(userId: string): Promise<Record<string, number>> {
    if (!this.unreadLoaded.has(userId)) {
      this.unread.set(
        userId,
        (await this.ctx.storage.get<Record<string, number>>(`unread:${userId}`)) ?? {},
      );
      this.unreadLoaded.add(userId);
    }
    return this.unread.get(userId)!;
  }

  /**
   * Read one of the per-user lists kept in storage (requests, notices). Each
   * read drops entries past their expiry and rewrites the stored list when it
   * dropped any, so nothing unanswered is kept for ever.
   */
  private async loadList<T extends { at: number }>(
    cache: Map<string, T[]>,
    prefix: string,
    userId: string,
  ): Promise<T[]> {
    const raw =
      cache.get(userId) ??
      (await this.ctx.storage.get<unknown>(`${prefix}:${userId}`));
    const { list, changed } = liveEntries<T>(raw, Date.now());
    if (changed) await this.saveList(cache, prefix, userId, list);
    else cache.set(userId, list);
    return list;
  }

  private async saveList<T extends { at: number }>(
    cache: Map<string, T[]>,
    prefix: string,
    userId: string,
    list: T[],
  ): Promise<void> {
    cache.set(userId, list);
    if (list.length) await this.ctx.storage.put(`${prefix}:${userId}`, list);
    else await this.ctx.storage.delete(`${prefix}:${userId}`);
  }

  private loadPending(userId: string): Promise<StoredRequest[]> {
    return this.loadList(this.pending, "pending", userId);
  }

  private loadSent(userId: string): Promise<SentRequest[]> {
    return this.loadList(this.sent, "sent", userId);
  }

  private loadOutbox(userId: string): Promise<QueuedNotice[]> {
    return this.loadList(this.outbox, "outbox", userId);
  }

  /** Forget the request `fromUserId` sent to `toUserId`, on both sides. */
  private async removeRequest(
    fromUserId: string,
    toUserId: string,
  ): Promise<void> {
    const incoming = await this.loadPending(toUserId);
    const keptIncoming = incoming.filter((r) => r.userId !== fromUserId);
    if (keptIncoming.length !== incoming.length) {
      await this.saveList(this.pending, "pending", toUserId, keptIncoming);
    }
    const sent = await this.loadSent(fromUserId);
    const keptSent = sent.filter((r) => r.to !== toUserId);
    if (keptSent.length !== sent.length) {
      await this.saveList(this.sent, "sent", fromUserId, keptSent);
    }
  }

  /**
   * Read a conversation's preview. Every read goes through
   * normalizeStoredPreview, so a record written by an older version (which
   * kept the last message's ciphertext for every conversation) is rewritten
   * without its ciphertext the first time it is touched, and a preview whose
   * disappearing message has expired is removed.
   */
  private async loadPreview(cid: string): Promise<StoredPreview | null> {
    const key = `preview:${cid}`;
    const raw = this.previews.has(cid)
      ? this.previews.get(cid)
      : await this.ctx.storage.get<unknown>(key);
    const { preview, changed } = normalizeStoredPreview(raw, Date.now());
    if (changed) {
      if (preview) await this.ctx.storage.put(key, preview);
      else await this.ctx.storage.delete(key);
    }
    this.previews.set(cid, preview);
    return preview;
  }

  private async savePreview(
    cid: string,
    preview: StoredPreview | null,
  ): Promise<void> {
    this.previews.set(cid, preview);
    if (preview) await this.ctx.storage.put(`preview:${cid}`, preview);
    else await this.ctx.storage.delete(`preview:${cid}`);
  }

  /** Push the current preview + each member's unread count to their lobby tabs. */
  private async pushPreview(
    conversationId: string,
    memberIds: string[],
    preview: StoredPreview | null,
  ): Promise<void> {
    for (const uid of memberIds) {
      this.sendToUser(uid, {
        type: "conversation:activity",
        conversationId,
        unread: (await this.loadUnread(uid))[conversationId] ?? 0,
        preview: preview ? toPublicPreview(preview) : null,
        lastAt: preview?.sentAt ?? 0,
      });
    }
  }

  /**
   * RPC (called from the conversation room): record a new message's activity —
   * update the conversation preview, bump the recipient's unread, and push
   * `conversation:activity` to both members' lobby connections. The room
   * decides what the preview contains: with saving off it carries no
   * ciphertext, so nothing of the message is written here.
   */
  async recordActivity(
    senderId: string,
    recipientId: string,
    conversationId: string,
    preview: StoredPreview,
    bumpRecipient: boolean,
  ): Promise<void> {
    await this.savePreview(conversationId, preview);

    if (bumpRecipient) {
      const u = await this.loadUnread(recipientId);
      u[conversationId] = (u[conversationId] ?? 0) + 1;
      await this.ctx.storage.put(`unread:${recipientId}`, u);
    }

    await this.pushPreview(conversationId, [recipientId, senderId], preview);
  }

  /**
   * RPC (called from the conversation room) after messages were deleted,
   * expired, edited or the history was cleared. If the previewed message is
   * among `affected` ("all" for a cleared history), the preview is replaced by
   * `replacement` (the newest message still stored) or removed when there is
   * none. A preview for an unaffected message is left alone.
   */
  async reconcilePreview(
    conversationId: string,
    memberIds: string[],
    affected: string[] | "all",
    replacement: StoredPreview | null,
  ): Promise<void> {
    const current = await this.loadPreview(conversationId);
    const next = previewAfterChange(current, affected, replacement);
    if (next === undefined) return;
    await this.savePreview(conversationId, next);
    await this.pushPreview(conversationId, memberIds, next);
  }

  /**
   * RPC (called from the conversation room when saving is switched off): remove
   * the ciphertext from the stored preview, keeping time, sender and kind.
   */
  async dropPreviewContent(
    conversationId: string,
    memberIds: string[],
  ): Promise<void> {
    const current = await this.loadPreview(conversationId);
    if (!current || !hasContent(current)) return;
    const next = stripContent(current);
    await this.savePreview(conversationId, next);
    await this.pushPreview(conversationId, memberIds, next);
  }

  /**
   * RPC (called from the conversation room): `fromUserId` is asking to start
   * saving this Secure chat (null = no request pending any more). Kept in
   * storage so the conversation list can show it on the next visit too.
   */
  async setSaveRequest(
    conversationId: string,
    memberIds: string[],
    fromUserId: string | null,
  ): Promise<void> {
    const key = `savereq:${conversationId}`;
    if (fromUserId) await this.ctx.storage.put(key, fromUserId);
    else await this.ctx.storage.delete(key);
    for (const uid of memberIds) {
      this.sendToUser(uid, {
        type: "conversation:save-request",
        conversationId,
        state: fromUserId ? (fromUserId === uid ? "outgoing" : "incoming") : null,
      });
    }
  }

  /**
   * RPC (media upload): count `bytes` against the user's daily upload quota.
   * False, and nothing counted, when it would go past `limit` today (UTC).
   */
  async takeUploadQuota(userId: string, bytes: number, limit: number): Promise<boolean> {
    const key = `upload:${userId}`;
    const day = new Date().toISOString().slice(0, 10);
    const used = await this.ctx.storage.get<{ day: string; bytes: number }>(key);
    const today = used && used.day === day ? used.bytes : 0;
    if (today + bytes > limit) return false;
    await this.ctx.storage.put(key, { day, bytes: today + bytes });
    return true;
  }

  /**
   * RPC (called from the Worker entry): have these two users connected? A
   * block either way counts as no, so no room ticket is issued.
   */
  async isContact(userId: string, peerUserId: string): Promise<boolean> {
    const list = await this.loadContacts(userId);
    if (!list.some((c) => c.peerUserId === peerUserId)) return false;
    return !(await this.isBlockedPair(userId, peerUserId));
  }

  /** Accepted connection, whether or not either blocked the other. */
  private async hasContact(userId: string, peerUserId: string): Promise<boolean> {
    return (await this.loadContacts(userId)).some((c) => c.peerUserId === peerUserId);
  }

  /**
   * RPC (called from the Worker entry once the account row is deleted): erase
   * everything this lobby holds for the account. Each conversation it was in
   * is purged (stored messages and media) and removed from the other
   * person's list; they are told why. Returns how many conversations went.
   */
  async deleteUser(userId: string): Promise<number> {
    const contacts = await this.loadContacts(userId);
    for (const c of contacts) {
      try {
        const room = await getServerByName(this.env.Main, c.conversationId);
        await room.purge();
      } catch {
        /* best-effort; R2's lifecycle rule still expires ephemeral media */
      }
      const peerList = (await this.loadContacts(c.peerUserId)).filter(
        (x) => x.conversationId !== c.conversationId,
      );
      this.contacts.set(c.peerUserId, peerList);
      if (peerList.length) await this.ctx.storage.put(`contacts:${c.peerUserId}`, peerList);
      else await this.ctx.storage.delete(`contacts:${c.peerUserId}`);
      const peerUnread = await this.loadUnread(c.peerUserId);
      if (c.conversationId in peerUnread) {
        delete peerUnread[c.conversationId];
        await this.ctx.storage.put(`unread:${c.peerUserId}`, peerUnread);
      }
      await this.savePreview(c.conversationId, null);
      await this.ctx.storage.delete(`savereq:${c.conversationId}`);
      this.sendToUser(c.peerUserId, { type: "presence:offline", userId });
      await this.deliverOrQueue(c.peerUserId, {
        type: "conversation:removed",
        conversationId: c.conversationId,
        reason: "deleted",
      });
    }
    // Unanswered requests in both directions.
    for (const r of await this.loadSent(userId)) await this.removeRequest(userId, r.to);
    for (const r of await this.loadPending(userId)) await this.removeRequest(r.userId, userId);

    await this.ctx.storage.delete([
      `contacts:${userId}`,
      `unread:${userId}`,
      `pending:${userId}`,
      `sent:${userId}`,
      `outbox:${userId}`,
      `visible:${userId}`,
      `blocks:${userId}`,
      `upload:${userId}`,
    ]);
    for (const cache of [this.pending, this.sent, this.outbox, this.contacts, this.unread]) cache.delete(userId);
    this.contactsLoaded.delete(userId);
    this.unreadLoaded.delete(userId);
    this.blocks.delete(userId);

    const entry = this.online.get(userId);
    if (entry) {
      for (const id of entry.conns) this.getConnection(id)?.close(4004, "account deleted");
      this.online.delete(userId);
      for (const [otherId] of this.online) this.sendToUser(otherId, { type: "presence:offline", userId });
    }
    return contacts.length;
  }

  /**
   * RPC (called from the Worker entry once the account row has the new name):
   * the account changed its @username. Every copy of the old name this lobby
   * keeps is rewritten (others' contacts, requests waiting for an answer,
   * queued notices, block lists, the online list) and whoever can see the
   * name is told.
   */
  /**
   * Called by the Worker's /internal/verification-updated: a conversation's
   * verification changed. Both participants' open pages are told to re-read
   * the status API; nothing is queued for offline users, who read it when
   * they next open the chat. Skipped unless the two are still connected.
   */
  async notifyVerification(c: {
    userId: string;
    peerId: string;
    conversationId: string;
    status: "NOT_VERIFIED" | "PARTIALLY_VERIFIED" | "MUTUALLY_VERIFIED";
    updatedAt: string | null;
  }): Promise<boolean> {
    if (!(await this.isContact(c.userId, c.peerId))) return false;
    const msg: LobbyServerMessage = {
      type: "conversation:verification-updated",
      conversationId: c.conversationId,
      status: c.status,
      updatedAt: c.updatedAt,
    };
    this.sendToUser(c.userId, msg);
    this.sendToUser(c.peerId, msg);
    return true;
  }

  async renameUser(userId: string, username: string): Promise<void> {
    const tell = new Set<string>([userId]);
    const swap = (u: PresenceUser): PresenceUser =>
      u.userId === userId ? { userId, username } : u;

    // Notices waiting for someone who was offline that carry the old name.
    const fixOutbox = async (ownerId: string) => {
      const list = await this.loadOutbox(ownerId);
      let changed = false;
      const next = list.map((n) => {
        const m = n.msg;
        if (m.type === "request:incoming" && m.from.userId === userId) {
          changed = true;
          return { ...n, msg: { ...m, from: swap(m.from) } };
        }
        if (m.type === "request:accepted" && m.with.userId === userId) {
          changed = true;
          return { ...n, msg: { ...m, with: swap(m.with) } };
        }
        return n;
      });
      if (changed) await this.saveList(this.outbox, "outbox", ownerId, next);
    };

    for (const c of await this.loadContacts(userId)) {
      const peerList = await this.loadContacts(c.peerUserId);
      let changed = false;
      for (const x of peerList) {
        if (x.peerUserId === userId && x.peerUsername !== username) {
          x.peerUsername = username;
          changed = true;
        }
      }
      if (changed) await this.ctx.storage.put(`contacts:${c.peerUserId}`, peerList);
      await fixOutbox(c.peerUserId);
      tell.add(c.peerUserId);
    }

    for (const r of await this.loadSent(userId)) {
      const incoming = await this.loadPending(r.to);
      if (incoming.some((x) => x.userId === userId)) {
        await this.saveList(
          this.pending,
          "pending",
          r.to,
          incoming.map((x) => (x.userId === userId ? { ...x, username } : x)),
        );
      }
      await fixOutbox(r.to);
      tell.add(r.to);
    }

    const blockLists = await this.ctx.storage.list<PresenceUser[]>({ prefix: "blocks:" });
    for (const [key, list] of blockLists) {
      if (!Array.isArray(list) || !list.some((u) => u.userId === userId)) continue;
      const owner = key.slice("blocks:".length);
      const next = list.map(swap);
      this.blocks.set(owner, next);
      await this.ctx.storage.put(key, next);
      tell.add(owner);
    }

    const entry = this.online.get(userId);
    if (entry) {
      entry.username = username;
      for (const id of entry.conns) this.getConnection(id)?.setState({ userId, username } satisfies ConnState);
      // Shown in "Online now" to everyone while discoverable.
      if (entry.visible) for (const [otherId] of this.online) tell.add(otherId);
    }

    for (const id of tell) this.sendToUser(id, { type: "user:renamed", user: { userId, username } });
  }

  /** RPC (called when a user opens the conversation): zero their unread count. */
  async clearUnread(userId: string, conversationId: string): Promise<void> {
    const u = await this.loadUnread(userId);
    if (!u[conversationId]) return;
    u[conversationId] = 0;
    await this.ctx.storage.put(`unread:${userId}`, u);
    this.sendToUser(userId, {
      type: "conversation:activity",
      conversationId,
      unread: 0,
      lastAt: (await this.loadPreview(conversationId))?.sentAt ?? 0,
    });
  }

  private async addContact(userId: string, contact: Contact): Promise<void> {
    const list = await this.loadContacts(userId);
    if (list.some((c) => c.conversationId === contact.conversationId)) return;
    list.push(contact);
    this.contacts.set(userId, list);
    await this.ctx.storage.put(`contacts:${userId}`, list);
  }

  async onConnect(connection: Connection, ctx: ConnectionContext) {
    // Token was already validated pre-upgrade (onBeforeConnect); re-read claims.
    let userId: string;
    let username: string;
    try {
      const token = new URL(ctx.request.url).searchParams.get("token") ?? "";
      const claims = await verifyConnectToken(token, this.env.JWT_SECRET);
      userId = claims.userId;
      username = claims.username;
    } catch {
      connection.close(1008, "unauthorized");
      return;
    }
    connection.setState({ userId, username } satisfies ConnState);

    const wasOffline = !this.online.has(userId);
    // Visibility is an opt-in, persisted preference (default: private/hidden).
    const visible =
      this.online.get(userId)?.visible ??
      ((await this.ctx.storage.get<boolean>(`visible:${userId}`)) ?? false);
    const entry = this.online.get(userId) ?? {
      username,
      conns: new Set<string>(),
      visible,
    };
    entry.conns.add(connection.id);
    this.online.set(userId, entry);

    const contacts = await this.loadContacts(userId);
    const contactIds = new Set(contacts.map((c) => c.peerUserId));
    const myBlocks = await this.loadBlocks(userId);
    const blockedIds = new Set(myBlocks.map((u) => u.userId));
    this.send(connection, { type: "blocks:snapshot", blocked: myBlocks });

    // Presence snapshot: users who are publicly visible OR already a contact.
    this.send(connection, {
      type: "presence:snapshot",
      users: this.visibleTo(userId, contactIds),
    });
    this.send(connection, { type: "visibility:state", on: entry.visible });
    this.send(connection, {
      type: "requests:snapshot",
      incoming: (await this.loadPending(userId)).map(toPresenceUser),
      outgoing: (await this.loadSent(userId)).map((r) => r.to),
    });
    const unread = await this.loadUnread(userId);
    const summaries: ConversationSummary[] = [];
    for (const c of contacts) {
      const p = await this.loadPreview(c.conversationId);
      const asker = await this.ctx.storage.get<string>(`savereq:${c.conversationId}`);
      summaries.push({
        conversationId: c.conversationId,
        peer: { userId: c.peerUserId, username: c.peerUsername },
        unread: unread[c.conversationId] ?? 0,
        preview: p ? toPublicPreview(p) : undefined,
        lastAt: p?.sentAt ?? 0,
        ...(asker ? { saveRequest: asker === userId ? ("outgoing" as const) : ("incoming" as const) } : {}),
        ...(blockedIds.has(c.peerUserId) ? { blocked: true } : {}),
      });
    }
    this.send(connection, {
      type: "conversations:snapshot",
      conversations: summaries,
    });

    const queued = await this.loadOutbox(userId);
    if (queued.length) {
      for (const notice of queued) this.send(connection, notice.msg);
      await this.saveList(this.outbox, "outbox", userId, []);
    }

    if (wasOffline) {
      this.announcePresenceToWatchers(userId, contactIds, entry.visible, {
        type: "presence:online",
        user: { userId, username },
      });
    }
  }

  async onClose(connection: Connection) {
    await this.handleLeave(connection);
  }

  async onError(connection: Connection) {
    await this.handleLeave(connection);
  }

  async onMessage(connection: Connection, message: WSMessage) {
    const me = connection.state as ConnState | null;
    if (!me?.userId) return;

    const raw =
      typeof message === "string"
        ? message
        : new TextDecoder().decode(message as ArrayBuffer);

    let msg: LobbyClientMessage;
    try {
      msg = JSON.parse(raw) as LobbyClientMessage;
    } catch {
      return;
    }

    switch (msg.type) {
      case "request:send":
        return this.handleSend(me, msg.toUserId);
      case "request:accept":
        return this.handleAccept(me, msg.fromUserId);
      case "request:reject":
        return this.handleReject(me, msg.fromUserId);
      case "visibility:set":
        return this.handleVisibility(me, msg.on);
      case "block:set":
        return this.handleBlock(me, msg.userId, msg.on === true);
    }
  }

  /**
   * Block or unblock. A block hides presence both ways, drops unanswered
   * requests between the two, refuses new requests and room tickets (see
   * isContact) and closes an open chat. The blocked person is not told.
   */
  private async handleBlock(me: ConnState, target: unknown, on: boolean) {
    if (!isUserId(target) || target === me.userId) return;
    const list = await this.loadBlocks(me.userId);
    const has = list.some((u) => u.userId === target);
    if (on === has) {
      this.sendToUser(me.userId, { type: "blocks:snapshot", blocked: list });
      return;
    }
    const contact = (await this.loadContacts(me.userId)).find((c) => c.peerUserId === target);
    let next: PresenceUser[];
    if (on) {
      const known =
        contact?.peerUsername ??
        (await this.loadPending(me.userId)).find((r) => r.userId === target)?.username ??
        this.online.get(target)?.username ??
        "";
      next = [...list, { userId: target, username: known }].slice(-500);
      await this.removeRequest(target, me.userId);
      await this.removeRequest(me.userId, target);
    } else {
      next = list.filter((u) => u.userId !== target);
    }
    this.blocks.set(me.userId, next);
    if (next.length) await this.ctx.storage.put(`blocks:${me.userId}`, next);
    else await this.ctx.storage.delete(`blocks:${me.userId}`);
    this.sendToUser(me.userId, { type: "blocks:snapshot", blocked: next });
    this.sendToUser(me.userId, {
      type: "requests:snapshot",
      incoming: (await this.loadPending(me.userId)).map(toPresenceUser),
      outgoing: (await this.loadSent(me.userId)).map((r) => r.to),
    });

    if (on) {
      // Out of each other's sight, and out of an open chat.
      this.sendToUser(me.userId, { type: "presence:offline", userId: target });
      this.sendToUser(target, { type: "presence:offline", userId: me.userId });
      if (contact) {
        try {
          const room = await getServerByName(this.env.Main, contact.conversationId);
          await room.endSessions();
        } catch {
          /* best-effort */
        }
      }
    } else if (!(await this.isBlockedPair(me.userId, target))) {
      // Visible to each other again, as contacts or by public visibility.
      const mine = this.online.get(me.userId);
      const theirs = this.online.get(target);
      if (mine && theirs) {
        if (contact || theirs.visible) this.sendToUser(me.userId, { type: "presence:online", user: { userId: target, username: theirs.username } });
        if (contact || mine.visible) this.sendToUser(target, { type: "presence:online", user: { userId: me.userId, username: me.username } });
      }
    }
  }

  private async handleVisibility(me: ConnState, requested: unknown) {
    const on = requested === true;
    const entry = this.online.get(me.userId);
    await this.ctx.storage.put(`visible:${me.userId}`, on);
    if (!entry) return;

    const was = entry.visible;
    entry.visible = on;

    if (on !== was) {
      // Only NON-contacts are affected by the public toggle — contacts always
      // see each other online regardless of visibility.
      const contactIds = new Set(
        (await this.loadContacts(me.userId)).map((c) => c.peerUserId),
      );
      const msg: LobbyServerMessage = on
        ? {
            type: "presence:online",
            user: { userId: me.userId, username: me.username },
          }
        : { type: "presence:offline", userId: me.userId };
      for (const [otherId] of this.online) {
        if (otherId !== me.userId && !contactIds.has(otherId) && !this.blockedCached(me.userId, otherId)) {
          this.sendToUser(otherId, msg);
        }
      }
    }
    this.sendToUser(me.userId, { type: "visibility:state", on });
  }

  /* --------------------------- request handlers -------------------------- */

  private async handleSend(me: ConnState, toUserId: unknown) {
    const from: PresenceUser = { userId: me.userId, username: me.username };
    if (!isUserId(toUserId) || toUserId === me.userId) {
      return this.sendToUser(me.userId, {
        type: "error",
        message: "Invalid request target.",
      });
    }

    if (await this.isBlockedPair(me.userId, toUserId)) {
      return this.sendToUser(me.userId, {
        type: "error",
        message: "You can't send a request to this person.",
      });
    }

    const decision = decideSend({
      from,
      toUserId,
      alreadyContact: await this.hasContact(me.userId, toUserId),
      theirIncoming: await this.loadPending(toUserId),
      myIncoming: await this.loadPending(me.userId),
      mySent: await this.loadSent(me.userId),
      now: Date.now(),
    });

    switch (decision.action) {
      case "refuse":
        return this.sendToUser(me.userId, {
          type: "error",
          message: decision.message,
        });
      case "accept":
        // They asked first; asking back means yes.
        return this.handleAccept(me, toUserId);
      case "store":
        await this.saveList(this.pending, "pending", toUserId, decision.incoming);
        await this.saveList(this.sent, "sent", me.userId, decision.sent);
        this.sendToUser(toUserId, { type: "request:incoming", from });
        break;
      case "ack":
        break;
    }
    this.sendToUser(me.userId, { type: "request:sent", toUserId });
  }

  private async handleAccept(me: ConnState, fromUserId: unknown) {
    const stored = isUserId(fromUserId)
      ? (await this.loadPending(me.userId)).find((r) => r.userId === fromUserId)
      : undefined;
    if (!stored || !isUserId(fromUserId) || (await this.isBlockedPair(me.userId, fromUserId))) {
      return this.sendToUser(me.userId, {
        type: "error",
        message: "That request is no longer available.",
      });
    }
    const requester = toPresenceUser(stored);

    const conversationId = await deriveConversationId(
      this.env.JWT_SECRET,
      me.userId,
      fromUserId,
    );
    const meUser: PresenceUser = { userId: me.userId, username: me.username };

    await this.addContact(me.userId, {
      conversationId,
      peerUserId: requester.userId,
      peerUsername: requester.username,
    });
    await this.addContact(fromUserId, {
      conversationId,
      peerUserId: meUser.userId,
      peerUsername: meUser.username,
    });
    // Only now is the request answered. Remove it after the contact is saved,
    // so a failure in between leaves a request that can be accepted again
    // rather than neither. If each had asked the other, both requests go.
    await this.removeRequest(fromUserId, me.userId);
    await this.removeRequest(me.userId, fromUserId);

    this.sendToUser(me.userId, {
      type: "request:accepted",
      with: requester,
      conversationId,
    });
    await this.deliverOrQueue(fromUserId, {
      type: "request:accepted",
      with: meUser,
      conversationId,
    });

    // They're now contacts: surface each other's online status immediately.
    this.sendToUser(fromUserId, { type: "presence:online", user: meUser });
    if (this.online.has(fromUserId)) {
      this.sendToUser(me.userId, { type: "presence:online", user: requester });
    }
  }

  private async handleReject(me: ConnState, fromUserId: unknown) {
    if (!isUserId(fromUserId)) return;
    const waiting = await this.loadPending(me.userId);
    if (!waiting.some((r) => r.userId === fromUserId)) return;
    await this.removeRequest(fromUserId, me.userId);
    await this.deliverOrQueue(fromUserId, {
      type: "request:rejected",
      byUserId: me.userId,
    });
  }

  /* ------------------------------ presence ------------------------------- */

  private async handleLeave(connection: Connection) {
    const userId = (connection.state as ConnState | null)?.userId;
    if (!userId) return;
    const entry = this.online.get(userId);
    if (!entry) return;
    entry.conns.delete(connection.id);
    if (entry.conns.size === 0) {
      const wasVisible = entry.visible;
      this.online.delete(userId);
      const contactIds = new Set(
        (await this.loadContacts(userId)).map((c) => c.peerUserId),
      );
      this.announcePresenceToWatchers(userId, contactIds, wasVisible, {
        type: "presence:offline",
        userId,
      });
    }
  }

  /** Online users visible to `userId`: publicly visible OR already a contact. */
  private visibleTo(userId: string, contactIds: Set<string>): PresenceUser[] {
    return [...this.online.entries()]
      .filter(([id, e]) => id !== userId && (e.visible || contactIds.has(id)) && !this.blockedCached(userId, id))
      .map(([id, e]) => ({ userId: id, username: e.username }));
  }

  private announcePresenceToWatchers(
    userId: string,
    contactIds: Set<string>,
    visible: boolean,
    msg: LobbyServerMessage,
  ) {
    for (const [otherId] of this.online) {
      if (otherId === userId || this.blockedCached(userId, otherId)) continue;
      if (visible || contactIds.has(otherId)) this.sendToUser(otherId, msg);
    }
  }

  /* ------------------------------- helpers ------------------------------- */

  private send(connection: Connection, msg: LobbyServerMessage) {
    connection.send(JSON.stringify(msg));
  }

  private sendToUser(userId: string, msg: LobbyServerMessage) {
    const entry = this.online.get(userId);
    if (!entry) return;
    const data = JSON.stringify(msg);
    for (const connId of entry.conns) {
      this.getConnection(connId)?.send(data);
    }
  }

  /** Send now if they are connected; otherwise keep it for their next visit. */
  private async deliverOrQueue(userId: string, msg: LobbyServerMessage) {
    if (this.online.has(userId)) {
      this.sendToUser(userId, msg);
      return;
    }
    const queue = await this.loadOutbox(userId);
    await this.saveList(
      this.outbox,
      "outbox",
      userId,
      pushQueued(queue, msg, Date.now()),
    );
  }
}

/**
 * Stable, unguessable conversation id: HMAC-SHA256(secret, sorted(a,b)),
 * truncated. Must match src/lib/conversation-id.ts (asserted in crypto-check).
 */
async function deriveConversationId(
  secret: string,
  a: string,
  b: string,
): Promise<string> {
  const pair = [a, b].sort().join(":");
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(pair),
  );
  return [...new Uint8Array(sig)]
    .map((x) => x.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, 32);
}
