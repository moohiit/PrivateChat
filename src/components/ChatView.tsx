"use client";

import { useEffect, useRef, useState } from "react";
import { BellOff, ChevronDown, ChevronLeft, ChevronUp, History, ShieldCheck, X } from "lucide-react";
import {
  useChat,
  type ChatMessage,
  type MessageStatus,
} from "@/lib/client/useChat";
import { MAX_IMAGE_BYTES, MAX_FILE_BYTES } from "@/lib/client/media";
import { startWavRecording, type WavRecorder } from "@/lib/client/recorder";
import { useProfile } from "@/lib/client/profile";
import { useLobby } from "@/lib/client/lobby";
import { useRouter } from "next/navigation";
import Avatar from "@/components/Avatar";
import PeerCard, { profileHref } from "@/components/PeerCard";
import { AvatarMorph } from "@/components/PageTransition";
import { goForward } from "@/lib/client/nav";
import ConfirmDialog from "@/components/ui/ConfirmDialog";
import ChatModeBanners, { GoSecureDialog } from "@/components/ChatModeBar";
import TimerPicker from "@/components/timer/TimerPicker";
import ChatMenu from "@/components/chat/ChatMenu";
import ContactSheet from "@/components/chat/ContactSheet";
import DisappearCountdown from "@/components/chat/DisappearCountdown";
import VerificationPanel, { VERIFY_COLOR, VERIFY_TIP, VerificationIcon } from "@/components/chat/VerificationPanel";
import { useVerification } from "@/lib/client/verification";
import { setChatTheme, setMuted, useChatPrefs } from "@/lib/client/chat-prefs";
import { formatDuration } from "@/lib/duration";
import type { Conversation } from "@/lib/protocol";

const REACTIONS = ["👍", "❤️", "😂", "😮", "😢", "🙏"];

function mediaLabel(m: ChatMessage): string {
  const k = m.image?.media?.kind;
  if (k === "audio") return "🎤 Voice message";
  if (k === "file") return `📎 ${m.image?.media?.name ?? "File"}`;
  if (m.image) return "📷 Photo";
  return "message";
}

/**
 * Search within the chat: a case-insensitive pattern for the query, or null
 * when there is none. It runs over the messages this device has decrypted
 * (their text and file names); nothing is sent anywhere.
 */
function searchPattern(query: string): RegExp | null {
  const q = query.trim();
  if (!q) return null;
  return new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "iu");
}

function searchableText(m: ChatMessage): string {
  const name = m.image?.media?.kind === "file" ? m.image.media.name : undefined;
  return name ? `${m.text}\n${name}` : m.text;
}

/** Text with every match of `pattern` marked. */
function Highlighted({ text, pattern }: { text: string; pattern: RegExp | null }) {
  if (!pattern) return <>{text}</>;
  const parts = text.split(new RegExp(`(${pattern.source})`, "giu"));
  return (
    <>
      {parts.map((part, i) =>
        i % 2 === 1 ? (
          <mark key={i} className="rounded-sm bg-[var(--highlight)] text-inherit">
            {part}
          </mark>
        ) : (
          part
        ),
      )}
    </>
  );
}

function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

/* --- Inline icons (stroke = currentColor so they inherit button color) --- */

function IconImage() {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <rect x="3" y="3" width="18" height="18" rx="2.5" />
      <circle cx="8.5" cy="8.5" r="1.6" />
      <path d="M21 15l-5-5L5 21" />
    </svg>
  );
}

function IconPaperclip() {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M21.44 11.05l-9.19 9.19a5 5 0 0 1-7.07-7.07l9.19-9.19a3.5 3.5 0 0 1 4.95 4.95l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" />
    </svg>
  );
}

function IconMic() {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <rect x="9" y="2" width="6" height="12" rx="3" />
      <path d="M5 10a7 7 0 0 0 14 0" />
      <path d="M12 17v4" />
    </svg>
  );
}

