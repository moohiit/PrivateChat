"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { createLobbySocket } from "./party";
import { closeWhenIdle } from "./idle-close";
import {
  importPeerPublicKey,
  deriveConversationKey,
  computeSafetyNumber,
  decryptMessage,
  openMediaDetails,
  type MessageContext,
} from "@/lib/crypto/conversation";
import { putConversationKey, getConversationKey } from "@/lib/crypto/keystore";
import { getUnlockedKey } from "@/lib/crypto/session-key";
import { setCachedUsername } from "@/lib/client/profile";
import { emitVerificationUpdated } from "@/lib/client/verification";
import {
  loadConversations,
  saveConversation,
  loadIdentity,
  loadPeerKeyPin,
  savePeerKeyPin,
} from "@/lib/crypto/idb";
import {
  acceptedChangePin,
  decidePeerKey,
  firstUsePin,
  publicKeyMatchesPrivateKey,
  type PeerKeyPin,
} from "@/lib/crypto/trust";
import type {
  Conversation,
  ConversationPreview,
  LobbyClientMessage,
  LobbyServerMessage,
  PresenceUser,
  PreviewKind,
  SaveRequestState,
} from "@/lib/protocol";

export type ConnStatus = "connecting" | "connected" | "disconnected";

/**
 * "key-changed": the server returned a different public key for this contact
 * than the one pinned on this device. No conversation key is derived and the
 * chat cannot be opened until the user accepts the new key.
 */
export type CryptoStatus =
  | "deriving"
  | "ready"
  | "locked"
  | "error"
  | "key-changed";

export type ConversationCrypto = {
  status: CryptoStatus;
  /**
   * Safety number from this device's own stored public key and the peer key:
   * the pinned key when "ready", the new unaccepted key when "key-changed".
   */
  safetyNumber?: string;
};

/** Last message of a conversation, as far as the list may show it. */
export type ConvPreview = {
  kind: PreviewKind;
  from: string; // sender user id ("" when unknown)
  /** Message id the ciphertext is bound to (absent from older Workers). */
  id?: string;
  /** Decrypted text (a file's name for a file), when the server holds ciphertext. */
  text: string | null;
  cipher?: { ciphertext: string; iv: string };
};

/** Per-conversation unread + last-message preview for the conversation list. */
export type ConvActivity = {
  unread: number;
  lastAt: number;
  preview: ConvPreview | null;
};

type LobbyState = {
  status: ConnStatus;
  online: PresenceUser[];
  incoming: PresenceUser[];
  sentTo: string[];
  conversations: Conversation[];
  /** True once the server's conversation list has arrived. */
  synced: boolean;
  activity: Record<string, ConvActivity>;
  /** Pending requests to save a Secure chat's history, by conversation id. */
  saveRequests: Record<string, SaveRequestState>;
  /** People I have blocked. */
  blocked: PresenceUser[];
  visible: boolean;
  error: string | null;
};

type LobbyContextValue = LobbyState & {
  selfUserId: string;
  convoCrypto: Record<string, ConversationCrypto>;
  sendRequest: (toUserId: string) => void;
  requestByUsername: (
    username: string,
  ) => Promise<{ ok: boolean; error?: string }>;
  accept: (fromUserId: string) => void;
  reject: (fromUserId: string) => void;
  /** Accept the changed public key of a "key-changed" conversation. */
  acceptKeyChange: (conversationId: string) => Promise<void>;
  setVisibility: (on: boolean) => void;
  /** Block or unblock someone (no requests, chat or presence between you). */
  setBlocked: (userId: string, on: boolean) => void;
  clearError: () => void;
};

const LobbyContext = createContext<LobbyContextValue | null>(null);

const INITIAL: LobbyState = {
  status: "connecting",
  online: [],
  incoming: [],
  sentTo: [],
  conversations: [],
  synced: false,
  activity: {},
  saveRequests: {},
  blocked: [],
  visible: false,
  error: null,
};

