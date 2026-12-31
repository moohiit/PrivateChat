"use client";

import { useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { Popover } from "radix-ui";
import { Bell, ShieldAlert } from "lucide-react";
import Avatar from "@/components/Avatar";
import { useRecoveryStatus } from "@/components/SecurityCard";
import { useLobby } from "@/lib/client/lobby";
import { openChat } from "@/lib/client/chat-route";
import { previewLine } from "@/lib/client/preview-line";
import { useProfile } from "@/lib/client/profile";
import { useChatPrefs } from "@/lib/client/chat-prefs";

/**
 * Header bell: incoming chat requests (accept, decline or block right here),
 * conversations with new messages (except muted ones), requests to save a Secure chat's history,
 * and a reminder when the account has no recovery code.
 */
export default function NotificationBell() {
  const {
    incoming,
    accept,
    reject,
    setBlocked,
    conversations,
    activity,
    saveRequests,
    blocked,
    selfUserId,
  } = useLobby();
  const { status: recovery } = useRecoveryStatus();
  const router = useRouter();
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const { muted } = useChatPrefs();

  // The chat on screen is being read: its messages are not news.
  const current = pathname.startsWith("/chat/")
    ? decodeURIComponent(pathname.slice("/chat/".length))
    : null;
  const blockedIds = new Set(blocked.map((u) => u.userId));
  const others = conversations.filter(
    (c) => c.conversationId !== current && !blockedIds.has(c.peer.userId),
  );
  // Muted chats keep their unread count in the list, but not here.
  const unread = others
    .filter(
      (c) =>
        !muted.includes(c.conversationId) &&
        (activity[c.conversationId]?.unread ?? 0) > 0,
    )
    .sort(
      (a, b) =>
        (activity[b.conversationId]?.lastAt ?? 0) -
        (activity[a.conversationId]?.lastAt ?? 0),
    );
  const saveAsks = others.filter(
    (c) => saveRequests[c.conversationId] === "incoming",
  );
  const needsRecovery = recovery?.enabled === false;

  const unreadMessages = unread.reduce(
    (n, c) => n + (activity[c.conversationId]?.unread ?? 0),
    0,
  );
  const count =
    incoming.length + unreadMessages + saveAsks.length + (needsRecovery ? 1 : 0);
  const empty =
    incoming.length === 0 &&
    unread.length === 0 &&
    saveAsks.length === 0 &&
    !needsRecovery;

  function go(conversationId: string) {
    setOpen(false);
    openChat(router, conversationId);
  }

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger
        aria-label={count > 0 ? `Notifications, ${count} new` : "Notifications"}
        title="Notifications"
        className="relative grid h-9 w-9 place-items-center rounded-full text-muted transition hover:bg-surface-strong hover:text-foreground data-[state=open]:bg-surface-strong data-[state=open]:text-foreground"
      >
        <Bell className="h-[1.15rem] w-[1.15rem]" aria-hidden />
        {count > 0 && (
          <span
            aria-hidden
            className="absolute -right-0.5 -top-0.5 grid h-[1.1rem] min-w-[1.1rem] place-items-center rounded-full bg-accent-fill px-1 text-[0.6rem] font-semibold leading-none text-accent-ink"
          >
            {count > 99 ? "99+" : count}
          </span>
        )}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="end"
          sideOffset={8}
          collisionPadding={12}
          className="surface z-50 flex max-h-[min(32rem,calc(100dvh-5rem))] w-[min(22rem,calc(100vw-1.5rem))] flex-col overflow-y-auto bg-bg-elevated p-2 shadow-2xl"
        >
          <p className="px-2 pb-1 pt-1.5 text-sm font-semibold tracking-tight">
            Notifications
          </p>

          {empty && (
            <p className="px-2 py-6 text-center text-sm text-faint">
              You&apos;re all caught up.
            </p>
          )}

          {incoming.length > 0 && (
            <Group title="Incoming requests">
              {incoming.map((u) => (
                <li
                  key={u.userId}
                  className="flex flex-col gap-2 rounded-lg px-2 py-2"
                >
                  <Person userId={u.userId} username={u.username}>
                    wants to chat with you
                  </Person>
                  <span className="flex gap-2 pl-11">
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
            </Group>
          )}

          {unread.length > 0 && (
            <Group title="New messages">
              {unread.map((c) => {
                const a = activity[c.conversationId];
                const n = a?.unread ?? 0;
                return (
                  <li key={c.conversationId}>
                    <button
                      onClick={() => go(c.conversationId)}
                      className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left hover:bg-surface-strong"
                    >
                      <Person userId={c.peer.userId} username={c.peer.username}>
                        {a?.preview
                          ? previewLine(a.preview, selfUserId)
                          : "New message"}
                      </Person>
                      <span className="grid h-5 min-w-5 shrink-0 place-items-center rounded-full bg-accent-fill px-1.5 text-[0.65rem] font-semibold text-accent-ink">
                        {n > 99 ? "99+" : n}
                      </span>
                    </button>
                  </li>
                );
              })}
            </Group>
          )}

          {saveAsks.length > 0 && (
            <Group title="Save history">
              {saveAsks.map((c) => (
                <li key={c.conversationId}>
                  <button
                    onClick={() => go(c.conversationId)}
                    className="flex w-full items-center rounded-lg px-2 py-2 text-left hover:bg-surface-strong"
                  >
                    <Person userId={c.peer.userId} username={c.peer.username}>
                      wants to save this chat&apos;s history · open to answer
                    </Person>
                  </button>
                </li>
              ))}
            </Group>
          )}

          {needsRecovery && (
            <Group title="Account">
              <li>
                <Link
                  href="/settings"
                  onClick={() => setOpen(false)}
                  className="flex items-center gap-2.5 rounded-lg px-2 py-2 hover:bg-surface-strong"
                >
                  <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-warn/15 text-warn">
                    <ShieldAlert className="h-4 w-4" aria-hidden />
                  </span>
                  <span className="min-w-0">
                    <span className="block text-sm">Set up a recovery code</span>
                    <span className="block text-xs text-faint">
                      Without one, a forgotten passphrase loses your chats.
                    </span>
                  </span>
                </Link>
              </li>
            </Group>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function Group({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section className="mt-1 border-t border-border-soft pt-1.5 first-of-type:border-t-0">
      <h3 className="px-2 py-1 text-[0.7rem] font-medium uppercase tracking-wider text-faint">
        {title}
      </h3>
      <ul className="flex flex-col">{children}</ul>
    </section>
  );
}

/** Avatar, name and one line about them. */
function Person({
  userId,
  username,
  children,
}: {
  userId: string;
  username: string;
  children: React.ReactNode;
}) {
  const profile = useProfile(userId);
  const name = profile?.displayName || `@${username}`;
  return (
    <span className="flex min-w-0 flex-1 items-center gap-2.5">
      <Avatar name={profile?.displayName || username} avatar={profile?.avatar} size={32} />
      <span className="min-w-0">
        <span className="block truncate text-sm">{name}</span>
        <span className="block truncate text-xs text-faint">{children}</span>
      </span>
    </span>
  );
}