export default function ChatView({
  conversation,
  selfUserId,
  onBack,
}: {
  conversation: Conversation;
  selfUserId: string;
  onBack: () => void;
}) {
  const { peer, conversationId } = conversation;
  const { setBlocked } = useLobby();
  const verification = useVerification(conversationId, peer.userId);
  const verifyStatus = verification.data?.verification.status ?? null;
  const peerProfile = useProfile(peer.userId);
  const peerName = peerProfile?.displayName || peer.username;
  const {
    messages,
    connected,
    peerOnline,
    peerTyping,
    keyReady,
    mode,
    notice,
    refused,
    disappearTtl,
    sendText,
    sendImage,
    sendAudio,
    sendFile,
    deleteMessages,
    react,
    editMessage,
    setTyping,
    requestSave,
    cancelSaveRequest,
    answerSaveRequest,
    goSecure,
    dismissDecline,
    clearNotice,
    setDisappear,
    clearHistory,
  } = useChat(conversationId, peer.userId, selfUserId);

  const [draft, setDraft] = useState("");
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [replyTo, setReplyTo] = useState<ChatMessage | null>(null);
  const [editing, setEditing] = useState<ChatMessage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [verifyOpen, setVerifyOpen] = useState(false);
  const [query, setQuery] = useState("");
  // Which match is shown, counted back from the newest one.
  const [matchBack, setMatchBack] = useState(0);
  // Opened from the chat menu.
  const [viewOpen, setViewOpen] = useState(false);
  const [cardOpen, setCardOpen] = useState(false);
  const router = useRouter();
  const [customOpen, setCustomOpen] = useState(false);
  const [blockOpen, setBlockOpen] = useState(false);
  const [clearOpen, setClearOpen] = useState(false);
  const [secureOpen, setSecureOpen] = useState(false);
  const menuRef = useRef<HTMLButtonElement>(null);
  const prefs = useChatPrefs();
  const muted = prefs.muted.includes(conversationId);
  const chatTheme = prefs.themes[conversationId] ?? "default";
  const canAct = keyReady && connected;

  const [recording, setRecording] = useState(false);
  const [recSecs, setRecSecs] = useState(0);
  const scrollRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const docRef = useRef<HTMLInputElement>(null);
  const recorderRef = useRef<WavRecorder | null>(null);
  const recTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const replyToRef = useRef<ChatMessage | null>(null);

  const byId = new Map(messages.map((m) => [m.id, m]));

  const pattern = searchOpen ? searchPattern(query) : null;
  const matches = pattern
    ? messages.filter((m) => pattern.test(searchableText(m))).map((m) => m.id)
    : [];
  const back = Math.min(matchBack, Math.max(matches.length - 1, 0));
  const currentMatch = matches.length ? matches[matches.length - 1 - back] : null;

  // Stay at the newest message, except while a search result is being shown.
  const searching = pattern !== null;
  useEffect(() => {
    if (searching) return;
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight });
  }, [messages, peerTyping, searching]);

  // Bring the current match into view.
  useEffect(() => {
    if (!currentMatch) return;
    scrollRef.current
      ?.querySelector(`[data-message-id="${CSS.escape(currentMatch)}"]`)
      ?.scrollIntoView({ block: "center" });
  }, [currentMatch]);

  function closeSearch() {
    setSearchOpen(false);
    setQuery("");
    setMatchBack(0);
  }

  // Older = further back; newer = toward the latest message.
  function stepMatch(older: boolean) {
    if (matches.length === 0) return;
    setMatchBack((b) => {
      const cur = Math.min(b, matches.length - 1);
      return older ? (cur + 1) % matches.length : (cur - 1 + matches.length) % matches.length;
    });
  }

  useEffect(() => {
    replyToRef.current = replyTo;
  }, [replyTo]);

  // Cancel recording + release the mic if the chat unmounts.
  useEffect(() => {
    return () => {
      if (recTimerRef.current) clearInterval(recTimerRef.current);
      recorderRef.current?.cancel();
      recorderRef.current = null;
    };
  }, []);

  async function startRecording() {
    if (recording) return;
    try {
      recorderRef.current = await startWavRecording();
      setRecording(true);
      setRecSecs(0);
      recTimerRef.current = setInterval(() => setRecSecs((s) => s + 1), 1000);
    } catch {
      setError("Microphone access was denied.");
    }
  }

  async function finishRecording(send: boolean) {
    const rec = recorderRef.current;
    recorderRef.current = null;
    if (recTimerRef.current) {
      clearInterval(recTimerRef.current);
      recTimerRef.current = null;
    }
    setRecording(false);
    setRecSecs(0);
    if (!rec) return;
    if (!send) {
      rec.cancel();
      return;
    }
    try {
      const { blob, mime, duration } = await rec.stop();
      if (blob.size > 0 && duration >= 0.3) {
        void sendAudio(
          blob,
          mime,
          Math.max(1, Math.round(duration)),
          replyToRef.current?.id,
        );
        setReplyTo(null);
      }
    } catch {
      setError("Couldn't process the recording.");
    }
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!draft.trim()) return;
    if (editing) {
      void editMessage(editing.id, draft);
      setEditing(null);
    } else {
      void sendText(draft, replyTo?.id);
      setReplyTo(null);
    }
    setDraft("");
    setTyping(false);
  }

  function startEdit(m: ChatMessage) {
    setReplyTo(null);
    setEditing(m);
    setDraft(m.text);
  }

  function cancelEdit() {
    setEditing(null);
    setDraft("");
    setTyping(false);
  }

  function onPickFiles(e: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files ?? []);
    e.target.value = "";
    const rid = replyTo?.id;
    let used = false;
    for (const f of files) {
      if (!f.type.startsWith("image/")) continue;
      if (f.size > MAX_IMAGE_BYTES) {
        setError("Image is too large (max 25 MB).");
        continue;
      }
      void sendImage(f, used ? undefined : rid);
      used = true;
    }
    if (used) setReplyTo(null);
  }

  function onPickDocs(e: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files ?? []);
    e.target.value = "";
    const rid = replyTo?.id;
    let used = false;
    for (const f of files) {
      if (f.size > MAX_FILE_BYTES) {
        setError("File is too large (max 7 MB).");
        continue;
      }
      void sendFile(f, used ? undefined : rid);
      used = true;
    }
    if (used) setReplyTo(null);
  }

  function quotedFor(m: ChatMessage): { mine: boolean; text: string } | null {
    if (!m.replyTo) return null;
    const q = byId.get(m.replyTo);
    if (!q) return { mine: false, text: "original message" };
    return { mine: q.mine, text: q.text || mediaLabel(q) };
  }

  function toggleSelect(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function exitSelect() {
    setSelecting(false);
    setSelected(new Set());
  }

  function deleteSelected() {
    deleteMessages([...selected]);
    exitSelect();
  }

  return (
    <div data-chat-panel data-chat-theme={chatTheme === "default" ? undefined : chatTheme} className="fixed inset-0 z-40 flex flex-col overflow-hidden bg-bg pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] sm:relative sm:p-0 sm:inset-auto sm:z-auto sm:h-[calc(100dvh-9rem)] sm:min-h-[24rem] sm:rounded-2xl sm:border sm:border-border-soft sm:bg-surface sm:backdrop-blur">
      {/* Header */}
      <header className="flex items-center gap-3 border-b border-border-soft px-4 py-3">
        {selecting ? (
          <>
            <button
              onClick={exitSelect}
              className="btn-ghost rounded-lg px-3 py-1.5 text-xs"
            >
              Cancel
            </button>
            <span className="flex-1 text-sm text-muted">
              {selected.size} selected
            </span>
            <ConfirmDialog
              danger
              title={
                selected.size === 1
                  ? "Delete this message for everyone?"
                  : `Delete ${selected.size} messages for everyone?`
              }
              description={
                selected.size === 1
                  ? "It is removed from both of your screens and from the server, with any photo, voice note or file in it. This cannot be undone."
                  : "They are removed from both of your screens and from the server, with any photos, voice notes or files in them. This cannot be undone."
              }
              confirmLabel="Delete"
              onConfirm={deleteSelected}
              trigger={
                <button
                  disabled={selected.size === 0}
                  className="rounded-lg bg-danger/15 px-3 py-1.5 text-xs font-semibold text-danger disabled:opacity-40"
                >
                  Delete
                </button>
              }
            />
          </>
        ) : (
          <>
            <button
              onClick={onBack}
              aria-label="Back"
              className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-muted transition-colors hover:bg-surface-strong hover:text-foreground"
            >
              <ChevronLeft className="h-5 w-5" aria-hidden />
            </button>
            <div className="flex min-w-0 flex-1 items-center gap-3">
              <button
                type="button"
                onClick={() => setCardOpen(true)}
                aria-label={`See ${peerName}'s picture`}
                className="relative shrink-0 rounded-full transition-transform duration-200 hover:scale-105 active:scale-95"
              >
                <AvatarMorph userId={peer.userId}>
                  <Avatar name={peerName} avatar={peerProfile?.avatar} size={38} />
                </AvatarMorph>
                {peerOnline && (
                  <span className="dot dot-live absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full border-2 border-bg bg-accent sm:border-surface" />
                )}
              </button>
            <button
              type="button"
              onClick={() => goForward(router, profileHref(peer.userId))}
              className="flex min-w-0 flex-1 items-center rounded-xl py-0.5 pr-2 text-left transition-colors hover:bg-surface-strong/60"
              aria-label={`View @${peer.username}'s profile`}
            >
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-1.5">
                  <span className="truncate text-sm font-semibold">{peerName}</span>
                  {muted && <BellOff className="h-3 w-3 shrink-0 text-faint" aria-label="muted" />}
                </span>
                <span className="flex items-center gap-1.5 text-xs text-faint">
                  <span className="truncate">
                    {peerTyping ? (
                      <span className="text-accent">typing…</span>
                    ) : peerOnline ? (
                      "online"
                    ) : (
                      <span className="identifier">@{peer.username}</span>
                    )}
                  </span>
                  <span aria-hidden>·</span>
                  {mode.mode === "normal" ? (
                    <span className="inline-flex shrink-0 items-center gap-1" title="Normal: history is kept, end-to-end encrypted">
                      <History className="h-3 w-3 text-accent" aria-hidden />
                      Normal
                    </span>
                  ) : (
                    <span className="inline-flex shrink-0 items-center gap-1 text-secondary" title="Secure: nothing new is saved">
                      <ShieldCheck className="h-3 w-3" aria-hidden />
                      Secure
                    </span>
                  )}
                </span>
              </span>
            </button>
            </div>
            <PeerCard
              userId={peer.userId}
              username={peer.username}
              open={cardOpen}
              onOpenChange={setCardOpen}
              inChat
            />
            <button
              type="button"
              onClick={() => setVerifyOpen((o) => !o)}
              aria-label={`Verify this conversation with @${peer.username}`}
              aria-expanded={verifyOpen}
              title={verifyStatus ? VERIFY_TIP[verifyStatus] : "Verify this conversation"}
              data-verification={verifyStatus ?? "unknown"}
              className={`grid h-9 w-9 shrink-0 place-items-center rounded-full transition-colors duration-300 hover:bg-surface-strong ${
                verifyStatus ? VERIFY_COLOR[verifyStatus] : "text-muted"
              } ${verifyOpen ? "bg-surface-strong" : ""}`}
            >
              <VerificationIcon status={verifyStatus} />
            </button>
            <DisappearCountdown
              messages={messages}
              ttl={disappearTtl}
              onClick={() => canAct && setCustomOpen(true)}
            />
            <ChatMenu
              ref={menuRef}
              peerUsername={peer.username}
              canAct={canAct}
              hasMessages={messages.length > 0}
              searchOpen={searchOpen}
              ttl={disappearTtl}
              muted={muted}
              theme={chatTheme}
              mode={mode.mode}
              saveRequest={
                mode.request ? (mode.request.from === selfUserId ? "mine" : "theirs") : null
              }
              onView={() => setViewOpen(true)}
              onSearch={() => (searchOpen ? closeSearch() : setSearchOpen(true))}
              onSelect={() => setSelecting(true)}
              onSetTtl={setDisappear}
              onCustomTtl={() => setCustomOpen(true)}
              onBlock={() => setBlockOpen(true)}
              onToggleMute={() => setMuted(conversationId, !muted)}
              onTheme={(t) => setChatTheme(conversationId, t)}
              onClearHistory={() => setClearOpen(true)}
              onGoSecure={() => setSecureOpen(true)}
              onRequestSave={requestSave}
              onCancelRequest={cancelSaveRequest}
            />
          </>
        )}
      </header>

      {verifyOpen && (
        <VerificationPanel
          conversationId={conversationId}
          selfUserId={selfUserId}
          peerUserId={peer.userId}
          peerName={peerName}
          v={verification}
          onClose={() => setVerifyOpen(false)}
          onSafetyNumber={() => goForward(router, profileHref(peer.userId, true))}
        />
      )}

      {searchOpen && (
        <div role="search" className="banner-in flex items-center gap-2 border-b border-border-soft px-4 py-2">
          <input
            autoFocus
            type="search"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setMatchBack(0);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                stepMatch(!e.shiftKey);
              } else if (e.key === "Escape") {
                e.preventDefault();
                closeSearch();
              }
            }}
            placeholder="Search messages"
            aria-label="Search messages in this chat"
            className="field min-w-0 flex-1 px-3 py-1.5 text-base text-foreground sm:text-sm"
            autoComplete="off"
          />
          <span aria-live="polite" className="identifier w-16 shrink-0 text-center text-xs text-faint">
            {pattern ? (matches.length ? `${matches.length - back} of ${matches.length}` : "none") : ""}
          </span>
          <button
            type="button"
            onClick={() => stepMatch(true)}
            disabled={matches.length < 2}
            aria-label="Older match"
            className="btn-ghost grid h-8 w-8 shrink-0 place-items-center rounded-lg disabled:opacity-40"
          >
            <ChevronUp className="h-4 w-4" aria-hidden />
          </button>
          <button
            type="button"
            onClick={() => stepMatch(false)}
            disabled={matches.length < 2}
            aria-label="Newer match"
            className="btn-ghost grid h-8 w-8 shrink-0 place-items-center rounded-lg disabled:opacity-40"
          >
            <ChevronDown className="h-4 w-4" aria-hidden />
          </button>
          <button
            type="button"
            onClick={closeSearch}
            aria-label="Close search"
            className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-faint hover:text-foreground"
          >
            <X className="h-4 w-4" aria-hidden />
          </button>
        </div>
      )}

      <ChatModeBanners
        mode={mode}
        selfUserId={selfUserId}
        peerName={peerName}
        disabled={!canAct}
        onCancelRequest={cancelSaveRequest}
        onAnswer={answerSaveRequest}
        onDismissDecline={dismissDecline}
      />

      {/* Opened from the chat menu */}
      <ContactSheet
        open={viewOpen}
        onOpenChange={setViewOpen}
        conversationId={conversationId}
        userId={peer.userId}
        username={peer.username}
        online={peerOnline}
        mode={mode.mode}
        ttl={disappearTtl}
        muted={muted}
      />
      <TimerPicker
        open={customOpen}
        onOpenChange={setCustomOpen}
        anchorRef={menuRef}
        current={disappearTtl}
        connected={connected}
        onApply={setDisappear}
      />
      <ConfirmDialog
        open={blockOpen}
        onOpenChange={setBlockOpen}
        danger
        title={`Block ${peerName}?`}
        description="You won't see each other online, they can't send you chat requests, and neither of you can open this chat until you unblock them. They are not told. Saved history stays as it is."
        confirmLabel="Block"
        onConfirm={() => {
          setBlocked(peer.userId, true);
          onBack();
        }}
      />
      <ConfirmDialog
        open={clearOpen}
        onOpenChange={setClearOpen}
        danger
        title="Clear this chat's history?"
        description="Everything saved for this conversation is deleted from the server, with its photos, voice notes and files, and both screens are cleared. This cannot be undone."
        confirmLabel="Clear history"
        onConfirm={clearHistory}
      />
      <GoSecureDialog
        open={secureOpen}
        onOpenChange={setSecureOpen}
        peerName={peerName}
        onChoose={goSecure}
      />

      {refused ? (
        <p className="border-b border-warn/30 bg-warn/10 px-4 py-2 text-xs text-warn">
          This chat isn&apos;t available right now. You can&apos;t send or receive messages in it.
        </p>
      ) : (
        <ConnectionNotice connected={connected} />
      )}

      {(error || notice) && (
        <button
          onClick={() => {
            setError(null);
            clearNotice();
          }}
          className="border-b border-warn/30 bg-warn/10 px-4 py-1.5 text-left text-xs text-warn"
        >
          {error || notice} — dismiss
        </button>
      )}

      {/* Messages */}
      <div
        ref={scrollRef}
        role="log"
        aria-live="polite"
        aria-label={`Conversation with ${peer.username}`}
        className="min-h-0 flex-1 space-y-2 overflow-y-auto px-4 py-4"
      >
        {!keyReady && (
          <Banner>
            Encryption key isn&apos;t loaded yet. If this persists, unlock your
            keys on the home screen.
          </Banner>
        )}
        {keyReady && messages.length === 0 && (
          <Banner>
            This is the start of your encrypted conversation with @
            {peer.username}. Messages and photos are end-to-end encrypted.
          </Banner>
        )}
        {messages.map((m) => (
          <Bubble
            key={m.id}
            m={m}
            selecting={selecting}
            selected={selected.has(m.id)}
            onToggle={() => toggleSelect(m.id)}
            peerUsername={peer.username}
            selfUserId={selfUserId}
            quoted={quotedFor(m)}
            onReply={() => setReplyTo(m)}
            onReact={(emoji) => react(m.id, emoji)}
            onEdit={() => startEdit(m)}
            highlight={pattern}
            current={m.id === currentMatch}
          />
        ))}
        {peerTyping && (
          <div className="flex justify-start">
            <span className="rounded-2xl rounded-bl-sm bg-surface-strong px-3 py-2 text-sm text-faint">
              …
            </span>
          </div>
        )}
      </div>

      {/* Editing context */}
      {editing && (
        <div className="flex items-center gap-2 border-t border-border-soft bg-surface-strong px-4 py-2">
          <span className="h-8 w-0.5 shrink-0 rounded bg-warn" aria-hidden />
          <div className="min-w-0 flex-1">
            <p className="text-[0.65rem] text-warn">Editing message</p>
            <p className="truncate text-xs text-faint">{editing.text}</p>
          </div>
          <button
            onClick={cancelEdit}
            aria-label="Cancel edit"
            className="btn-ghost grid h-7 w-7 place-items-center rounded-lg text-xs"
          >
            ✕
          </button>
        </div>
      )}

      {/* Reply context */}
      {!editing && replyTo && (
        <div className="flex items-center gap-2 border-t border-border-soft bg-surface-strong px-4 py-2">
          <span className="h-8 w-0.5 shrink-0 rounded bg-accent" aria-hidden />
          <div className="min-w-0 flex-1">
            <p className="text-[0.65rem] text-accent">
              Replying to {replyTo.mine ? "yourself" : `@${peer.username}`}
            </p>
            <p className="truncate text-xs text-faint">
              {replyTo.text || mediaLabel(replyTo)}
            </p>
          </div>
          <button
            onClick={() => setReplyTo(null)}
            aria-label="Cancel reply"
            className="btn-ghost grid h-7 w-7 place-items-center rounded-lg text-xs"
          >
            ✕
          </button>
        </div>
      )}

      {/* Composer */}
      {recording ? (
        <div className="flex items-center gap-3 border-t border-border-soft px-3 py-3">
          <button
            type="button"
            onClick={() => void finishRecording(false)}
            aria-label="Cancel recording"
            className="btn-ghost grid h-10 w-10 shrink-0 place-items-center rounded-[0.625rem] text-sm"
          >
            ✕
          </button>
          <span className="flex flex-1 items-center gap-2 text-sm text-danger">
            <span className="dot-live inline-block h-2.5 w-2.5 rounded-full bg-danger" />
            Recording… {fmtDuration(recSecs)}
          </span>
          <button
            type="button"
            onClick={() => void finishRecording(true)}
            aria-label="Send voice message"
            className="btn-accent rounded-[0.625rem] px-4 py-2.5 text-sm font-semibold"
          >
            Send
          </button>
        </div>
      ) : (
        <form
          onSubmit={submit}
          className="flex items-end gap-2 border-t border-border-soft px-3 py-3"
        >
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            multiple
            onChange={onPickFiles}
            className="hidden"
          />
          <input
            ref={docRef}
            type="file"
            multiple
            onChange={onPickDocs}
            className="hidden"
          />
          <button
            type="button"
            onClick={() => fileRef.current?.click()}
            disabled={!keyReady}
            aria-label="Attach photo"
            className="btn-ghost grid h-10 w-10 shrink-0 place-items-center rounded-[0.625rem] disabled:opacity-50"
          >
            <IconImage />
          </button>
          <button
            type="button"
            onClick={() => docRef.current?.click()}
            disabled={!keyReady}
            aria-label="Attach file"
            className="btn-ghost grid h-10 w-10 shrink-0 place-items-center rounded-[0.625rem] disabled:opacity-50"
          >
            <IconPaperclip />
          </button>
          <input
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value);
              setTyping(e.target.value.length > 0);
            }}
            onBlur={() => setTyping(false)}
            placeholder={
              !keyReady
                ? "Encryption unavailable"
                : editing
                  ? "Edit message…"
                  : "Write a message…"
            }
            disabled={!keyReady}
            aria-label={`Message to ${peer.username}`}
            className="field min-w-0 flex-1 px-3 py-2.5 text-base text-foreground sm:text-sm"
            autoComplete="off"
          />
          {draft.trim() ? (
            <button
              type="submit"
              disabled={!keyReady}
              className="btn-accent shrink-0 rounded-[0.625rem] px-4 py-2.5 text-sm font-semibold"
            >
              {editing ? "Save" : "Send"}
            </button>
          ) : (
            <button
              type="button"
              onClick={startRecording}
              disabled={!keyReady}
              aria-label="Record voice message"
              className="btn-ghost grid h-10 w-10 shrink-0 place-items-center rounded-[0.625rem] disabled:opacity-50"
            >
              <IconMic />
            </button>
          )}
        </form>
      )}
    </div>
  );
}