/**
 * Fold a server update into the list state. `preview` omitted = unchanged;
 * null = the previewed message is gone (deleted, expired, cleared).
 */
function previewToActivity(
  prev: ConvActivity | undefined,
  unread: number,
  lastAt: number,
  preview: ConversationPreview | null | undefined,
): ConvActivity {
  if (preview === undefined) {
    return {
      unread,
      lastAt: lastAt || prev?.lastAt || 0,
      preview: prev?.preview ?? null,
    };
  }
  if (preview === null) return { unread, lastAt, preview: null };

  const cipher =
    preview.ciphertext && preview.iv
      ? { ciphertext: preview.ciphertext, iv: preview.iv }
      : undefined;
  // Keep already-decrypted text only if it is for this exact ciphertext.
  const prevCipher = prev?.preview?.cipher;
  const sameCipher =
    !!cipher &&
    cipher.ciphertext === prevCipher?.ciphertext &&
    cipher.iv === prevCipher?.iv;
  return {
    unread,
    lastAt: lastAt || prev?.lastAt || 0,
    preview: {
      kind: preview.kind,
      from: preview.from,
      id: preview.id,
      cipher,
      text: sameCipher ? (prev?.preview?.text ?? null) : null,
    },
  };
}

function reduce(state: LobbyState, msg: LobbyServerMessage): LobbyState {
  switch (msg.type) {
    case "presence:snapshot":
      return { ...state, online: msg.users };
    case "presence:online":
      return state.online.some((u) => u.userId === msg.user.userId)
        ? state
        : { ...state, online: [...state.online, msg.user] };
    case "presence:offline":
      return {
        ...state,
        online: state.online.filter((u) => u.userId !== msg.userId),
      };
    case "requests:snapshot":
      return {
        ...state,
        incoming: msg.incoming,
        // The server's list of unanswered requests survives a reload; keep
        // ours only when an older Worker does not send one.
        sentTo: msg.outgoing ?? state.sentTo,
      };
    case "conversations:snapshot": {
      const known = new Set(state.conversations.map((c) => c.conversationId));
      const added = msg.conversations
        .filter((c) => !known.has(c.conversationId))
        .map((c) => ({ conversationId: c.conversationId, peer: c.peer }));
      // The server has the current names (someone may have changed theirs).
      const names = new Map(msg.conversations.map((c) => [c.conversationId, c.peer.username]));
      let renamed = false;
      const current = state.conversations.map((c) => {
        const name = names.get(c.conversationId);
        if (!name || name === c.peer.username) return c;
        renamed = true;
        return { ...c, peer: { ...c.peer, username: name } };
      });
      const activity = { ...state.activity };
      for (const c of msg.conversations) {
        // The snapshot is the server's full state: no preview there means
        // none here either (it may have been cleared while we were offline).
        activity[c.conversationId] = previewToActivity(
          activity[c.conversationId],
          c.unread,
          c.lastAt,
          c.preview ?? null,
        );
      }
      const saveRequests: Record<string, SaveRequestState> = {};
      for (const c of msg.conversations) {
        if (c.saveRequest) saveRequests[c.conversationId] = c.saveRequest;
      }
      return {
        ...state,
        conversations: added.length
          ? [...current, ...added]
          : renamed ? current : state.conversations,
        synced: true,
        activity,
        saveRequests,
      };
    }
    case "conversation:save-request": {
      const saveRequests = { ...state.saveRequests };
      if (msg.state) saveRequests[msg.conversationId] = msg.state;
      else delete saveRequests[msg.conversationId];
      return { ...state, saveRequests };
    }
    case "conversation:activity":
      return {
        ...state,
        activity: {
          ...state.activity,
          [msg.conversationId]: previewToActivity(
            state.activity[msg.conversationId],
            msg.unread,
            msg.lastAt,
            msg.preview,
          ),
        },
      };
    case "request:incoming":
      return state.incoming.some((u) => u.userId === msg.from.userId)
        ? state
        : { ...state, incoming: [...state.incoming, msg.from] };
    case "request:sent":
      return state.sentTo.includes(msg.toUserId)
        ? state
        : { ...state, sentTo: [...state.sentTo, msg.toUserId] };
    case "request:accepted": {
      const exists = state.conversations.some(
        (c) => c.conversationId === msg.conversationId,
      );
      return {
        ...state,
        // Clear it from incoming/sent now that it's a conversation.
        incoming: state.incoming.filter((u) => u.userId !== msg.with.userId),
        sentTo: state.sentTo.filter((id) => id !== msg.with.userId),
        conversations: exists
          ? state.conversations
          : [
              ...state.conversations,
              { conversationId: msg.conversationId, peer: msg.with },
            ],
      };
    }
    case "request:rejected":
      return {
        ...state,
        sentTo: state.sentTo.filter((id) => id !== msg.byUserId),
        error: "Your chat request was declined.",
      };
    case "visibility:state":
      return { ...state, visible: msg.on };
    case "blocks:snapshot":
      return { ...state, blocked: msg.blocked };
    case "conversation:removed": {
      const gone = state.conversations.find((c) => c.conversationId === msg.conversationId);
      const activity = { ...state.activity };
      delete activity[msg.conversationId];
      const saveRequests = { ...state.saveRequests };
      delete saveRequests[msg.conversationId];
      return {
        ...state,
        conversations: state.conversations.filter((c) => c.conversationId !== msg.conversationId),
        activity,
        saveRequests,
        error: gone
          ? `@${gone.peer.username} deleted their account, so your chat with them was removed.`
          : state.error,
      };
    }
    case "user:renamed": {
      const { userId, username } = msg.user;
      const swap = (u: PresenceUser): PresenceUser =>
        u.userId === userId ? { userId, username } : u;
      return {
        ...state,
        online: state.online.map(swap),
        incoming: state.incoming.map(swap),
        blocked: state.blocked.map(swap),
        conversations: state.conversations.map((c) =>
          c.peer.userId === userId ? { ...c, peer: { userId, username } } : c,
        ),
      };
    }
    case "error":
      return { ...state, error: msg.message };
    default:
      return state;
  }
}

