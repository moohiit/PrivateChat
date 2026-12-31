"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createConversationSocket } from "./party";
import { closeWhenIdle } from "./idle-close";
import { uploadImage, uploadAudio, uploadFile, downloadMedia } from "./media";
import { getConversationKey } from "@/lib/crypto/keystore";
import {
  encryptMessage,
  decryptMessage,
  openMediaDetails,
  type MessageContext,
} from "@/lib/crypto/conversation";
import type {
  ChatServerMessage,
  DeleteItem,
  MediaRef,
  ModeState,
  ReceiptState,
} from "@/lib/protocol";

export type MessageStatus = "sending" | "sent" | "delivered" | "read" | "failed";

export type ChatImage = {
  media?: MediaRef;
  url: string | null; // object URL once decrypted (or local preview)
  status: "loading" | "ready" | "error";
  /** The details came sealed in the message, and the bytes are bound to it. */
  sealed?: boolean;
};

export type ChatMessage = {
  id: string;
  from: string;
  mine: boolean;
  text: string;
  sentAt: number;
  status: MessageStatus;
  image?: ChatImage;
  /** Disappearing timer (ms). It starts when the recipient sees the message. */
  ttl?: number;
  /** Set once the timer has started: when the message disappears. */
  expiresAt?: number;
  replyTo?: string;
  reactions: Record<string, string>; // userId -> emoji
  editedAt?: number;
};

export type ChatState = {
  messages: ChatMessage[];
  /** The room connection is open. Until then nothing reaches the other person. */
  connected: boolean;
  peerOnline: boolean;
  peerTyping: boolean;
  keyReady: boolean;
  persistMine: boolean;
  persistEffective: boolean;
  /** Normal (history kept) or Secure; plus a pending request to save and a recent decline. */
  mode: ModeState;
  disappearTtl: number;
  /** A problem to show once (for example the daily upload limit). */
  notice: string | null;
  /** A mode:state has arrived (a Worker from before modes never sends one). */
  modeSeen?: boolean;
  /** The server will not open this chat (a block, or the connection is gone). */
  refused: boolean;
};

const RANK: Record<ReceiptState, number> = { delivered: 1, read: 2 };

function randomId(): string {
  return crypto.randomUUID();
}

const UNREADABLE = "⚠️ could not decrypt message";

/** The parts of a relayed or saved message that are decrypted. */
type Incoming = {
  id: string;
  from: string;
  ciphertext?: string;
  iv?: string;
  media?: MediaRef;
};

/**
 * Decrypt what a message carries. Text is checked against the message's id
 * and sender. A media message from a current client carries its details
 * sealed in the ciphertext; they complete its media reference. Older media
 * messages have no ciphertext and their details in the clear.
 */
async function openIncoming(
  key: CryptoKey | null,
  conversationId: string,
  m: Incoming,
): Promise<{ text: string; image?: ChatImage }> {
  const ctx: MessageContext = { conversationId, messageId: m.id, senderId: m.from };
  const payload =
    m.ciphertext && m.iv ? { ciphertext: m.ciphertext, iv: m.iv } : null;
  if (m.media) {
    if (!payload) {
      return { text: "", image: { media: m.media, url: null, status: "loading" } };
    }
    if (key) {
      try {
        const details = await openMediaDetails(key, payload, ctx);
        return {
          text: "",
          image: {
            media: { ...m.media, ...details },
            url: null,
            status: "loading",
            sealed: true,
          },
        };
      } catch {
        /* shown as unreadable below */
      }
    }
    return { text: UNREADABLE, image: { media: m.media, url: null, status: "error" } };
  }
  if (!key || !payload) return { text: "" };
  try {
    return { text: await decryptMessage(key, payload, ctx) };
  } catch {
    return { text: UNREADABLE };
  }
}