function fmtDuration(secs: number): string {
  const m = Math.floor(secs / 60);
  const s = secs % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

function Bubble({
  m,
  selecting,
  selected,
  onToggle,
  peerUsername,
  selfUserId,
  quoted,
  onReply,
  onReact,
  onEdit,
  highlight,
  current,
}: {
  m: ChatMessage;
  selecting: boolean;
  selected: boolean;
  onToggle: () => void;
  peerUsername: string;
  selfUserId: string;
  quoted: { mine: boolean; text: string } | null;
  onReply: () => void;
  onReact: (emoji: string) => void;
  onEdit: () => void;
  /** Search in progress: matches in the text are marked. */
  highlight: RegExp | null;
  /** This is the search result being shown. */
  current: boolean;
}) {
  const [menu, setMenu] = useState(false);

  function download() {
    if (!m.image?.url) return;
    const md = m.image.media;
    let filename: string;
    if (md?.kind === "file" && md.name) {
      filename = md.name;
    } else {
      const mime = md?.mime ?? "image/webp";
      const ext = (mime.split("/")[1] ?? "bin").split(";")[0];
      filename = `privatechat-${m.id.slice(0, 8)}.${ext}`;
    }
    const a = document.createElement("a");
    a.href = m.image.url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  const counts: Record<string, number> = {};
  for (const e of Object.values(m.reactions)) counts[e] = (counts[e] ?? 0) + 1;
  const myReaction = m.reactions[selfUserId];

  const bubbleCol = (
    <div
      className={`flex max-w-[80%] flex-col gap-1 sm:max-w-[68%] ${
        m.mine ? "items-end" : "items-start"
      }`}
    >
      <div
        className={`w-fit min-w-0 overflow-hidden rounded-2xl text-sm leading-relaxed ${
          m.mine
            ? "rounded-br-sm bg-accent-fill text-accent-ink"
            : "rounded-bl-sm bg-surface-strong text-foreground"
        } ${selected ? "ring-2 ring-accent" : current ? "ring-2 ring-secondary" : ""}`}
      >
        {quoted && (
          <div className="border-l-2 border-current/40 bg-black/15 px-3 py-1.5">
            <p className="text-[0.65rem] font-medium opacity-90">
              {quoted.mine ? "You" : `@${peerUsername}`}
            </p>
            <p className="truncate text-xs opacity-70">{quoted.text}</p>
          </div>
        )}
        {m.image && (
          <MediaBlock
            media={m.image}
            mine={m.mine}
            alt={`Photo from @${peerUsername}`}
            onDownload={download}
            highlight={highlight}
          />
        )}
        <div className={`px-3 ${m.image && !m.text ? "py-1.5" : "py-2"}`}>
          {m.text && (
            <p className="whitespace-pre-wrap break-words">
              <Highlighted text={m.text} pattern={highlight} />
            </p>
          )}
          <span
            className={`mt-0.5 flex items-center justify-end gap-1 text-[0.65rem] ${
              m.mine ? "text-accent-ink/70" : "text-faint"
            }`}
          >
            {(m.expiresAt || m.ttl) && (
              <span
                aria-label="disappearing message"
                title={
                  m.expiresAt
                    ? `disappears at ${new Date(m.expiresAt).toLocaleTimeString()}`
                    : `disappears ${formatDuration(m.ttl!)} after it is seen`
                }
              >
                ⏱
              </span>
            )}
            {m.editedAt && <span title="edited">edited</span>}
            {formatTime(m.sentAt)}
            {m.mine && <StatusTick status={m.status} />}
          </span>
        </div>
      </div>

      {Object.keys(counts).length > 0 && (
        <div className="flex flex-wrap gap-1">
          {Object.entries(counts).map(([emoji, count]) => (
            <button
              key={emoji}
              onClick={() => onReact(emoji)}
              className={`flex items-center gap-0.5 rounded-full border px-1.5 py-0.5 text-xs ${
                myReaction === emoji
                  ? "border-accent bg-accent/15 text-accent"
                  : "border-border-soft bg-surface-strong text-muted"
              }`}
            >
              <span>{emoji}</span>
              <span>{count}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );

  const trigger = !selecting && (
    <div className="relative mb-1 shrink-0">
      <button
        onClick={() => setMenu((v) => !v)}
        aria-label="React or reply"
        className="grid h-7 w-7 place-items-center rounded-full text-faint hover:text-foreground"
      >
        ⋯
      </button>
      {menu && (
        <div
          className={`absolute bottom-full z-20 mb-1 flex items-center gap-1 rounded-full border border-border-strong bg-bg-elevated px-2 py-1 shadow-lg ${
            m.mine ? "right-0" : "left-0"
          }`}
        >
          {REACTIONS.map((e) => (
            <button
              key={e}
              onClick={() => {
                onReact(e);
                setMenu(false);
              }}
              className="text-base transition-transform hover:scale-125"
            >
              {e}
            </button>
          ))}
          <span className="mx-0.5 h-4 w-px bg-border-strong" />
          <button
            onClick={() => {
              onReply();
              setMenu(false);
            }}
            aria-label="Reply"
            className="px-1 text-sm text-muted hover:text-foreground"
          >
            ↩
          </button>
          {m.mine && m.text && !m.image && (
            <button
              onClick={() => {
                onEdit();
                setMenu(false);
              }}
              aria-label="Edit"
              className="px-1 text-sm text-muted hover:text-foreground"
            >
              ✎
            </button>
          )}
        </div>
      )}
    </div>
  );

  return (
    <div
      data-message-id={m.id}
      className={`flex items-end gap-1.5 ${
        m.mine ? "justify-end" : "justify-start"
      } ${selecting ? "cursor-pointer" : ""}`}
      onClick={selecting ? onToggle : undefined}
    >
      {selecting && (
        <span
          aria-hidden
          className={`mb-2 grid h-4 w-4 shrink-0 place-items-center rounded-full border text-[0.6rem] ${
            selected
              ? "border-accent bg-accent-fill text-accent-ink"
              : "border-border-strong"
          }`}
        >
          {selected ? "✓" : ""}
        </span>
      )}
      {m.mine ? (
        <>
          {trigger}
          {bubbleCol}
        </>
      ) : (
        <>
          {bubbleCol}
          {trigger}
        </>
      )}
    </div>
  );
}

// Map the browser's MediaError.code to a short human reason for diagnostics.
const AUDIO_ERR: Record<number, string> = {
  1: "aborted",
  2: "network",
  3: "decode failed",
  4: "format not supported",
};

/**
 * Voice-note player using the NATIVE <audio controls> element. This is the most
 * compatible option: the browser handles decoding/seeking/playback for whatever
 * formats it supports (WAV plays inline everywhere). A custom Web Audio player
 * proved fragile across mobile browsers, so we defer to the platform and only
 * add a small header row + a clear error/download fallback on top.
 */
function AudioPlayer({
  url,
  duration,
  mine,
  onDownload,
}: {
  url: string;
  duration?: number;
  mine: boolean;
  onDownload: () => void;
}) {
  const [err, setErr] = useState<number | null>(null);
  const sub = mine ? "text-accent-ink/70" : "text-faint";

  return (
    <div
      className="flex w-60 max-w-full flex-col gap-1.5 px-2.5 py-2"
      onClick={(e) => e.stopPropagation()}
    >
      <div className={`flex items-center gap-2 text-xs ${sub}`}>
        <span aria-hidden>🎤</span>
        <span>
          Voice message
          {duration ? ` · ${fmtDuration(Math.round(duration))}` : ""}
        </span>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onDownload();
          }}
          aria-label="Download voice message"
          className="ml-auto text-sm"
        >
          ↓
        </button>
      </div>
      {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
      <audio
        src={url}
        controls
        preload="metadata"
        playsInline
        onError={(e) => setErr(e.currentTarget.error?.code ?? -1)}
        onPlay={() => setErr(null)}
        className="h-9 w-full"
      />
      {err !== null && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onDownload();
          }}
          className="text-left text-[0.65rem] text-danger"
        >
          Couldn’t play ({AUDIO_ERR[err] ?? `error ${err}`}) — tap to download
        </button>
      )}
    </div>
  );
}

function MediaBlock({
  media,
  mine,
  alt,
  onDownload,
  highlight,
}: {
  media: NonNullable<ChatMessage["image"]>;
  mine: boolean;
  alt: string;
  onDownload: () => void;
  highlight: RegExp | null;
}) {
  if (media.media?.kind === "file") {
    const name = media.media.name ?? "file";
    const ready = media.status === "ready" && !!media.url;
    const sub = mine ? "text-accent-ink/70" : "text-faint";
    return (
      <div
        className="flex items-center gap-3 px-3 py-2.5"
        onClick={(e) => e.stopPropagation()}
      >
        <span
          className={`grid h-9 w-9 shrink-0 place-items-center rounded-lg text-base ${
            mine ? "bg-accent-ink/15" : "bg-foreground/10"
          }`}
        >
          📄
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm">
            <Highlighted text={name} pattern={highlight} />
          </p>
          <p className={`truncate text-[0.65rem] ${sub}`}>
            {media.status === "error"
              ? "couldn't load"
              : fmtBytes(media.media.size) + (ready ? "" : " · decrypting…")}
          </p>
        </div>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onDownload();
          }}
          disabled={!ready}
          aria-label="Download file"
          className={`shrink-0 text-sm disabled:opacity-40 ${sub}`}
        >
          ↓
        </button>
      </div>
    );
  }

  const isAudio = media.media?.kind === "audio";

  if (media.status === "loading" && !media.url) {
    return (
      <div
        className={`grid place-items-center bg-inset text-xs text-faint ${
          isAudio ? "h-12 w-48" : "h-40 w-56"
        }`}
      >
        decrypting…
      </div>
    );
  }
  if (media.status === "error") {
    return (
      <div
        className={`grid place-items-center bg-inset text-xs text-danger ${
          isAudio ? "h-12 w-48" : "h-40 w-56"
        }`}
      >
        couldn&apos;t load {isAudio ? "audio" : "image"}
      </div>
    );
  }

  if (isAudio) {
    return (
      <AudioPlayer
        url={media.url ?? ""}
        duration={media.media?.duration}
        mine={mine}
        onDownload={onDownload}
      />
    );
  }

  return (
    <div className="relative">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={media.url ?? ""}
        alt={alt}
        className="block max-h-72 w-full object-cover"
      />
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onDownload();
        }}
        aria-label="Download photo"
        className="absolute right-2 top-2 grid h-7 w-7 place-items-center rounded-full bg-black/55 text-xs text-white backdrop-blur hover:bg-black/75"
      >
        ↓
      </button>
    </div>
  );
}

