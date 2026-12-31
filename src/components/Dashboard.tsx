"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import {
  useLobby,
  type ConnStatus,
  type ConvActivity,
} from "@/lib/client/lobby";
import Avatar from "@/components/Avatar";
import ConfirmDialog from "@/components/ui/ConfirmDialog";
import SecurityCard, { useRecoveryStatus } from "@/components/SecurityCard";
import { useProfile } from "@/lib/client/profile";
import { openChat } from "@/lib/client/chat-route";
import type { Conversation, PreviewKind, SaveRequestState } from "@/lib/protocol";

/** The home page for a signed-in user. Needs the LobbyProvider above it. */
export default function Dashboard({ selfUsername }: { selfUsername: string }) {
  const { status, error, clearError, selfUserId } = useLobby();
  const router = useRouter();
  // Each conversation opens on its own page.
  const open = (c: Conversation) => openChat(router, c.conversationId);
  const recovery = useRecoveryStatus();
  const security = (
    <SecurityCard
      userId={selfUserId}
      username={selfUsername}
      status={recovery.status}
      onChanged={recovery.refresh}
    />
  );
  const missingRecovery = recovery.status?.enabled === false;

  // Errors from the lobby (a refused request, a declined one) show as a
  // notice at the top of the screen, then are cleared.
  useEffect(() => {
    if (!error) return;
    toast.error(error);
    clearError();
  }, [error, clearError]);

  return (
    <div className="flex w-full flex-col gap-4">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold tracking-tight sm:text-2xl">
          Your channels
        </h1>
        <StatusBadge status={status} />
      </div>

      {missingRecovery && security}
      <VisibilityCard />
      <NewChatCard />
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <RequestsCard />
        <OnlineCard onOpen={open} />
      </div>
      <ConversationsCard onOpen={open} />
      <BlockedCard />
      {!missingRecovery && security}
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

function VisibilityCard() {
  const { visible, setVisibility } = useLobby();
  return (
    <section className="surface flex items-center justify-between gap-4 p-4 sm:p-5">
      <div className="min-w-0">
        <h2 className="text-sm font-medium tracking-tight">
          Discoverable in “Online now”
        </h2>
        <p className="mt-0.5 text-xs text-faint">
          {visible
            ? "You appear in others' online list — anyone can send you a request."
            : "You're hidden. Only people who know your exact username can reach you."}
        </p>
      </div>
      <button
        role="switch"
        aria-checked={visible}
        aria-label="Toggle public discoverability"
        onClick={() => setVisibility(!visible)}
        className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors ${
          visible ? "bg-accent-fill" : "bg-surface-strong"
        }`}
      >
        <span
          className={`inline-block h-5 w-5 transform rounded-full bg-bg transition-transform ${
            visible ? "translate-x-5" : "translate-x-0.5"
          }`}
        />
      </button>
    </section>
  );
}

function NewChatCard() {
  const { requestByUsername } = useLobby();
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    const res = await requestByUsername(value);
    setBusy(false);
    if (res.ok) {
      setMsg({ ok: true, text: `Request sent to @${value.replace(/^@/, "")}.` });
      setValue("");
    } else {
      setMsg({ ok: false, text: res.error ?? "Could not send request." });
    }
  }

  return (
    <Card title="Start a private chat">
      <form onSubmit={submit} className="flex flex-col gap-3 sm:flex-row">
        <div className="relative flex-1">
          <span className="identifier pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-faint">
            @
          </span>
          <input
            value={value}
            onChange={(e) => setValue(e.target.value)}
            placeholder="username"
            autoCapitalize="none"
            spellCheck={false}
            className="field identifier w-full py-2.5 pl-7 pr-3 text-base text-foreground sm:text-sm"
          />
        </div>
        <button
          type="submit"
          disabled={busy || !value.trim()}
          className="btn-accent rounded-[0.625rem] px-4 py-2.5 text-sm font-semibold"
        >
          {busy ? "Sending…" : "Send request"}
        </button>
      </form>
      {msg && (
        <p
          className={`mt-3 text-sm ${msg.ok ? "text-accent" : "text-danger"}`}
        >
          {msg.text}
        </p>
      )}
      <p className="mt-3 text-xs text-faint">
        They&apos;ll get a request to accept before any messages can be exchanged.
      </p>
    </Card>
  );
}

function RequestsCard() {
  const { incoming, accept, reject, setBlocked } = useLobby();
  return (
    <Card title="Incoming requests" count={incoming.length}>
      {incoming.length === 0 ? (
        <Empty>No pending requests.</Empty>
      ) : (
        <ul className="flex flex-col gap-2">
          {incoming.map((u) => (
            <li
              key={u.userId}
              className="flex items-center justify-between gap-2 rounded-lg bg-surface-strong px-3 py-2.5"
            >
              <span className="identifier truncate text-sm">@{u.username}</span>
              <span className="flex shrink-0 gap-2">
                <button
                  onClick={() => accept(u.userId)}
                  className="btn-accent rounded-md px-3 py-1.5 text-xs font-semibold"
                >
                  Accept
                </button>
                <button
                  onClick={() => reject(u.userId)}
                  className="btn-ghost rounded-md px-3 py-1.5 text-xs"
                >
                  Decline
                </button>
                <button
                  onClick={() => setBlocked(u.userId, true)}
                  title="Decline and stop this person from sending requests"
                  className="rounded-md px-2 py-1.5 text-xs text-faint hover:bg-danger/10 hover:text-danger"
                >
                  Block
                </button>
              </span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

/** People I blocked, with Unblock. Hidden while the list is empty. */
function BlockedCard() {
  const { blocked, setBlocked } = useLobby();
  if (blocked.length === 0) return null;
  return (
    <Card title="Blocked" count={blocked.length}>
      <ul className="flex flex-col gap-2">
        {blocked.map((u) => (
          <li
            key={u.userId}
            className="flex items-center justify-between gap-2 rounded-lg bg-surface-strong px-3 py-2.5"
          >
            <span className="identifier truncate text-sm">{u.username ? `@${u.username}` : "Someone"}</span>
            <button
              onClick={() => setBlocked(u.userId, false)}
              className="btn-ghost rounded-md px-3 py-1.5 text-xs"
            >
              Unblock
            </button>
          </li>
        ))}
      </ul>
    </Card>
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
                className="flex items-center justify-between gap-2 rounded-lg bg-surface-strong px-3 py-2.5"
              >
                <OnlinePeer userId={u.userId} username={u.username} />
                {convo ? (
                  <button
                    onClick={() => onOpen(convo)}
                    disabled={
                      convoCrypto[convo.conversationId]?.status !== "ready"
                    }
                    className="btn-accent rounded-md px-3 py-1.5 text-xs font-semibold disabled:opacity-50"
                  >
                    {convoCrypto[convo.conversationId]?.status === "ready"
                      ? "Open"
                      : "…"}
                  </button>
                ) : sentTo.includes(u.userId) ? (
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
  const totalUnread = Object.values(activity).reduce(
    (n, a) => n + (a?.unread ?? 0),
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
              userId={c.peer.userId}
              username={c.peer.username}
              crypto={convoCrypto[c.conversationId]}
              online={onlineIds.has(c.peer.userId)}
              activity={activity[c.conversationId]}
              saveRequest={saveRequests[c.conversationId]}
              blocked={blockedIds.has(c.peer.userId)}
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
function previewLine(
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

function ConversationRow({
  userId,
  username,
  crypto,
  online,
  activity,
  saveRequest,
  blocked = false,
  selfUserId,
  onOpen,
  onAcceptKey,
}: {
  userId: string;
  username: string;
  crypto?: { status: string; safetyNumber?: string };
  online: boolean;
  activity?: ConvActivity;
  saveRequest?: SaveRequestState;
  blocked?: boolean;
  selfUserId: string;
  onOpen: () => void;
  onAcceptKey: () => void;
}) {
  const [open, setOpen] = useState(false);
  const profile = useProfile(userId);
  const name = profile?.displayName || username;
  const status = crypto?.status ?? "deriving";
  const badge = CRYPTO_LABEL[status] ?? CRYPTO_LABEL.deriving;
  const unread = activity?.unread ?? 0;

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
      <div className="flex items-center justify-between gap-3">
        <span className="flex min-w-0 flex-1 items-center gap-2.5">
          <span className="relative shrink-0">
            <Avatar name={name} avatar={profile?.avatar} size={38} />
            <span
              className="absolute -bottom-0.5 -right-0.5 grid h-4 w-4 place-items-center rounded-full bg-surface-strong"
              title={badge.text}
            >
              <ShieldGlyph color={badge.color} />
            </span>
          </span>
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-2">
              <span
                className={`truncate text-sm ${unread > 0 ? "font-semibold" : ""}`}
              >
                {name}
              </span>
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
        <span className="flex shrink-0 items-center gap-2">
          {unread > 0 && (
            <span
              aria-label={`${unread} unread`}
              className="grid h-5 min-w-5 place-items-center rounded-full bg-accent-fill px-1.5 text-[0.65rem] font-semibold text-accent-ink"
            >
              {unread > 99 ? "99+" : unread}
            </span>
          )}
          {status === "ready" && crypto?.safetyNumber && (
            <button
              onClick={() => setOpen((v) => !v)}
              className="btn-ghost rounded-md px-2 py-1 text-xs"
            >
              {open ? "Hide" : "Verify"}
            </button>
          )}
          <button
            onClick={onOpen}
            disabled={status !== "ready"}
            className="btn-accent rounded-md px-3 py-1 text-xs font-semibold disabled:opacity-50"
          >
            Open
          </button>
        </span>
      </div>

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

      {open && status === "ready" && crypto?.safetyNumber && (
        <div className="mt-3 rounded-lg border border-border-soft bg-inset p-3">
          <p className="mb-2 text-xs leading-relaxed text-faint">
            Compare this number with @{username} over another channel (a call,
            in person). It is computed on this device from your own key and the
            key saved for @{username}. If you both see the same number, the
            server did not swap either key. It says nothing about a
            compromised device.
          </p>
          <p className="identifier break-words text-sm leading-relaxed tracking-wide text-accent">
            {crypto.safetyNumber}
          </p>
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