function mergeById(existing: ChatMessage[], incoming: ChatMessage[]): ChatMessage[] {
  const byId = new Map(existing.map((m) => [m.id, m]));
  for (const m of incoming) if (!byId.has(m.id)) byId.set(m.id, m);
  return [...byId.values()].sort((a, b) => a.sentAt - b.sentAt);
}

export function useChat(
  conversationId: string,
  peerUserId: string,
  selfUserId: string,
) {
  const [state, setState] = useState<ChatState>({
    messages: [],
    connected: false,
    peerOnline: false,
    peerTyping: false,
    keyReady: getConversationKey(conversationId) !== null,
    persistMine: false,
    persistEffective: false,
    mode: { mode: "normal" },
    disappearTtl: 0,
    notice: null,
    refused: false,
  });
  const socketRef = useRef<ReturnType<typeof createConversationSocket> | null>(
    null,
  );
  /** Ids of text messages sent while the room connection was not open. */
  const queued = useRef<Set<string>>(new Set());
  const typingTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastTypingSent = useRef(false);
  const objectUrls = useRef<Set<string>>(new Set());
  const messagesRef = useRef<ChatMessage[]>([]);
  const persistRef = useRef(false);
  const disappearRef = useRef(0);
  const expiryTimers = useRef<Map<string, ReturnType<typeof setTimeout>>>(
    new Map(),
  );

  const key = getConversationKey(conversationId);

  // Keep a ref of messages for delete lookups (mediaId per message).
  useEffect(() => {
    messagesRef.current = state.messages;
  }, [state.messages]);

  // Track effective persistence so uploads pick the right storage scope.
  useEffect(() => {
    persistRef.current = state.persistEffective;
  }, [state.persistEffective]);

  const trackUrl = useCallback((url: string) => {
    objectUrls.current.add(url);
    return url;
  }, []);

  const revokeFor = useCallback((msgs: ChatMessage[]) => {
    for (const m of msgs) {
      if (m.image?.url) {
        URL.revokeObjectURL(m.image.url);
        objectUrls.current.delete(m.image.url);
      }
    }
  }, []);

  // Remove messages locally (revoke image URLs + clear any expiry timers).
  const removeMessages = useCallback(
    (ids: Iterable<string>) => {
      const idSet = new Set(ids);
      for (const id of idSet) {
        const t = expiryTimers.current.get(id);
        if (t) {
          clearTimeout(t);
          expiryTimers.current.delete(id);
        }
      }
      setState((s) => {
        revokeFor(s.messages.filter((m) => idSet.has(m.id)));
        return { ...s, messages: s.messages.filter((m) => !idSet.has(m.id)) };
      });
    },
    [revokeFor],
  );

  // Disappearing messages: locally remove a message when its timer elapses.
  const scheduleLocalExpiry = useCallback(
    (id: string, expiresAt?: number) => {
      if (!expiresAt || expiryTimers.current.has(id)) return;
      const delay = expiresAt - Date.now();
      if (delay <= 0) {
        removeMessages([id]);
        return;
      }
      expiryTimers.current.set(
        id,
        setTimeout(() => removeMessages([id]), delay),
      );
    },
    [removeMessages],
  );

  // Download + decrypt an image and attach its object URL to the message.
  const hydrateImage = useCallback(
    async (messageId: string, senderId: string, image: ChatImage) => {
      if (image.status !== "loading" || !image.media) return;
      const ctx: MessageContext | undefined = image.sealed
        ? { conversationId, messageId, senderId }
        : undefined;
      try {
        const url = trackUrl(
          await downloadMedia(conversationId, peerUserId, image.media, ctx),
        );
        setState((s) => ({
          ...s,
          messages: s.messages.map((m) =>
            m.id === messageId && m.image
              ? { ...m, image: { ...m.image, url, status: "ready" } }
              : m,
          ),
        }));
      } catch {
        setState((s) => ({
          ...s,
          messages: s.messages.map((m) =>
            m.id === messageId && m.image
              ? { ...m, image: { ...m.image, status: "error" } }
              : m,
          ),
        }));
      }
    },
    [conversationId, peerUserId, trackUrl],
  );

  useEffect(() => {
    const socket = createConversationSocket(conversationId, peerUserId, () =>
      setState((s) => ({ ...s, refused: true })),
    );
    socketRef.current = socket;
    // A Normal chat hidden for a while lets go of its connection (its history
    // is saved, so nothing is missed); a Secure chat keeps it.
    const stopIdleClose = closeWhenIdle(socket, () => persistRef.current);
    const aesKey = getConversationKey(conversationId);

    const send = (obj: unknown) => socket.send(JSON.stringify(obj));

    // "Read" means the person could actually see the message: the chat is
    // open and the tab is in front. Messages that arrive while the tab is
    // hidden are marked read when it comes back. A disappearing message's
    // timer starts on this receipt.
    const unseen = new Set<string>();
    const markSeen = (id: string) => {
      if (document.visibilityState === "visible") {
        send({ type: "receipt", id, state: "read" });
      } else {
        unseen.add(id);
      }
    };
    const flushSeen = () => {
      if (document.visibilityState !== "visible") return;
      for (const id of unseen) send({ type: "receipt", id, state: "read" });
      unseen.clear();
    };

    const onMessage = async (event: MessageEvent) => {
      let msg: ChatServerMessage;
      try {
        msg = JSON.parse(event.data as string) as ChatServerMessage;
      } catch {
        return;
      }

      switch (msg.type) {
        case "message:relay": {
          const { text, image } = await openIncoming(aesKey, conversationId, msg);
          // My own message, sent from another tab or device of mine.
          const mine = msg.from === selfUserId;
          setState((s) => {
            if (s.messages.some((m) => m.id === msg.id)) return s;
            const incoming: ChatMessage = {
              id: msg.id,
              from: msg.from,
              mine,
              text,
              sentAt: msg.sentAt,
              status: mine ? "sent" : "read",
              ttl: msg.ttl,
              expiresAt: msg.expiresAt,
              replyTo: msg.replyTo,
              reactions: {},
              image,
            };
            return {
              ...s,
              messages: [...s.messages, incoming].sort(
                (a, b) => a.sentAt - b.sentAt,
              ),
            };
          });
          if (image) void hydrateImage(msg.id, msg.from, image);
          scheduleLocalExpiry(msg.id, msg.expiresAt);
          if (!mine) {
            send({ type: "receipt", id: msg.id, state: "delivered" });
            markSeen(msg.id);
          }
          return;
        }
        case "message:expiry":
          setState((s) => ({
            ...s,
            messages: s.messages.map((m) =>
              m.id === msg.id ? { ...m, expiresAt: msg.expiresAt } : m,
            ),
          }));
          scheduleLocalExpiry(msg.id, msg.expiresAt);
          return;
        case "receipt": {
          setState((s) => ({
            ...s,
            messages: s.messages.map((m) =>
              m.id === msg.id && m.mine && rankUp(m.status, msg.state)
                ? { ...m, status: msg.state }
                : m,
            ),
          }));
          return;
        }
        case "peer:typing":
          setState((s) => ({ ...s, peerTyping: msg.on }));
          return;
        case "peer:presence":
          setState((s) => ({ ...s, peerOnline: msg.online }));
          return;
        case "persist:state":
          // Sent alongside mode:state; a Worker from before modes sends only this.
          setState((s) => ({
            ...s,
            persistMine: msg.mine,
            persistEffective: msg.effective,
            mode: s.modeSeen ? s.mode : { mode: msg.effective ? "normal" : "secure" },
          }));
          return;
        case "mode:state":
          setState((s) => ({
            ...s,
            modeSeen: true,
            mode: { mode: msg.mode, request: msg.request, declined: msg.declined },
            persistEffective: msg.mode === "normal",
          }));
          return;
        case "disappear:state":
          disappearRef.current = msg.ttl;
          setState((s) => ({ ...s, disappearTtl: msg.ttl }));
          return;
        case "reaction":
          setState((s) => ({
            ...s,
            messages: s.messages.map((m) => {
              if (m.id !== msg.id) return m;
              const reactions = { ...m.reactions };
              if (msg.op === "remove") delete reactions[msg.from];
              else reactions[msg.from] = msg.emoji;
              return { ...m, reactions };
            }),
          }));
          return;
        case "message:edited": {
          // An edit is bound to the same message id and sender as the original.
          let text = "";
          if (aesKey) {
            try {
              text = await decryptMessage(
                aesKey,
                { ciphertext: msg.ciphertext, iv: msg.iv },
                { conversationId, messageId: msg.id, senderId: msg.from },
              );
            } catch {
              text = UNREADABLE;
            }
          }
          setState((s) => ({
            ...s,
            messages: s.messages.map((m) =>
              // only the original author may edit a message
              m.id === msg.id && m.from === msg.from && !m.image
                ? { ...m, text, editedAt: msg.editedAt }
                : m,
            ),
          }));
          return;
        }
        case "messages:deleted":
          removeMessages(msg.ids);
          return;
        case "history": {
          const decrypted: ChatMessage[] = [];
          for (const m of msg.messages) {
            const { text, image } = await openIncoming(aesKey, conversationId, m);
            const mine = m.from === selfUserId;
            decrypted.push({
              id: m.id,
              from: m.from,
              mine,
              text,
              sentAt: m.sentAt,
              // My saved messages show how far the other person got.
              status: mine ? (m.receipt ?? "sent") : "read",
              ttl: m.ttl,
              expiresAt: m.expiresAt,
              replyTo: m.replyTo,
              reactions: m.reactions ?? {},
              editedAt: m.editedAt,
              image,
            });
          }
          setState((s) => ({ ...s, messages: mergeById(s.messages, decrypted) }));
          for (const m of decrypted) {
            if (m.image) void hydrateImage(m.id, m.from, m.image);
          }
          for (const m of msg.messages) {
            scheduleLocalExpiry(m.id, m.expiresAt);
            if (m.from === selfUserId) continue;
            // Messages from the peer that this person has not confirmed yet,
            // including ones that waited on the server while they were away.
            // Confirming delivery lets the server drop its queued copy; seeing
            // one starts a disappearing message's timer.
            if (!m.receipt) send({ type: "receipt", id: m.id, state: "delivered" });
            if (m.receipt !== "read" || (m.ttl && !m.expiresAt)) markSeen(m.id);
          }
          return;
        }
        case "history:cleared":
          setState((s) => {
            revokeFor(s.messages);
            return { ...s, messages: [] };
          });
          return;
      }
    };

    // Messages sent while the connection was down are held by the socket and
    // go out when it opens; only then are they shown as sent.
    const onOpen = () =>
      setState((s) => ({
        ...s,
        connected: true,
        messages: s.messages.map((m) =>
          m.mine && m.status === "sending" && queued.current.has(m.id)
            ? { ...m, status: "sent" }
            : m,
        ),
      }));
    const onClose = () => setState((s) => ({ ...s, connected: false }));

    socket.addEventListener("message", onMessage);
    socket.addEventListener("open", onOpen);
    socket.addEventListener("close", onClose);
    document.addEventListener("visibilitychange", flushSeen);
    const urls = objectUrls.current;
    const timers = expiryTimers.current;
    const waiting = queued.current;
    return () => {
      socket.removeEventListener("message", onMessage);
      socket.removeEventListener("open", onOpen);
      socket.removeEventListener("close", onClose);
      document.removeEventListener("visibilitychange", flushSeen);
      stopIdleClose();
      waiting.clear();
      socket.close();
      socketRef.current = null;
      for (const url of urls) URL.revokeObjectURL(url);
      urls.clear();
      for (const t of timers.values()) clearTimeout(t);
      timers.clear();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversationId, peerUserId]);

  const sendText = useCallback(
    async (text: string, replyTo?: string) => {
      const trimmed = text.trim();
      if (!trimmed) return;
      const id = randomId();
      const sentAt = Date.now();
      // A disappearing message's clock starts when the peer sees it.
      const ttl = disappearRef.current > 0 ? disappearRef.current : undefined;
      const optimistic: ChatMessage = {
        id,
        from: selfUserId,
        mine: true,
        text: trimmed,
        sentAt,
        status: "sending",
        ttl,
        replyTo,
        reactions: {},
      };
      setState((s) => ({ ...s, messages: [...s.messages, optimistic] }));

      try {
        if (!key) throw new Error("no key");
        const { ciphertext, iv } = await encryptMessage(key, trimmed, {
          conversationId,
          messageId: id,
          senderId: selfUserId,
        });
        const socket = socketRef.current;
        socket?.send(
          JSON.stringify({
            type: "message:send",
            id,
            ciphertext,
            iv,
            sentAt,
            replyTo,
          }),
        );
        if (socket?.readyState === WebSocket.OPEN) markStatus(setState, id, "sent");
        else queued.current.add(id); // goes out, and is marked sent, on open
      } catch (err) {
        markStatus(setState, id, "failed");
        if (err instanceof Error && /upload limit/.test(err.message)) {
          setState((s) => ({ ...s, notice: err.message }));
        }
      }
    },
    [key, conversationId, selfUserId],
  );

  const sendImage = useCallback(
    async (file: File, replyTo?: string) => {
      const id = randomId();
      const sentAt = Date.now();
      // A disappearing message's clock starts when the peer sees it.
      const ttl = disappearRef.current > 0 ? disappearRef.current : undefined;
      const localUrl = trackUrl(URL.createObjectURL(file));
      const optimistic: ChatMessage = {
        id,
        from: selfUserId,
        mine: true,
        text: "",
        sentAt,
        status: "sending",
        ttl,
        replyTo,
        reactions: {},
        image: { url: localUrl, status: "ready" },
      };
      setState((s) => ({ ...s, messages: [...s.messages, optimistic] }));

      try {
        const sealed = await uploadImage(
          { conversationId, messageId: id, senderId: selfUserId },
          peerUserId,
          file,
          persistRef.current,
        );
        // The Worker gets the sealed details and a bare media reference;
        // this device keeps the full one.
        socketRef.current?.send(
          JSON.stringify({ type: "message:send", id, ...sealed.wire, sentAt, replyTo }),
        );
        setState((s) => ({
          ...s,
          messages: s.messages.map((m) =>
            m.id === id
              ? {
                  ...m,
                  status: "sent",
                  image: m.image
                    ? { ...m.image, media: sealed.local, sealed: true }
                    : m.image,
                }
              : m,
          ),
        }));
      } catch (err) {
        markStatus(setState, id, "failed");
        if (err instanceof Error && /upload limit/.test(err.message)) {
          setState((s) => ({ ...s, notice: err.message }));
        }
      }
    },
    [conversationId, peerUserId, selfUserId, trackUrl],
  );

  const sendAudio = useCallback(
    async (blob: Blob, mime: string, duration: number, replyTo?: string) => {
      const id = randomId();
      const sentAt = Date.now();
      // A disappearing message's clock starts when the peer sees it.
      const ttl = disappearRef.current > 0 ? disappearRef.current : undefined;
      const localUrl = trackUrl(URL.createObjectURL(blob));
      const optimistic: ChatMessage = {
        id,
        from: selfUserId,
        mine: true,
        text: "",
        sentAt,
        status: "sending",
        ttl,
        replyTo,
        reactions: {},
        // placeholder so it renders as an audio player immediately
        image: {
          url: localUrl,
          status: "ready",
          media: { id: "", iv: "", mime, size: 0, kind: "audio", duration },
        },
      };
      setState((s) => ({ ...s, messages: [...s.messages, optimistic] }));

      try {
        const sealed = await uploadAudio(
          { conversationId, messageId: id, senderId: selfUserId },
          peerUserId,
          blob,
          mime,
          duration,
          persistRef.current,
        );
        // The Worker gets the sealed details and a bare media reference;
        // this device keeps the full one.
        socketRef.current?.send(
          JSON.stringify({ type: "message:send", id, ...sealed.wire, sentAt, replyTo }),
        );
        setState((s) => ({
          ...s,
          messages: s.messages.map((m) =>
            m.id === id
              ? {
                  ...m,
                  status: "sent",
                  image: m.image
                    ? { ...m.image, media: sealed.local, sealed: true }
                    : m.image,
                }
              : m,
          ),
        }));
      } catch (err) {
        markStatus(setState, id, "failed");
        if (err instanceof Error && /upload limit/.test(err.message)) {
          setState((s) => ({ ...s, notice: err.message }));
        }
      }
    },
    [conversationId, peerUserId, selfUserId, trackUrl],
  );

  const sendFile = useCallback(
    async (file: File, replyTo?: string) => {
      const id = randomId();
      const sentAt = Date.now();
      // A disappearing message's clock starts when the peer sees it.
      const ttl = disappearRef.current > 0 ? disappearRef.current : undefined;
      const localUrl = trackUrl(URL.createObjectURL(file));
      const optimistic: ChatMessage = {
        id,
        from: selfUserId,
        mine: true,
        text: "",
        sentAt,
        status: "sending",
        ttl,
        replyTo,
        reactions: {},
        image: {
          url: localUrl,
          status: "ready",
          media: {
            id: "",
            iv: "",
            mime: file.type || "application/octet-stream",
            size: file.size,
            kind: "file",
            name: file.name,
          },
        },
      };
      setState((s) => ({ ...s, messages: [...s.messages, optimistic] }));

      try {
        const sealed = await uploadFile(
          { conversationId, messageId: id, senderId: selfUserId },
          peerUserId,
          file,
          persistRef.current,
        );
        // The Worker gets the sealed details and a bare media reference;
        // this device keeps the full one.
        socketRef.current?.send(
          JSON.stringify({ type: "message:send", id, ...sealed.wire, sentAt, replyTo }),
        );
        setState((s) => ({
          ...s,
          messages: s.messages.map((m) =>
            m.id === id
              ? {
                  ...m,
                  status: "sent",
                  image: m.image
                    ? { ...m.image, media: sealed.local, sealed: true }
                    : m.image,
                }
              : m,
          ),
        }));
      } catch (err) {
        markStatus(setState, id, "failed");
        if (err instanceof Error && /upload limit/.test(err.message)) {
          setState((s) => ({ ...s, notice: err.message }));
        }
      }
    },
    [conversationId, peerUserId, selfUserId, trackUrl],
  );

  const deleteMessages = useCallback(
    (ids: string[]) => {
      if (ids.length === 0) return;
      const items: DeleteItem[] = ids.map((id) => {
        const m = messagesRef.current.find((x) => x.id === id);
        return { id, mediaId: m?.image?.media?.id };
      });
      socketRef.current?.send(JSON.stringify({ type: "message:delete", items }));
      // Optimistic local removal (server also broadcasts messages:deleted).
      removeMessages(ids);
    },
    [removeMessages],
  );

  const setTyping = useCallback((on: boolean) => {
    const socket = socketRef.current;
    if (!socket) return;
    if (on !== lastTypingSent.current) {
      lastTypingSent.current = on;
      socket.send(JSON.stringify({ type: "typing", on }));
    }
    if (on) {
      if (typingTimeout.current) clearTimeout(typingTimeout.current);
      typingTimeout.current = setTimeout(() => {
        lastTypingSent.current = false;
        socket.send(JSON.stringify({ type: "typing", on: false }));
      }, 2500);
    }
  }, []);

  const setPersist = useCallback((on: boolean) => {
    socketRef.current?.send(JSON.stringify({ type: "persist:set", on }));
  }, []);

  // Modes: ask to save (Secure -> Normal), withdraw, answer, or go Secure now.
  const sendMode = useCallback((msg: object) => {
    socketRef.current?.send(JSON.stringify(msg));
  }, []);
  const requestSave = useCallback(() => sendMode({ type: "mode:request" }), [sendMode]);
  const cancelSaveRequest = useCallback(() => sendMode({ type: "mode:cancel" }), [sendMode]);
  const answerSaveRequest = useCallback(
    (accept: boolean) => sendMode({ type: "mode:respond", accept }),
    [sendMode],
  );
  const goSecure = useCallback(
    (clear: boolean) => sendMode({ type: "mode:secure", clear }),
    [sendMode],
  );
  const dismissDecline = useCallback(() => sendMode({ type: "mode:dismiss" }), [sendMode]);
  const clearNotice = useCallback(() => setState((s) => ({ ...s, notice: null })), []);

  const clearHistory = useCallback(() => {
    socketRef.current?.send(JSON.stringify({ type: "history:clear" }));
  }, []);

  const setDisappear = useCallback((ttl: number) => {
    socketRef.current?.send(JSON.stringify({ type: "disappear:set", ttl }));
  }, []);

  // Toggle my reaction on a message (same emoji again removes it).
  const react = useCallback(
    (messageId: string, emoji: string) => {
      const m = messagesRef.current.find((x) => x.id === messageId);
      const op = m?.reactions[selfUserId] === emoji ? "remove" : "add";
      socketRef.current?.send(
        JSON.stringify({ type: "reaction", id: messageId, emoji, op }),
      );
      setState((s) => ({
        ...s,
        messages: s.messages.map((x) => {
          if (x.id !== messageId) return x;
          const reactions = { ...x.reactions };
          if (op === "remove") delete reactions[selfUserId];
          else reactions[selfUserId] = emoji;
          return { ...x, reactions };
        }),
      }));
    },
    [selfUserId],
  );

  // Edit the text of one of my own messages (re-encrypts + broadcasts).
  const editMessage = useCallback(
    async (messageId: string, newText: string) => {
      const trimmed = newText.trim();
      if (!trimmed || !key) return;
      const target = messagesRef.current.find((x) => x.id === messageId);
      if (!target || !target.mine || target.image) return;
      if (trimmed === target.text) return;
      const editedAt = Date.now();
      const { ciphertext, iv } = await encryptMessage(key, trimmed, {
        conversationId,
        messageId,
        senderId: selfUserId,
      });
      socketRef.current?.send(
        JSON.stringify({ type: "message:edit", id: messageId, ciphertext, iv }),
      );
      setState((s) => ({
        ...s,
        messages: s.messages.map((m) =>
          m.id === messageId ? { ...m, text: trimmed, editedAt } : m,
        ),
      }));
    },
    [key, conversationId, selfUserId],
  );

  return {
    ...state,
    selfUserId,
    keyReady: key !== null,
    sendText,
    sendImage,
    sendAudio,
    sendFile,
    deleteMessages,
    react,
    editMessage,
    setTyping,
    setPersist,
    requestSave,
    cancelSaveRequest,
    answerSaveRequest,
    goSecure,
    dismissDecline,
    clearNotice,
    setDisappear,
    clearHistory,
  };
}

function markStatus(
  setState: React.Dispatch<React.SetStateAction<ChatState>>,
  id: string,
  status: MessageStatus,
) {
  setState((s) => ({
    ...s,
    messages: s.messages.map((m) => (m.id === id ? { ...m, status } : m)),
  }));
}

function rankUp(current: MessageStatus, next: ReceiptState): boolean {
  const cur = current === "read" ? 2 : current === "delivered" ? 1 : 0;
  return RANK[next] > cur;
}
