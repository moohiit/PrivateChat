"use client";

import { Dialog } from "radix-ui";
import { useRouter } from "next/navigation";
import { MessageCircle, ShieldCheck, UserRound, X } from "lucide-react";
import Avatar from "@/components/Avatar";
import { useLobby } from "@/lib/client/lobby";
import { useProfile } from "@/lib/client/profile";
import { openChat } from "@/lib/client/chat-route";
import { goForward } from "@/lib/client/nav";

export function profileHref(userId: string, verify = false): string {
  return `/u/${encodeURIComponent(userId)}${verify ? "#verify" : ""}`;
}

/**
 * Someone's picture, big, in a card that pops up with a little bounce. Under
 * it: Chat (to the conversation, or back to it when already there), Profile
 * (their full profile page) and Verify (the safety number at the bottom of
 * that page).
 */
export default function PeerCard({
  userId,
  username,
  open,
  onOpenChange,
  inChat = false,
  onProfilePage = false,
}: {
  userId: string;
  username: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Opened from the chat itself: Chat just closes the card. */
  inChat?: boolean;
  /** Opened from their profile page: Profile just closes the card. */
  onProfilePage?: boolean;
}) {
  const router = useRouter();
  const profile = useProfile(userId);
  const { conversations, convoCrypto, online, blocked } = useLobby();
  const convo = conversations.find((c) => c.peer.userId === userId);
  const ready = !!convo && convoCrypto[convo.conversationId]?.status === "ready";
  const isBlocked = blocked.some((u) => u.userId === userId);
  const isOnline = online.some((u) => u.userId === userId);
  const name = profile?.displayName || username;

  const close = () => onOpenChange(false);
  const chat = () => {
    close();
    if (!inChat && convo) openChat(router, convo.conversationId);
  };
  const go = (verify: boolean) => {
    close();
    goForward(router, profileHref(userId, verify));
  };

  return (
    <PictureCard
      open={open}
      onOpenChange={onOpenChange}
      name={name}
      avatar={profile?.avatar}
      subtitle={`@${username}`}
      online={isOnline}
    >
      <CardAction
        label="Chat"
        onClick={chat}
        disabled={!ready || isBlocked}
        icon={<MessageCircle className="h-5 w-5" aria-hidden />}
      />
      <CardAction
        label="Profile"
        onClick={() => (onProfilePage ? close() : go(false))}
        icon={<UserRound className="h-5 w-5" aria-hidden />}
      />
      <CardAction
        label="Verify"
        onClick={() => go(true)}
        disabled={!convo}
        icon={<ShieldCheck className="h-5 w-5" aria-hidden />}
      />
    </PictureCard>
  );
}

/**
 * The big-picture card itself: the picture with the name over it, and a row
 * of actions under it. It pops up with a bounce (globals.css, .peer-card).
 */
export function PictureCard({
  open,
  onOpenChange,
  name,
  avatar,
  subtitle,
  online = false,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  name: string;
  avatar?: string | null;
  subtitle?: string;
  online?: boolean;
  children: React.ReactNode;
}) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay fixed inset-0 z-50 bg-black/55 backdrop-blur-sm" />
        <Dialog.Content
          aria-describedby={undefined}
          className="peer-card fixed left-1/2 top-1/2 z-50 w-[min(19rem,calc(100vw-2.5rem))] -translate-x-1/2 -translate-y-1/2 overflow-hidden rounded-3xl border border-border-strong bg-bg-elevated shadow-[0_30px_80px_-20px_rgba(0,0,0,0.6)]"
        >
          <div className="relative aspect-square w-full overflow-hidden">
            <div className="peer-card-photo absolute inset-0 [&>*]:!h-full [&>*]:!w-full">
              <Avatar name={name} avatar={avatar} size={304} square />
            </div>
            <div className="pointer-events-none absolute inset-x-0 bottom-0 h-2/5 bg-gradient-to-t from-black/70 to-transparent" />
            <div className="absolute inset-x-0 bottom-0 px-4 pb-3 text-white">
              <Dialog.Title className="flex items-center gap-2 truncate text-lg font-semibold drop-shadow">
                <span className="truncate">{name}</span>
                {online && (
                  <span className="dot dot-live h-2 w-2 shrink-0 rounded-full bg-accent" aria-label="online" />
                )}
              </Dialog.Title>
              {subtitle && <p className="identifier truncate text-xs text-white/80">{subtitle}</p>}
            </div>
            <Dialog.Close
              aria-label="Close"
              className="absolute right-2.5 top-2.5 grid h-8 w-8 place-items-center rounded-full bg-black/35 text-white backdrop-blur transition hover:bg-black/55"
            >
              <X className="h-4 w-4" aria-hidden />
            </Dialog.Close>
          </div>

          <div className="peer-card-actions flex divide-x divide-border-soft border-t border-border-soft [&>*]:flex-1">
            {children}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function CardAction({
  label,
  icon,
  onClick,
  disabled,
  danger = false,
}: {
  label: string;
  icon: React.ReactNode;
  onClick: () => void;
  disabled?: boolean;
  danger?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      className={`group flex flex-col items-center gap-1 py-3 transition-colors disabled:pointer-events-none disabled:opacity-35 ${
        danger ? "text-danger hover:bg-danger/10" : "text-accent hover:bg-surface-strong"
      }`}
    >
      <span className="transition-transform duration-200 group-hover:scale-110 group-active:scale-95">{icon}</span>
      <span className="text-[0.7rem] font-medium text-muted">{label}</span>
    </button>
  );
}