export function LobbyProvider({
  selfUserId,
  children,
}: {
  selfUserId: string;
  children: React.ReactNode;
}) {
  const [state, setState] = useState<LobbyState>(INITIAL);
  const [convoCrypto, setConvoCrypto] = useState<
    Record<string, ConversationCrypto>
  >({});
  const socketRef = useRef<ReturnType<typeof createLobbySocket> | null>(null);
  const derivedRef = useRef<Set<string>>(new Set());
  const selfPubRef = useRef<string | null>(null);
  /** conversationId -> a served key that differs from the pin, awaiting the user. */
  const pendingKeysRef = useRef<
    Map<string, { served: string; pin: PeerKeyPin }>
  >(new Map());

  const activityRef = useRef<Record<string, ConvActivity>>({});
  useEffect(() => {
    activityRef.current = state.activity;
  }, [state.activity]);

  const setCrypto = useCallback(
    (conversationId: string, value: ConversationCrypto) =>
      setConvoCrypto((prev) => ({ ...prev, [conversationId]: value })),
    [],
  );

  // Decrypt a conversation's last-message preview (once its key is available).
  // Only conversations that save history have ciphertext to decrypt. The
  // ciphertext is bound to the message id and sender, which come with it.
  const decryptPreview = useCallback(
    async (cid: string, given?: ConversationPreview) => {
      const p = given
        ? {
            kind: given.kind,
            from: given.from,
            id: given.id,
            cipher:
              given.ciphertext && given.iv
                ? { ciphertext: given.ciphertext, iv: given.iv }
                : undefined,
          }
        : activityRef.current[cid]?.preview;
      const c = p?.cipher;
      if (!p || !c) return;
      const key = getConversationKey(cid);
      if (!key) return; // retried after the key derives
      const ctx: MessageContext | undefined =
        p.id && p.from ? { conversationId: cid, messageId: p.id, senderId: p.from } : undefined;
      try {
        let text: string | null;
        if (p.kind === "text") {
          // Without an id (an older Worker) only a message from before
          // binding can be read; a newer one stays a neutral line.
          text = await decryptMessage(key, c, ctx);
        } else {
          // A media message's sealed details: the list shows a file's name.
          if (!ctx) return;
          text = (await openMediaDetails(key, c, ctx)).name ?? null;
        }
        setState((s) => {
          const a = s.activity[cid];
          // The preview may have changed while decrypting; only fill in the
          // text if it still belongs to this ciphertext.
          if (!a?.preview || a.preview.cipher?.ciphertext !== c.ciphertext) {
            return s;
          }
          return {
            ...s,
            activity: {
              ...s.activity,
              [cid]: { ...a, preview: { ...a.preview, text } },
            },
          };
        });
      } catch {
        /* leave as null */
      }
    },
    [],
  );

  /**
   * This account's own public key, for the safety number. It is read from the
   * identity saved in IndexedDB on this device, never fetched from the server:
   * a server that swaps keys could otherwise hand each side a pair of keys
   * that makes the two numbers agree. Before it is used, it is checked against
   * the unlocked private key.
   */
  const ensureSelfPub = useCallback(async (): Promise<string | null> => {
    if (selfPubRef.current) return selfPubRef.current;
    const privateKey = getUnlockedKey();
    const identity = await loadIdentity(selfUserId);
    if (!privateKey || !identity) return null;
    if (
      !(await publicKeyMatchesPrivateKey(privateKey, identity.publicKeyBase64))
    ) {
      setState((s) => ({
        ...s,
        error:
          "The public key saved on this device does not belong to your private key, so safety numbers are not shown. Clear this site's data and sign in again to restore your key.",
      }));
      return null;
    }
    selfPubRef.current = identity.publicKeyBase64;
    return identity.publicKeyBase64;
  }, [selfUserId]);

  // ECDH -> HKDF with a peer key that this device has decided to trust.
  const deriveWith = useCallback(
    async (
      conversationId: string,
      myPrivateKey: CryptoKey,
      peerPublicKeyBase64: string,
    ) => {
      const peerPublicKey = await importPeerPublicKey(peerPublicKeyBase64);
      const key = await deriveConversationKey(
        myPrivateKey,
        peerPublicKey,
        conversationId,
      );
      putConversationKey(conversationId, key);
      // Decrypt any preview that arrived before the key was ready.
      void decryptPreview(conversationId);

      const selfPub = await ensureSelfPub();
      const safetyNumber = selfPub
        ? await computeSafetyNumber(selfPub, peerPublicKeyBase64)
        : undefined;
      setCrypto(conversationId, { status: "ready", safetyNumber });
    },
    [decryptPreview, ensureSelfPub, setCrypto],
  );

  /**
   * Fetch the peer's public key and apply trust on first use: the first key
   * seen for a peer is pinned in IndexedDB; the same key later is fine; a
   * different key is NOT used. The conversation is marked "key-changed" and
   * stays without a key until the user accepts (acceptKeyChange).
   */
  const derive = useCallback(
    async (convo: Conversation) => {
      const cid = convo.conversationId;
      setCrypto(cid, { status: "deriving" });
      try {
        const myPrivateKey = getUnlockedKey();
        if (!myPrivateKey) {
          setCrypto(cid, { status: "locked" });
          return;
        }
        const res = await fetch(`/api/users/key?userId=${convo.peer.userId}`);
        if (!res.ok) throw new Error("key fetch failed");
        const { publicKey: served } = (await res.json()) as {
          publicKey: string;
        };
        // Reject junk before it can be pinned.
        await importPeerPublicKey(served);

        const pin = await loadPeerKeyPin(selfUserId, convo.peer.userId);
        const decision = decidePeerKey(pin?.publicKeyBase64, served);

        if (decision === "changed" && pin) {
          pendingKeysRef.current.set(cid, { served, pin });
          const selfPub = await ensureSelfPub();
          setCrypto(cid, {
            status: "key-changed",
            safetyNumber: selfPub
              ? await computeSafetyNumber(selfPub, served)
              : undefined,
          });
          return;
        }
        if (decision === "first-use") {
          await savePeerKeyPin(
            selfUserId,
            firstUsePin(convo.peer.userId, served, Date.now()),
          );
        }
        await deriveWith(cid, myPrivateKey, served);
      } catch {
        setCrypto(cid, { status: "error" });
      }
    },
    [selfUserId, setCrypto, ensureSelfPub, deriveWith],
  );

  /** The user accepts a changed key: re-pin it, then derive with it. */
  const acceptKeyChange = useCallback(
    async (conversationId: string) => {
      const pending = pendingKeysRef.current.get(conversationId);
      if (!pending) return;
      const myPrivateKey = getUnlockedKey();
      if (!myPrivateKey) {
        setCrypto(conversationId, { status: "locked" });
        return;
      }
      setCrypto(conversationId, { status: "deriving" });
      try {
        await savePeerKeyPin(
          selfUserId,
          acceptedChangePin(pending.pin, pending.served, Date.now()),
        );
        pendingKeysRef.current.delete(conversationId);
        await deriveWith(conversationId, myPrivateKey, pending.served);
      } catch {
        setCrypto(conversationId, { status: "error" });
      }
    },
    [selfUserId, setCrypto, deriveWith],
  );

  // Restore the saved conversation list on load (reload-resilient), then keep
  // it persisted as conversations are added.
  useEffect(() => {
    let active = true;
    loadConversations(selfUserId).then((saved) => {
      if (!active || saved.length === 0) return;
      setState((s) => {
        const known = new Set(s.conversations.map((c) => c.conversationId));
        const restored = saved
          .filter((c) => !known.has(c.conversationId))
          .map((c) => ({
            conversationId: c.conversationId,
            peer: { userId: c.peerUserId, username: c.peerUsername },
          }));
        return restored.length
          ? { ...s, conversations: [...s.conversations, ...restored] }
          : s;
      });
    });
    return () => {
      active = false;
    };
  }, [selfUserId]);

  useEffect(() => {
    for (const c of state.conversations) {
      void saveConversation(selfUserId, {
        conversationId: c.conversationId,
        peerUserId: c.peer.userId,
        peerUsername: c.peer.username,
        updatedAt: Date.now(),
      });
    }
  }, [state.conversations, selfUserId]);

  // Derive a per-conversation AES key (ECDH -> HKDF) the moment a conversation
  // is established, and compute its safety number for out-of-band verification.
  useEffect(() => {
    for (const convo of state.conversations) {
      if (!derivedRef.current.has(convo.conversationId)) {
        derivedRef.current.add(convo.conversationId);
        void derive(convo);
      }
    }
  }, [state.conversations, derive]);

  useEffect(() => {
    const socket = createLobbySocket();
    socketRef.current = socket;
    // A tab left in the background lets go of the lobby connection after a
    // while and catches up from the server's snapshot when it is shown again.
    const stopIdleClose = closeWhenIdle(socket);

    const onOpen = () => setState((s) => ({ ...s, status: "connected" }));
    const onClose = () => setState((s) => ({ ...s, status: "disconnected" }));
    const onError = () => setState((s) => ({ ...s, status: "disconnected" }));
    const onMessage = (event: MessageEvent) => {
      let msg: LobbyServerMessage;
      try {
        msg = JSON.parse(event.data as string) as LobbyServerMessage;
      } catch {
        return;
      }
      setState((s) => reduce(s, msg));

      // A changed @username: cached profiles (headers, cards) follow it.
      if (msg.type === "user:renamed") setCachedUsername(msg.user.userId, msg.user.username);

      // Verification changed: the open chat re-reads the status API.
      if (msg.type === "conversation:verification-updated") emitVerificationUpdated(msg.conversationId);

      // Decrypt previews (side-effect; key may already be available).
      if (msg.type === "conversations:snapshot") {
        for (const c of msg.conversations) {
          if (c.preview?.ciphertext && c.preview?.iv) {
            void decryptPreview(c.conversationId, c.preview);
          }
        }
      } else if (
        msg.type === "conversation:activity" &&
        msg.preview?.ciphertext &&
        msg.preview?.iv
      ) {
        void decryptPreview(msg.conversationId, msg.preview);
      }
    };

    socket.addEventListener("open", onOpen);
    socket.addEventListener("close", onClose);
    socket.addEventListener("error", onError);
    socket.addEventListener("message", onMessage);

    return () => {
      socket.removeEventListener("open", onOpen);
      socket.removeEventListener("close", onClose);
      socket.removeEventListener("error", onError);
      socket.removeEventListener("message", onMessage);
      stopIdleClose();
      socket.close();
      socketRef.current = null;
    };
  }, [decryptPreview]);

  const send = useCallback((msg: LobbyClientMessage) => {
    socketRef.current?.send(JSON.stringify(msg));
  }, []);

  const sendRequest = useCallback(
    (toUserId: string) => send({ type: "request:send", toUserId }),
    [send],
  );

  const requestByUsername = useCallback(
    async (username: string) => {
      const handle = username.trim().replace(/^@/, "");
      if (!handle) return { ok: false, error: "Enter a username." };
      try {
        const res = await fetch(
          `/api/users/lookup?username=${encodeURIComponent(handle)}`,
        );
        if (res.status === 404) return { ok: false, error: "No such user." };
        if (!res.ok) return { ok: false, error: "Lookup failed." };
        const { user } = (await res.json()) as { user: PresenceUser };
        if (user.userId === selfUserId)
          return { ok: false, error: "You can't message yourself." };
        if (state.conversations.some((c) => c.peer.userId === user.userId))
          return {
            ok: false,
            error: `You're already connected with @${user.username}. Open the chat below.`,
          };
        sendRequest(user.userId);
        return { ok: true };
      } catch {
        return { ok: false, error: "Network error." };
      }
    },
    [selfUserId, sendRequest, state.conversations],
  );

  const accept = useCallback(
    (fromUserId: string) => send({ type: "request:accept", fromUserId }),
    [send],
  );
  const reject = useCallback(
    (fromUserId: string) => send({ type: "request:reject", fromUserId }),
    [send],
  );
  const setVisibility = useCallback(
    (on: boolean) => {
      // Optimistic; server confirms via visibility:state.
      setState((s) => ({ ...s, visible: on }));
      send({ type: "visibility:set", on });
    },
    [send],
  );
  const setBlocked = useCallback(
    (userId: string, on: boolean) => send({ type: "block:set", userId, on }),
    [send],
  );
  const clearError = useCallback(
    () => setState((s) => ({ ...s, error: null })),
    [],
  );

  return (
    <LobbyContext.Provider
      value={{
        ...state,
        selfUserId,
        convoCrypto,
        sendRequest,
        requestByUsername,
        accept,
        reject,
        acceptKeyChange,
        setVisibility,
        setBlocked,
        clearError,
      }}
    >
      {children}
    </LobbyContext.Provider>
  );
}

export function useLobby(): LobbyContextValue {
  const ctx = useContext(LobbyContext);
  if (!ctx) throw new Error("useLobby must be used within a LobbyProvider");
  return ctx;
}