const STATUS_LABEL: Record<MessageStatus, string> = {
  sending: "sending",
  sent: "sent",
  delivered: "delivered",
  read: "seen",
  failed: "not sent",
};

/**
 * One tick: sent. Two grey ticks: it reached the other person's device. Two
 * blue ticks: they have seen it.
 */
function StatusTick({ status }: { status: MessageStatus }) {
  const label = STATUS_LABEL[status];
  if (status === "sending" || status === "failed") {
    return (
      <span aria-label={label} title={label}>
        {status === "sending" ? "·" : "✕"}
      </span>
    );
  }
  const double = status !== "sent";
  return (
    <svg
      viewBox="0 0 18 12"
      role="img"
      aria-label={label}
      className={`h-3 w-[1.1rem] shrink-0 ${status === "read" ? "text-read" : ""}`}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <title>{label}</title>
      <path d={double ? "M1 6.5 4.5 10 11 2.5" : "M4 6.5 7.5 10 14 2.5"} />
      {double && <path d="M8.5 9.5 9 10 15.5 2.5" />}
    </svg>
  );
}

function Banner({ children }: { children: React.ReactNode }) {
  return (
    <p className="mx-auto max-w-sm rounded-lg border border-dashed border-border-soft px-3 py-3 text-center text-xs text-faint">
      {children}
    </p>
  );
}

function formatTime(ts: number): string {
  const d = new Date(ts);
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

/**
 * Says so when the chat room is not connected. A short drop is normal (the
 * socket reconnects by itself), so the warning waits a few seconds before it
 * says more than "connecting".
 */
function ConnectionNotice({ connected }: { connected: boolean }) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (connected) return;
    const timer = setTimeout(() => setSlow(true), 5000);
    return () => {
      clearTimeout(timer);
      setSlow(false);
    };
  }, [connected]);
  if (connected) return null;
  return (
    <div
      role="status"
      className={`border-b px-4 py-1.5 text-xs ${
        slow
          ? "border-warn/30 bg-warn/10 text-warn"
          : "border-border-soft text-faint"
      }`}
    >
      {slow
        ? "Can't reach the chat server. Retrying… Messages you send wait here and go out when it is back; saving and the timer can't be changed until then."
        : "Connecting to the chat…"}
    </div>
  );
}
