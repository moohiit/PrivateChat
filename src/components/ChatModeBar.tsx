"use client";

import { useState } from "react";
import { AlertDialog } from "radix-ui";
import { Archive } from "lucide-react";
import type { ModeState } from "@/lib/protocol";

/**
 * Banners under the chat header about the chat's mode, shown only when there
 * is something to answer or know. The mode itself shows in the header, and
 * the actions (Go Secure, Save history, Clear history) are in the chat menu.
 *
 * Normal: history is kept (as ciphertext the server cannot read). Either
 * person can switch to Secure at once and chooses whether the saved history is
 * cleared for both or kept.
 * Secure: nothing new is stored. "Save history" asks the other person to switch
 * to Normal; they see a banner with Accept and Decline.
 */
export default function ChatModeBanners({
  mode,
  selfUserId,
  peerName,
  disabled,
  onCancelRequest,
  onAnswer,
  onDismissDecline,
}: {
  mode: ModeState;
  selfUserId: string;
  peerName: string;
  disabled: boolean;
  onCancelRequest: () => void;
  onAnswer: (accept: boolean) => void;
  onDismissDecline: () => void;
}) {
  const askedByMe = mode.request?.from === selfUserId;
  const askedByPeer = !!mode.request && !askedByMe;
  const declinedForMe = !!mode.declined && mode.declined.by !== selfUserId && !mode.request;

  return (
    <>
      {askedByMe && (
        <div className="banner-in flex items-center justify-between gap-2 border-b border-border-soft bg-surface-strong/40 px-4 py-2">
          <p className="min-w-0 text-xs text-muted">
            Waiting for <span className="font-semibold text-foreground">{peerName}</span> to accept saving this
            chat&apos;s history.
          </p>
          <button
            onClick={onCancelRequest}
            disabled={disabled}
            className="btn-ghost shrink-0 rounded-md px-2.5 py-1 text-xs disabled:opacity-40"
          >
            Cancel
          </button>
        </div>
      )}

      {askedByPeer && (
        <div
          role="alert"
          className="banner-in flex flex-wrap items-center justify-between gap-2 border-b border-accent/30 bg-accent/10 px-4 py-2.5"
        >
          <p className="min-w-0 text-xs leading-relaxed text-foreground">
            <span className="font-semibold">{peerName}</span> wants to save this chat&apos;s history.
            Saved messages stay end-to-end encrypted; the chat switches to Normal.
          </p>
          <span className="flex shrink-0 gap-2">
            <button
              onClick={() => onAnswer(false)}
              disabled={disabled}
              className="btn-ghost rounded-md px-3 py-1 text-xs disabled:opacity-40"
            >
              Decline
            </button>
            <button
              onClick={() => onAnswer(true)}
              disabled={disabled}
              className="btn-accent rounded-md px-3 py-1 text-xs font-semibold disabled:opacity-40"
            >
              Accept
            </button>
          </span>
        </div>
      )}

      {declinedForMe && (
        <button
          onClick={onDismissDecline}
          className="banner-in border-b border-border-soft bg-surface-strong/40 px-4 py-1.5 text-left text-xs text-muted"
        >
          {peerName} declined saving this chat&apos;s history. It stays Secure. — dismiss
        </button>
      )}
    </>
  );
}

/**
 * Normal -> Secure, with the choice of clearing or keeping what is saved.
 * Opened from the chat menu.
 */
export function GoSecureDialog({
  open,
  onOpenChange,
  peerName,
  onChoose,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  peerName: string;
  onChoose: (clear: boolean) => void;
}) {
  const [clear, setClear] = useState(true);
  // Each opening starts from "clear it".
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setClear(true);
  }
  return (
    <AlertDialog.Root open={open} onOpenChange={onOpenChange}>
      <AlertDialog.Portal>
        <AlertDialog.Overlay className="dialog-overlay fixed inset-0 z-50 bg-black/65 backdrop-blur-sm" />
        <AlertDialog.Content className="dialog-content surface fixed left-1/2 top-1/2 z-50 w-[calc(100vw-2rem)] max-w-sm -translate-x-1/2 -translate-y-1/2 bg-bg-elevated p-5 shadow-2xl">
          <AlertDialog.Title className="text-base font-semibold tracking-tight">Switch to Secure?</AlertDialog.Title>
          <AlertDialog.Description className="mt-1.5 text-sm leading-relaxed text-muted">
            New messages will be relayed and not saved. Going back to Normal later needs {peerName} to accept.
            What should happen to the history saved so far?
          </AlertDialog.Description>
          <div className="mt-4 flex flex-col gap-2" role="radiogroup" aria-label="Saved history">
            <Choice
              checked={clear}
              onSelect={() => setClear(true)}
              title="Clear it for both of us"
              text="Messages, photos, voice notes and files saved so far are deleted from the server and both screens."
            />
            <Choice
              checked={!clear}
              onSelect={() => setClear(false)}
              title="Keep it, stop saving new messages"
              text="What is saved stays readable; nothing new is added."
              icon
            />
          </div>
          <div className="mt-5 flex justify-end gap-2">
            <AlertDialog.Cancel className="btn-ghost rounded-lg px-4 py-2 text-sm font-medium">Cancel</AlertDialog.Cancel>
            <AlertDialog.Action
              onClick={() => onChoose(clear)}
              className={
                clear
                  ? "rounded-lg bg-danger px-4 py-2 text-sm font-semibold text-danger-ink transition-opacity hover:opacity-90"
                  : "btn-accent rounded-lg px-4 py-2 text-sm font-semibold"
              }
            >
              {clear ? "Clear and go Secure" : "Go Secure"}
            </AlertDialog.Action>
          </div>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}

function Choice({
  checked,
  onSelect,
  title,
  text,
  icon = false,
}: {
  checked: boolean;
  onSelect: () => void;
  title: string;
  text: string;
  icon?: boolean;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={checked}
      onClick={onSelect}
      className={`flex items-start gap-3 rounded-lg border px-3 py-2.5 text-left transition-colors ${
        checked ? "border-accent/60 bg-accent/10" : "border-border-soft hover:bg-surface-strong/40"
      }`}
    >
      <span
        className={`mt-0.5 grid h-4 w-4 shrink-0 place-items-center rounded-full border ${
          checked ? "border-accent" : "border-border-strong"
        }`}
      >
        {checked && <span className="h-2 w-2 rounded-full bg-accent" />}
      </span>
      <span className="min-w-0">
        <span className="flex items-center gap-1.5 text-sm font-medium">
          {icon && <Archive className="h-3.5 w-3.5 text-faint" aria-hidden />}
          {title}
        </span>
        <span className="mt-0.5 block text-xs leading-relaxed text-muted">{text}</span>
      </span>
    </button>
  );
}
