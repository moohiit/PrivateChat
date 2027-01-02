"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { BellOff, Loader2, Search } from "lucide-react";
import { toast } from "sonner";
import {
  useLobby,
  type ConnStatus,
  type ConvActivity,
} from "@/lib/client/lobby";
import { previewLine } from "@/lib/client/preview-line";
import Avatar from "@/components/Avatar";
import ConfirmDialog from "@/components/ui/ConfirmDialog";
import { useProfile } from "@/lib/client/profile";
import { openChat } from "@/lib/client/chat-route";
import { goForward } from "@/lib/client/nav";
import PeerCard, { profileHref } from "@/components/PeerCard";
import { AvatarMorph } from "@/components/PageTransition";
import { useChatPrefs } from "@/lib/client/chat-prefs";
import type { Conversation, SaveRequestState } from "@/lib/protocol";
import VerificationPanel, { VERIFY_COLOR, VERIFY_TIP, VerificationIcon } from "@/components/chat/VerificationPanel";
import { useVerification } from "@/lib/client/verification";

/**
 * The home page for a signed-in user: a username search to start a new chat,
 * then conversations and who is online. Requests and new messages are in the header's bell;
 * account settings are on /settings. Needs the LobbyProvider above it.
 */
export default function Dashboard() {
  const { status } = useLobby();
  const router = useRouter();
  // Each conversation opens on its own page.
  const open = (c: Conversation) => openChat(router, c.conversationId);

  return (
    <div className="flex w-full flex-col gap-4">
      <NewChatSearch />
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold tracking-tight sm:text-2xl">
          Your channels
        </h1>
        <StatusBadge status={status} />
      </div>

      {/* Large screens: Online now beside the conversations, staying in view
          while the list scrolls. Tablets: one under the other. Phones: not
          shown; the conversation list's green dots show who is online. */}
      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <ConversationsCard onOpen={open} />
        <div className="hidden sm:block lg:sticky lg:top-20">
          <OnlineCard onOpen={open} />
        </div>
      </div>
    </div>
  );
}

const STATUS_LABEL: Record<ConnStatus, string> = {
  connecting: "connecting",
  connected: "secure channel live",
  disconnected: "reconnecting",
};
const STATUS_COLOR: Record<ConnStatus, string> = {
  connecting: "var(--warn)",
  connected: "var(--accent)",
  disconnected: "var(--danger)",
};

function StatusBadge({ status }: { status: ConnStatus }) {
  return (
    <span className="inline-flex items-center gap-2 text-xs">
      <span
        className={`dot h-2 w-2 rounded-full ${status === "connected" ? "dot-live" : ""}`}
        style={{ background: STATUS_COLOR[status] }}
      />
      <span className="identifier text-faint">{STATUS_LABEL[status]}</span>
    </span>
  );
}

function Card({
  title,
  count,
  badge,
  children,
}: {
  title: string;
  count?: number;
  badge?: number;
  children: React.ReactNode;
}) {
  return (
    <section className="surface flex flex-col p-5 sm:p-6">
      <header className="mb-4 flex items-center justify-between">
        <span className="flex items-center gap-2">
          <h2 className="text-sm font-medium tracking-tight text-muted">
            {title}
          </h2>
          {badge !== undefined && (
            <span className="grid h-5 min-w-5 place-items-center rounded-full bg-accent-fill px-1.5 text-[0.65rem] font-semibold text-accent-ink">
              {badge}
            </span>
          )}
        </span>
        {count !== undefined && (
          <span className="identifier rounded-full bg-surface-strong px-2 py-0.5 text-xs text-faint">
            {count}
          </span>
        )}
      </header>
      {children}
    </section>
  );
}

/**
 * Start a private chat: one search field for a username, sent with Enter or
 * the search button. The outcome shows as a toast.
 */
function NewChatSearch() {
  const { requestByUsername } = useLobby();
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy || !value.trim()) return;
    setBusy(true);
    const res = await requestByUsername(value);
    setBusy(false);
    if (res.ok) {
      toast.success(`Request sent to @${value.trim().replace(/^@/, "")}.`);
      setValue("");
    } else {
      toast.error(res.error ?? "Could not send request.");
    }
  }

  return (
    <form onSubmit={submit} role="search" className="relative">
      <input
        value={value}
        onChange={(e) => setValue(e.target.value)}
        placeholder="Search a username to chat…"
        aria-label="Start a private chat by username"
        autoCapitalize="none"
        autoComplete="off"
        spellCheck={false}
        className="field field-pill identifier w-full py-3 pl-4 pr-12 text-base text-foreground sm:text-sm"
      />
      <button
        type="submit"
        disabled={busy || !value.trim()}
        aria-label="Send request"
        title="Send request"
        className="btn-accent absolute right-1.5 top-1/2 grid h-9 w-9 -translate-y-1/2 place-items-center rounded-full disabled:opacity-50"
      >
        {busy ? (
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
        ) : (
          <Search className="h-4 w-4" aria-hidden />
        )}
      </button>
    </form>
  );
}

