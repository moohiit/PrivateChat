"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  ArrowLeft,
  Ban,
  Cake,
  MessageCircle,
  ShieldAlert,
  ShieldCheck,
  UserPlus,
} from "lucide-react";
import Avatar from "@/components/Avatar";
import { AvatarMorph } from "@/components/PageTransition";
import ConfirmDialog from "@/components/ui/ConfirmDialog";
import PeerCard from "@/components/PeerCard";
import { useLobby } from "@/lib/client/lobby";
import { isProfileMissing, reloadProfile, useProfile } from "@/lib/client/profile";
import { openChat } from "@/lib/client/chat-route";
import { goBack } from "@/lib/client/nav";
import { GENDER_LABELS, formatDob } from "@/lib/profile-fields";

/**
 * Someone else's profile: their picture, names and (if they show them)
 * birthday and gender, a way to chat, and at the bottom the safety number to
 * verify their key. Opened from their picture card or their name.
 */
export default function PeerProfilePage({ userId }: { userId: string }) {
  const router = useRouter();
  const profile = useProfile(userId);
  // "Prefer not to describe" is not a description: no tag for it.
  const shownGender = profile?.gender && profile.gender !== "undisclosed" ? profile.gender : null;
  const {
    conversations,
    convoCrypto,
    online,
    blocked,
    sentTo,
    sendRequest,
    setBlocked,
    acceptKeyChange,
  } = useLobby();
  const convo = conversations.find((c) => c.peer.userId === userId);
  const crypto = convo ? convoCrypto[convo.conversationId] : undefined;
  const ready = crypto?.status === "ready";
  const isBlocked = blocked.some((u) => u.userId === userId);
  const isOnline = online.some((u) => u.userId === userId);
  const username = convo?.peer.username || profile?.username || "";
  const name = profile?.displayName || username;
  const verifyRef = useRef<HTMLElement>(null);
  const [cardOpen, setCardOpen] = useState(false);

  // Their details may have changed since the picture was cached.
  useEffect(() => {
    void reloadProfile(userId);
  }, [userId]);

  // Opened with #verify (the Verify button): glide down to the safety number.
  const canVerify = !!crypto?.safetyNumber;
  useEffect(() => {
    if (window.location.hash !== "#verify" || !canVerify) return;
    const t = window.setTimeout(() => {
      const el = verifyRef.current;
      if (!el) return;
      el.scrollIntoView({ behavior: "smooth", block: "center" });
      el.classList.remove("verify-flash");
      void el.offsetWidth;
      el.classList.add("verify-flash");
    }, 450);
    return () => window.clearTimeout(t);
  }, [canVerify]);

  if (!profile && isProfileMissing(userId)) {
    return (
      <Shell onBack={() => goBack(router, "/")}>
        <section className="surface p-8 text-center">
          <h2 className="text-base font-semibold">Account not found</h2>
          <p className="mt-1 text-sm text-faint">It may have been deleted.</p>
        </section>
      </Shell>
    );
  }

  return (
    <Shell onBack={() => goBack(router, "/")}>
      <section className="surface flex flex-col items-center px-5 pb-6 pt-8 text-center">
        <span className="relative">
          <button
            type="button"
            onClick={() => setCardOpen(true)}
            aria-label={`See ${name}'s picture`}
            className="rounded-full transition-transform duration-200 hover:scale-[1.03] active:scale-95"
          >
            <AvatarMorph userId={userId}>
              <Avatar name={name || "?"} avatar={profile?.avatar} size={112} />
            </AvatarMorph>
          </button>
          {isOnline && (
            <span className="dot dot-live absolute bottom-1.5 right-1.5 h-4 w-4 rounded-full border-[3px] border-bg-elevated bg-accent" />
          )}
        </span>
        <h2 className="mt-4 text-xl font-semibold tracking-tight">{name || " "}</h2>
        {username && (
          <p className="identifier text-sm text-faint">
            @{username} · {isOnline ? "online" : "offline"}
          </p>
        )}

        <div className="mt-5 flex flex-wrap justify-center gap-2">
          {isBlocked ? (
            <button
              onClick={() => setBlocked(userId, false)}
              className="btn-ghost inline-flex items-center gap-2 rounded-[0.625rem] px-4 py-2 text-sm"
            >
              <Ban className="h-4 w-4" aria-hidden />
              Unblock
            </button>
          ) : convo ? (
            <button
              onClick={() => openChat(router, convo.conversationId)}
              disabled={!ready}
              className="btn-accent inline-flex items-center gap-2 rounded-[0.625rem] px-5 py-2 text-sm font-semibold disabled:opacity-50"
            >
              <MessageCircle className="h-4 w-4" aria-hidden />
              Chat
            </button>
          ) : sentTo.includes(userId) ? (
            <span className="rounded-[0.625rem] bg-surface-strong px-4 py-2 text-sm text-faint">
              Request sent
            </span>
          ) : (
            profile && (
              <button
                onClick={() => sendRequest(userId)}
                className="btn-accent inline-flex items-center gap-2 rounded-[0.625rem] px-5 py-2 text-sm font-semibold"
              >
                <UserPlus className="h-4 w-4" aria-hidden />
                Send request
              </button>
            )
          )}
        </div>
      </section>

      {!profile ? (
        <section className="surface p-4 text-sm text-faint sm:p-5">Loading…</section>
      ) : (
        (profile.about || profile.dob || shownGender) && (
          <section className="surface p-4 sm:p-5">
            <h3 className="mb-3 text-sm font-medium tracking-tight">About</h3>
            {profile.about && (
              <p className="whitespace-pre-line break-words text-sm leading-relaxed">{profile.about}</p>
            )}
            {profile.dob && (
              <p className={`flex items-center gap-2 text-sm ${profile.about ? "mt-3" : ""}`}>
                <Cake className="h-4 w-4 shrink-0 text-muted" aria-hidden />
                <span className="text-muted">Birthday</span>
                <span>{formatDob(profile.dob)}</span>
              </p>
            )}
            {shownGender && (
              <span
                data-testid="gender-tag"
                className={`inline-flex items-center rounded-full border border-border-soft bg-inset px-3 py-1 text-xs font-medium ${
                  profile.about || profile.dob ? "mt-3" : ""
                }`}
              >
                {GENDER_LABELS[shownGender]}
              </span>
            )}
          </section>
        )
      )}

      {username && (
        <PeerCard
          userId={userId}
          username={username}
          open={cardOpen}
          onOpenChange={setCardOpen}
          onProfilePage
        />
      )}

      {convo && (
        <section
          id="verify"
          ref={verifyRef}
          className="surface scroll-mt-24 p-4 sm:p-5"
        >
          <h3 className="flex items-center gap-2 text-sm font-medium tracking-tight">
            {crypto?.status === "key-changed" ? (
              <ShieldAlert className="h-4 w-4 text-danger" aria-hidden />
            ) : (
              <ShieldCheck className="h-4 w-4 text-accent" aria-hidden />
            )}
            Verify safety number
          </h3>
          {crypto?.safetyNumber ? (
            <>
              <p className="mt-2 text-xs leading-relaxed text-faint">
                {crypto.status === "key-changed"
                  ? `The key for @${username} has changed. This is the number with the new key. Accept it only if @${username} reads you the same number over another channel.`
                  : `Compare this number with @${username} over another channel (a call, in person). If you both see the same number, no one swapped your keys. It says nothing about a compromised device.`}
              </p>
              <p
                className={`identifier mt-3 break-words rounded-xl border border-border-soft bg-inset p-3 text-base leading-relaxed tracking-wide ${
                  crypto.status === "key-changed" ? "text-danger" : "text-accent"
                }`}
              >
                {crypto.safetyNumber}
              </p>
              {crypto.status === "key-changed" && (
                <ConfirmDialog
                  danger
                  title={`Trust the new key for @${username}?`}
                  description="Do this only if you compared the safety number with them over another channel and the two matched."
                  confirmLabel="Trust new key"
                  onConfirm={() => acceptKeyChange(convo.conversationId)}
                  trigger={
                    <button className="btn-ghost mt-3 rounded-md px-3 py-1.5 text-xs">
                      Accept new key
                    </button>
                  }
                />
              )}
            </>
          ) : (
            <p className="mt-2 text-xs text-faint">The safety number appears once the chat key is ready.</p>
          )}
        </section>
      )}
    </Shell>
  );
}

function Shell({ onBack, children }: { onBack: () => void; children: React.ReactNode }) {
  return (
    <div className="flex w-full flex-col gap-4">
      <div className="flex items-center gap-2">
        <button
          onClick={onBack}
          aria-label="Back"
          className="grid h-9 w-9 place-items-center rounded-lg text-faint hover:bg-surface-strong hover:text-foreground"
        >
          <ArrowLeft className="h-[1.1rem] w-[1.1rem]" aria-hidden />
        </button>
        <h1 className="text-xl font-semibold tracking-tight sm:text-2xl">Profile</h1>
      </div>
      {children}
    </div>
  );
}
