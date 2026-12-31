"use client";

import { Dialog } from "radix-ui";
import { BellOff, Cake, History, ShieldCheck, Timer, UserRound, X } from "lucide-react";
import Avatar from "@/components/Avatar";
import { useLobby } from "@/lib/client/lobby";
import { useProfile } from "@/lib/client/profile";
import { formatTimer as formatDuration } from "@/lib/duration";
import { GENDER_LABELS, formatDob } from "@/lib/profile-fields";

/** "View @username": who this is, and how this chat is set up. */
export default function ContactSheet({
  open,
  onOpenChange,
  conversationId,
  userId,
  username,
  online,
  mode,
  ttl,
  muted,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  conversationId: string;
  userId: string;
  username: string;
  online: boolean;
  mode: "normal" | "secure";
  ttl: number;
  muted: boolean;
}) {
  const profile = useProfile(userId);
  const { convoCrypto } = useLobby();
  const safety = convoCrypto[conversationId]?.safetyNumber;
  const name = profile?.displayName || username;

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay fixed inset-0 z-50 bg-black/65 backdrop-blur-sm" />
        <Dialog.Content className="dialog-content surface fixed left-1/2 top-1/2 z-50 max-h-[calc(100dvh-2rem)] w-[calc(100vw-2rem)] max-w-sm -translate-x-1/2 -translate-y-1/2 overflow-y-auto bg-bg-elevated p-6 shadow-2xl">
          <Dialog.Close
            aria-label="Close"
            className="absolute right-3 top-3 grid h-8 w-8 place-items-center rounded-lg text-faint hover:bg-surface-strong hover:text-foreground"
          >
            <X className="h-4 w-4" aria-hidden />
          </Dialog.Close>

          <div className="flex flex-col items-center text-center">
            <span className="relative">
              <Avatar name={name} avatar={profile?.avatar} size={84} />
              {online && (
                <span className="dot dot-live absolute bottom-1 right-1 h-3.5 w-3.5 rounded-full border-2 border-bg-elevated bg-accent" />
              )}
            </span>
            <Dialog.Title className="mt-3 text-lg font-semibold tracking-tight">{name}</Dialog.Title>
            <Dialog.Description className="identifier text-sm text-faint">
              @{username} · {online ? "online" : "offline"}
            </Dialog.Description>
          </div>

          {(profile?.dob || profile?.gender) && (
            <ul className="mt-5 flex flex-col divide-y divide-border-soft rounded-xl border border-border-soft text-sm">
              {profile.dob && (
                <Row icon={<Cake className="h-4 w-4 text-muted" />} label="Birthday" value={formatDob(profile.dob)} />
              )}
              {profile.gender && (
                <Row icon={<UserRound className="h-4 w-4 text-muted" />} label="Gender" value={GENDER_LABELS[profile.gender]} />
              )}
            </ul>
          )}

          <ul className="mt-5 flex flex-col divide-y divide-border-soft rounded-xl border border-border-soft text-sm">
            <Row
              icon={mode === "normal" ? <History className="h-4 w-4 text-accent" /> : <ShieldCheck className="h-4 w-4 text-secondary" />}
              label={mode === "normal" ? "Normal chat" : "Secure chat"}
              value={mode === "normal" ? "History kept, encrypted" : "Nothing new saved"}
            />
            <Row
              icon={<Timer className="h-4 w-4 text-muted" />}
              label="Disappearing"
              value={ttl > 0 ? `${formatDuration(ttl)} after seen` : "Off"}
            />
            {muted && (
              <Row icon={<BellOff className="h-4 w-4 text-muted" />} label="Notifications" value="Muted on this device" />
            )}
          </ul>

          {safety && (
            <div className="mt-4 rounded-xl border border-border-soft bg-inset p-3">
              <p className="text-xs leading-relaxed text-faint">
                Safety number. Compare it with @{username} over another channel; if both match, no one swapped your keys.
              </p>
              <p className="identifier mt-1.5 break-words text-sm leading-relaxed tracking-wide text-accent">{safety}</p>
            </div>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function Row({ icon, label, value }: { icon: React.ReactNode; label: string; value: string }) {
  return (
    <li className="flex items-center gap-3 px-3 py-2.5">
      <span aria-hidden>{icon}</span>
      <span className="flex-1">{label}</span>
      <span className="text-xs text-faint">{value}</span>
    </li>
  );
}