function OnlinePeer({
  userId,
  username,
}: {
  userId: string;
  username: string;
}) {
  const profile = useProfile(userId);
  const name = profile?.displayName || username;
  return (
    <span className="flex min-w-0 items-center gap-2.5">
      <span className="relative shrink-0">
        <Avatar name={name} avatar={profile?.avatar} size={32} />
        <span className="dot dot-live absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full border-2 border-surface-strong bg-accent" />
      </span>
      <span className="min-w-0">
        <span className="block truncate text-sm">{name}</span>
        {profile?.displayName && (
          <span className="identifier block truncate text-[0.7rem] text-faint">
            @{username}
          </span>
        )}
      </span>
    </span>
  );
}

function OnlineCard({ onOpen }: { onOpen: (c: Conversation) => void }) {
  const { online, selfUserId, sentTo, sendRequest, conversations, convoCrypto } =
    useLobby();
  const others = online.filter((u) => u.userId !== selfUserId);
  const convoFor = (id: string) =>
    conversations.find((c) => c.peer.userId === id) ?? null;

  return (
    <Card title="Online now" count={others.length}>
      {others.length === 0 ? (
        <Empty>
          No discoverable users online. Only people who turned on visibility
          appear here — or start a chat by username above.
        </Empty>
      ) : (
        <ul className="flex flex-col gap-2">
          {others.map((u) => {
            const convo = convoFor(u.userId);
            return (
              <li
                key={u.userId}
                className="relative flex items-center justify-between gap-2 rounded-lg bg-surface-strong px-3 py-2.5"
              >
                {convo && (
                  // Someone you already chat with: the whole row opens it.
                  <button
                    type="button"
                    onClick={() => onOpen(convo)}
                    disabled={convoCrypto[convo.conversationId]?.status !== "ready"}
                    aria-label={`Open chat with @${u.username}`}
                    className="absolute inset-0 rounded-lg transition-colors enabled:cursor-pointer enabled:hover:bg-foreground/[0.04] enabled:active:bg-foreground/[0.07] disabled:cursor-default"
                  />
                )}
                <span className="pointer-events-none min-w-0">
                  <OnlinePeer userId={u.userId} username={u.username} />
                </span>
                {convo ? null : sentTo.includes(u.userId) ? (
                  <span className="text-xs text-faint">requested</span>
                ) : (
                  <button
                    onClick={() => sendRequest(u.userId)}
                    className="btn-ghost rounded-md px-3 py-1.5 text-xs"
                  >
                    Request
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}

function ConversationsCard({ onOpen }: { onOpen: (c: Conversation) => void }) {
  const {
    conversations,
    convoCrypto,
    online,
    activity,
    saveRequests,
    blocked,
    selfUserId,
    acceptKeyChange,
  } = useLobby();
  const onlineIds = new Set(online.map((u) => u.userId));
  const blockedIds = new Set(blocked.map((u) => u.userId));
  // Most recent activity first; conversations with no messages keep their order.
  const sorted = [...conversations].sort(
    (a, b) =>
      (activity[b.conversationId]?.lastAt ?? 0) -
      (activity[a.conversationId]?.lastAt ?? 0),
  );
  const { muted } = useChatPrefs();
  // The card's badge leaves out muted chats; each row still shows its count.
  const totalUnread = Object.entries(activity).reduce(
    (n, [id, a]) => (muted.includes(id) ? n : n + (a?.unread ?? 0)),
    0,
  );
  return (
    <Card
      title="Conversations"
      count={conversations.length}
      badge={totalUnread > 0 ? totalUnread : undefined}
    >
      {conversations.length === 0 ? (
        <Empty>
          No conversations yet. Once a request is accepted, it appears here.
        </Empty>
      ) : (
        <ul className="flex flex-col gap-2">
          {sorted.map((c) => (
            <ConversationRow
              key={c.conversationId}
              conversationId={c.conversationId}
              userId={c.peer.userId}
              username={c.peer.username}
              crypto={convoCrypto[c.conversationId]}
              online={onlineIds.has(c.peer.userId)}
              activity={activity[c.conversationId]}
              saveRequest={saveRequests[c.conversationId]}
              blocked={blockedIds.has(c.peer.userId)}
              muted={muted.includes(c.conversationId)}
              selfUserId={selfUserId}
              onOpen={() => onOpen(c)}
              onAcceptKey={() => acceptKeyChange(c.conversationId)}
            />
          ))}
        </ul>
      )}
    </Card>
  );
}

const CRYPTO_LABEL: Record<string, { text: string; color: string }> = {
  deriving: { text: "deriving key…", color: "var(--warn)" },
  ready: { text: "encrypted", color: "var(--accent)" },
  locked: { text: "key locked", color: "var(--warn)" },
  error: { text: "key error", color: "var(--danger)" },
  "key-changed": { text: "key changed — review", color: "var(--danger)" },
};

function ConversationRow({
  conversationId,
  userId,
  username,
  crypto,
  online,
  activity,
  saveRequest,
  blocked = false,
  muted = false,
  selfUserId,
  onOpen,
  onAcceptKey,
}: {
  conversationId: string;
  userId: string;
  username: string;
  crypto?: { status: string; safetyNumber?: string };
  online: boolean;
  activity?: ConvActivity;
  saveRequest?: SaveRequestState;
  blocked?: boolean;
  muted?: boolean;
  selfUserId: string;
  onOpen: () => void;
  onAcceptKey: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [cardOpen, setCardOpen] = useState(false);
  const router = useRouter();
  const profile = useProfile(userId);
  const name = profile?.displayName || username;
  const status = crypto?.status ?? "deriving";
  const badge = CRYPTO_LABEL[status] ?? CRYPTO_LABEL.deriving;
  const unread = activity?.unread ?? 0;
  // The panel stays mounted through its closing slide, then unmounts.
  const [panelMounted, setPanelMounted] = useState(false);
  const closeTimer = useRef<number | null>(null);
  const showPanel = () => {
    if (closeTimer.current) window.clearTimeout(closeTimer.current);
    closeTimer.current = null;
    setPanelMounted(true);
    // Two frames: the closed state paints first, so the opening slide runs.
    requestAnimationFrame(() => requestAnimationFrame(() => setOpen(true)));
  };
  const hidePanel = () => {
    setOpen(false);
    if (closeTimer.current) window.clearTimeout(closeTimer.current);
    closeTimer.current = window.setTimeout(() => setPanelMounted(false), 360);
  };
  // One read per row plus live pushes; the timer runs only while the panel is open.
  const verification = useVerification(conversationId, userId, { live: open });
  const verifyStatus = verification.data?.verification.status ?? null;
  const verifyTip = verifyStatus ? VERIFY_TIP[verifyStatus] : "Verify this conversation";

  let preview: string;
  let previewColor = unread > 0 ? "text-foreground" : "text-faint";
  if (status !== "ready") {
    preview = badge.text;
    previewColor = status === "key-changed" ? "text-danger" : "text-faint";
  } else if (blocked) {
    preview = "Blocked · open to unblock";
    previewColor = "text-faint";
  } else if (saveRequest === "incoming") {
    // The other person asked to keep this Secure chat's history: open the
    // chat to accept or decline.
    preview = "Wants to save this chat's history · open to answer";
    previewColor = "text-accent";
  } else if (activity?.preview) {
    preview = previewLine(activity.preview, selfUserId);
  } else if (saveRequest === "outgoing") {
    preview = "You asked to save this chat's history";
  } else preview = "No messages yet";

  return (
    <li className="rounded-lg bg-surface-strong px-3 py-2.5">
      <div className="relative flex items-center justify-between gap-3">
        {/* The whole row opens the chat: this button is stretched under the
            row, and the picture and Verify sit above it with their own jobs. */}
        <button
          type="button"
          data-open-row
          onClick={onOpen}
          disabled={status !== "ready"}
          aria-label={`Open chat with ${name}`}
          className="absolute -inset-x-3 -inset-y-2.5 rounded-lg transition-colors enabled:cursor-pointer enabled:hover:bg-foreground/[0.04] enabled:active:bg-foreground/[0.07] disabled:cursor-default"
        />
        <span className="pointer-events-none flex min-w-0 flex-1 items-center gap-2.5">
          <button
            type="button"
            onClick={() => setCardOpen(true)}
            aria-label={`See ${name}'s picture`}
            className="pointer-events-auto relative shrink-0 rounded-full transition-transform duration-200 hover:scale-105 active:scale-95"
          >
            <AvatarMorph userId={userId}>
              <Avatar name={name} avatar={profile?.avatar} size={38} />
            </AvatarMorph>
            <span
              className="absolute -bottom-0.5 -right-0.5 grid h-4 w-4 place-items-center rounded-full bg-surface-strong"
              title={badge.text}
            >
              <ShieldGlyph color={badge.color} />
            </span>
          </button>
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-2">
              {/* The name alone opens the profile; the rest of the row opens the chat. */}
              <button
                type="button"
                onClick={() => goForward(router, profileHref(userId))}
                title={`View @${username}'s profile`}
                className={`pointer-events-auto relative min-w-0 truncate text-left text-sm decoration-accent/60 underline-offset-2 hover:underline ${unread > 0 ? "font-semibold" : ""}`}
              >
                {name}
              </button>
              {muted && (
                <BellOff className="h-3 w-3 shrink-0 text-faint" aria-label="muted" />
              )}
              {online && (
                <span
                  className="dot dot-live h-1.5 w-1.5 shrink-0 rounded-full bg-accent"
                  aria-label="online"
                />
              )}
            </span>
            <span className={`block truncate text-xs ${previewColor}`}>
              {preview}
            </span>
          </span>
        </span>
        <span className="pointer-events-none flex shrink-0 items-center gap-2">
          {unread > 0 && (
            <span
              aria-label={`${unread} unread`}
              className={`grid h-5 min-w-5 place-items-center rounded-full px-1.5 text-[0.65rem] font-semibold ${muted ? "bg-surface-strong text-muted" : "bg-accent-fill text-accent-ink"}`}
            >
              {unread > 99 ? "99+" : unread}
            </span>
          )}
          {status === "ready" && (
            <button
              type="button"
              onClick={() => (open ? hidePanel() : showPanel())}
              aria-label={`Verify this conversation with @${username}`}
              aria-expanded={open}
              title={verifyTip}
              data-verification={verifyStatus ?? "unknown"}
              className={`pointer-events-auto relative grid h-8 w-8 place-items-center rounded-full transition-colors duration-300 ${
                verifyStatus ? VERIFY_COLOR[verifyStatus] : "text-muted"
              } ${open ? "bg-accent/15" : "hover:bg-bg/60"}`}
            >
              <VerificationIcon status={verifyStatus} className="h-4 w-4" />
            </button>
          )}
        </span>
      </div>

      <PeerCard userId={userId} username={username} open={cardOpen} onOpenChange={setCardOpen} />

      {status === "key-changed" && (
        <div
          role="alert"
          className="mt-3 rounded-lg border border-danger/40 bg-danger/10 p-3"
        >
          <p className="text-sm font-medium text-danger">
            The key for @{username} has changed
          </p>
          <p className="mt-1 text-xs leading-relaxed text-muted">
            The server is now giving a different public key for @{username}{" "}
            than the one this device saved when you first connected.
            PrivateChat has no key rotation, so this should not happen in
            normal use. It can mean someone is trying to read this
            conversation. Nothing is sent or decrypted here until you decide.
          </p>
          {crypto?.safetyNumber && (
            <>
              <p className="mt-2 text-xs text-faint">
                Safety number with the new key. Ask @{username} over another
                channel (a call, in person) to read theirs. Accept only if the
                two match.
              </p>
              <p className="identifier mt-1 break-words text-sm leading-relaxed tracking-wide text-danger">
                {crypto.safetyNumber}
              </p>
            </>
          )}
          <ConfirmDialog
            danger
            title={`Trust the new key for @${username}?`}
            description="Do this only if you compared the safety number with them over another channel and the two matched."
            confirmLabel="Trust new key"
            onConfirm={onAcceptKey}
            trigger={
              <button className="btn-ghost mt-3 rounded-md px-3 py-1.5 text-xs">
                Accept new key
              </button>
            }
          />
        </div>
      )}

      {panelMounted && status === "ready" && (
        // Slides out of the bottom of the row, and back into it on close.
        <div
          data-verify-drawer={open ? "open" : "closed"}
          className={`grid transition-[grid-template-rows,opacity,transform] duration-[350ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none ${
            open ? "grid-rows-[1fr] translate-y-0 opacity-100" : "pointer-events-none grid-rows-[0fr] -translate-y-2 opacity-0"
          }`}
        >
          <div className="min-h-0 overflow-hidden">
            <div className="pt-3">
              <VerificationPanel
                conversationId={conversationId}
                selfUserId={selfUserId}
                peerUserId={userId}
                peerName={name}
                v={verification}
                onClose={hidePanel}
              />
            </div>
          </div>
        </div>
      )}
    </li>
  );
}

function ShieldGlyph({ color }: { color: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      className="h-2.5 w-2.5 shrink-0"
      fill="none"
      stroke={color}
      strokeWidth={2.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M12 2 4 5v6c0 5 3.5 8.5 8 11 4.5-2.5 8-6 8-11V5l-8-3Z" />
      <path d="m9 12 2 2 4-4" />
    </svg>
  );
}

function Empty({ children }: { children: React.ReactNode }) {
  return (
    <p className="rounded-lg border border-dashed border-border-soft px-3 py-4 text-sm text-faint">
      {children}
    </p>
  );
}
