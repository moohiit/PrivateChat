"use client";

import { useRef, useState } from "react";
import { Check, Copy, KeyRound, Loader2, RefreshCw, Shield, ShieldCheck, ShieldHalf, X } from "lucide-react";
import { toast } from "sonner";
import {
  dropCode,
  formatCountdown,
  generateVerificationCode,
  heldCode,
  holdCode,
  revokeVerificationCode,
  useNow,
  validateVerificationCode,
  type ApiFailure,
  type ConversationVerificationStatus,
  type UseVerification,
} from "@/lib/client/verification";

/**
 * The header's verification icon. Its look follows the server's state only:
 * a code being generated or waiting never turns it green.
 */
export function VerificationIcon({
  status,
  className = "h-[1.15rem] w-[1.15rem]",
}: {
  status: ConversationVerificationStatus | null;
  className?: string;
}) {
  const Icon = status === "MUTUALLY_VERIFIED" ? ShieldCheck : status === "PARTIALLY_VERIFIED" ? ShieldHalf : Shield;
  // Keyed on the state so each change replays the short pop.
  return <Icon key={status ?? "none"} className={`verify-pop ${className}`} aria-hidden />;
}

export const VERIFY_TIP: Record<ConversationVerificationStatus, string> = {
  NOT_VERIFIED: "Conversation not verified",
  PARTIALLY_VERIFIED: "One participant has completed verification",
  MUTUALLY_VERIFIED: "Both participants have verified this conversation",
};

export const VERIFY_COLOR: Record<ConversationVerificationStatus, string> = {
  NOT_VERIFIED: "text-muted",
  PARTIALLY_VERIFIED: "text-warn",
  MUTUALLY_VERIFIED: "text-accent",
};

type Tab = "generate" | "validate";

/**
 * Opened from the shield on a conversation row (channels page). Generate shows a
 * six-digit code to read to the other person over a call or SMS; Validate
 * takes the code they read to you. The server checks everything.
 */
export default function VerificationPanel({
  conversationId,
  selfUserId,
  peerUserId,
  peerName,
  v,
  onClose,
  onSafetyNumber,
  className = "banner-in mt-3 rounded-lg border border-border-soft bg-inset p-3",
}: {
  conversationId: string;
  selfUserId: string;
  peerUserId: string;
  peerName: string;
  v: UseVerification;
  onClose: () => void;
  onSafetyNumber: () => void;
  className?: string;
}) {
  const data = v.data;
  const [tab, setTab] = useState<Tab | null>(() =>
    heldCode(conversationId) ? "generate" : data?.challenges.forMe ? "validate" : null,
  );
  const dir = (generator: string, verifier: string) =>
    data?.verification.directions.find((d) => d.generatorId === generator && d.verifierId === verifier);
  const iConfirmed = dir(peerUserId, selfUserId)?.status === "VERIFIED";
  const theyConfirmed = dir(selfUserId, peerUserId)?.status === "VERIFIED";

  return (
    <section
      aria-label="Verify this conversation"
      className={className}
    >
      <div className="flex flex-col gap-3">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-sm font-semibold tracking-tight">Verify this conversation</h2>
            <p className="mt-0.5 text-xs leading-relaxed text-muted">
              Confirm that you&apos;re communicating with the intended person. Generate a temporary code and share it
              through another channel, such as a phone call or SMS.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close verification"
            className="grid h-8 w-8 shrink-0 place-items-center rounded-full text-faint hover:bg-surface-strong hover:text-foreground"
          >
            <X className="h-4 w-4" aria-hidden />
          </button>
        </div>

        {data && (
          <ul className="flex flex-wrap gap-2 text-xs" aria-label="Verification status">
            <StatusPill done={iConfirmed} label={`You confirmed ${peerName}'s code`} pending={`You haven't confirmed ${peerName}'s code`} />
            <StatusPill done={theyConfirmed} label={`${peerName} confirmed your code`} pending={`${peerName} hasn't confirmed your code`} />
          </ul>
        )}

        {v.error && !data && (
          <p role="alert" className="text-xs text-danger">
            {v.error.message}{" "}
            <button type="button" onClick={() => void v.refresh()} className="underline underline-offset-2">
              Try again
            </button>
          </p>
        )}

        {data && !data.available ? (
          <p className="rounded-lg bg-inset px-3 py-2 text-xs text-muted">
            Code verification isn&apos;t set up on this server yet.
          </p>
        ) : (
          <>
            <div role="tablist" aria-label="Verification step" className="grid grid-cols-2 gap-2">
              <TabButton active={tab === "generate"} onClick={() => setTab("generate")} disabled={!data}>
                Generate
              </TabButton>
              <TabButton active={tab === "validate"} onClick={() => setTab("validate")} disabled={!data}>
                Validate
              </TabButton>
            </div>

            {tab === "generate" && data && (
              <GeneratePane
                key="generate"
                conversationId={conversationId}
                peerUserId={peerUserId}
                peerName={peerName}
                waiting={data.challenges.mine}
                v={v}
              />
            )}
            {tab === "validate" && data && (
              <ValidatePane
                key="validate"
                conversationId={conversationId}
                peerUserId={peerUserId}
                peerName={peerName}
                forMe={data.challenges.forMe}
                alreadyConfirmed={iConfirmed}
                v={v}
              />
            )}
          </>
        )}

        <p className="text-[0.7rem] leading-relaxed text-faint">
          This confirms the person who gave you the code is the person you&apos;re chatting with. It doesn&apos;t check
          the encryption keys; for that,{" "}
          <button type="button" onClick={onSafetyNumber} className="text-accent underline-offset-2 hover:underline">
            compare safety numbers
          </button>
          .
        </p>
      </div>
    </section>
  );
}

function StatusPill({ done, label, pending }: { done: boolean; label: string; pending: string }) {
  return (
    <li
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 transition-colors duration-300 ${
        done ? "border-accent/40 bg-accent/10 text-accent" : "border-border-soft text-faint"
      }`}
    >
      {done ? <Check className="h-3 w-3" aria-hidden /> : <span className="h-1.5 w-1.5 rounded-full bg-current" aria-hidden />}
      {done ? label : pending}
    </li>
  );
}

function TabButton({
  active,
  onClick,
  disabled,
  children,
}: {
  active: boolean;
  onClick: () => void;
  disabled?: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      onClick={onClick}
      disabled={disabled}
      className={`rounded-lg border px-3 py-2 text-sm font-medium transition-colors disabled:opacity-50 ${
        active
          ? "border-accent/50 bg-accent/10 text-accent"
          : "border-border-soft text-muted hover:border-border-strong hover:text-foreground"
      }`}
    >
      {children}
    </button>
  );
}

function GeneratePane({
  conversationId,
  peerUserId,
  peerName,
  waiting,
  v,
}: {
  conversationId: string;
  peerUserId: string;
  peerName: string;
  waiting: { expiresAt: string } | null;
  v: UseVerification;
}) {
  const [busy, setBusy] = useState<"generate" | "revoke" | null>(null);
  const [error, setError] = useState<ApiFailure | null>(null);
  const [, force] = useState(0);
  const h = heldCode(conversationId);
  const expiresAt = h?.expiresAt ?? (waiting ? Date.parse(waiting.expiresAt) : null);
  const now = useNow(expiresAt !== null);
  const left = expiresAt !== null ? expiresAt - now : 0;
  const live = expiresAt !== null && left > 0;

  const generate = async () => {
    setBusy("generate");
    setError(null);
    const res = await generateVerificationCode(conversationId, peerUserId);
    setBusy(null);
    if (!res.ok) return setError(res);
    holdCode(conversationId, res.challenge.code, res.challenge.expiresAt);
    force((n) => n + 1);
    void v.refresh();
  };
  const revoke = async () => {
    setBusy("revoke");
    setError(null);
    const res = await revokeVerificationCode(conversationId, peerUserId);
    setBusy(null);
    if (!res.ok && res.code !== "NO_ACTIVE_CHALLENGE") return setError(res);
    dropCode(conversationId);
    force((n) => n + 1);
    void v.refresh();
  };
  const copy = async () => {
    if (!h) return;
    try {
      await navigator.clipboard.writeText(h.code);
      toast.success("Code copied. Share it by phone or SMS, not in this chat.");
    } catch {
      toast.error("Couldn't copy. Read the code out instead.");
    }
  };

  return (
    <div role="tabpanel" aria-label="Generate" className="banner-in flex flex-col gap-3">
      {h && live ? (
        <>
          <p className="text-xs text-muted">
            Your verification code. Read it to {peerName} by phone or SMS. It&apos;s shown only here, once.
          </p>
          <div
            className="identifier flex justify-center gap-1.5 sm:gap-2"
            aria-label={`Verification code ${h.code.split("").join(" ")}`}
            data-testid="verification-code"
          >
            {h.code.split("").map((d, i) => (
              <span
                key={i}
                className="grid h-11 w-9 place-items-center rounded-lg border border-border-soft bg-inset text-xl font-semibold text-accent sm:h-12 sm:w-10"
                aria-hidden
              >
                {d}
              </span>
            ))}
          </div>
          <p className="text-center text-xs text-faint" aria-live="polite">
            Expires in <span className="identifier text-foreground">{formatCountdown(left)}</span>
          </p>
          <div className="flex flex-wrap justify-center gap-2">
            <button type="button" onClick={copy} className="btn-ghost inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs">
              <Copy className="h-3.5 w-3.5" aria-hidden /> Copy code
            </button>
            <button
              type="button"
              onClick={revoke}
              disabled={busy !== null}
              className="btn-ghost inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs text-danger disabled:opacity-50"
            >
              {busy === "revoke" ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : <X className="h-3.5 w-3.5" aria-hidden />}
              Revoke
            </button>
          </div>
        </>
      ) : !h && waiting && live ? (
        <>
          <p className="text-xs text-muted">
            You have a code waiting for {peerName} (expires in{" "}
            <span className="identifier text-foreground">{formatCountdown(left)}</span>). For your safety it isn&apos;t
            shown again after leaving this page.
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={generate}
              disabled={busy !== null}
              className="btn-accent inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-sm font-semibold disabled:opacity-50"
            >
              {busy === "generate" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <RefreshCw className="h-4 w-4" aria-hidden />}
              Replace with a new code
            </button>
            <button
              type="button"
              onClick={revoke}
              disabled={busy !== null}
              className="btn-ghost inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-sm text-danger disabled:opacity-50"
            >
              {busy === "revoke" && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}
              Revoke
            </button>
          </div>
        </>
      ) : (
        <>
          <p className="text-xs text-muted">
            {h ? "That code expired. " : ""}Generate a code, then read it to {peerName} by phone or SMS. Don&apos;t send it in
            this chat.
          </p>
          <button
            type="button"
            onClick={generate}
            disabled={busy !== null}
            className="btn-accent inline-flex items-center justify-center gap-2 self-start rounded-lg px-4 py-2 text-sm font-semibold disabled:opacity-50"
          >
            {busy === "generate" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <KeyRound className="h-4 w-4" aria-hidden />}
            {busy === "generate" ? "Generating…" : h ? "Generate a new code" : "Generate code"}
          </button>
        </>
      )}
      {error && (
        <p role="alert" className="text-xs text-danger">
          {error.message}
        </p>
      )}
    </div>
  );
}

const EMPTY = ["", "", "", "", "", ""];

function ValidatePane({
  conversationId,
  peerUserId,
  peerName,
  forMe,
  alreadyConfirmed,
  v,
}: {
  conversationId: string;
  peerUserId: string;
  peerName: string;
  forMe: { expiresAt: string } | null;
  alreadyConfirmed: boolean;
  v: UseVerification;
}) {
  const [digits, setDigits] = useState<string[]>(EMPTY);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiFailure | null>(null);
  const [success, setSuccess] = useState(false);
  const boxes = useRef<(HTMLInputElement | null)[]>([]);
  const expiresAt = forMe ? Date.parse(forMe.expiresAt) : null;
  const now = useNow(expiresAt !== null);
  const code = digits.join("");
  const complete = /^\d{6}$/.test(code);

  const focus = (i: number) => boxes.current[Math.max(0, Math.min(5, i))]?.focus();
  const fill = (from: number, text: string) => {
    const only = text.replace(/\D/g, "").slice(0, 6 - from);
    if (!only) return;
    setDigits((d) => {
      const next = [...d];
      for (let k = 0; k < only.length; k++) next[from + k] = only[k]!;
      return next;
    });
    setError(null);
    setSuccess(false);
    focus(from + only.length);
  };

  const submit = async () => {
    if (!complete || busy) return;
    setBusy(true);
    setError(null);
    const res = await validateVerificationCode(conversationId, peerUserId, code);
    setBusy(false);
    if (!res.ok) {
      setError(res);
      // A definite "wrong / dead code": clear it. Network trouble: keep it.
      if (!res.network && res.code !== "SERVER_ERROR" && res.code !== "RATE_LIMITED") {
        setDigits(EMPTY);
        focus(0);
      }
      void v.refresh();
      return;
    }
    setSuccess(true);
    setDigits(EMPTY);
    v.apply(res.verification);
    void v.refresh();
  };

  return (
    <div role="tabpanel" aria-label="Validate" className="banner-in flex flex-col gap-3">
      <p className="text-xs text-muted">
        {forMe && expiresAt !== null && expiresAt > now ? (
          <>
            Enter the code {peerName} read to you. It expires in{" "}
            <span className="identifier text-foreground">{formatCountdown(expiresAt - now)}</span>.
          </>
        ) : alreadyConfirmed ? (
          <>You already confirmed {peerName}&apos;s code. To check again, ask for a new code.</>
        ) : (
          <>Ask {peerName} to generate a code, then enter the 6 digits they read to you.</>
        )}
      </p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
        className="flex flex-col gap-3"
      >
        <div role="group" aria-label="Verification code, 6 digits" className="flex justify-center gap-1.5 sm:gap-2">
          {digits.map((d, i) => (
            <input
              key={i}
              ref={(el) => {
                boxes.current[i] = el;
              }}
              value={d}
              inputMode="numeric"
              autoComplete={i === 0 ? "one-time-code" : "off"}
              pattern="[0-9]*"
              maxLength={6}
              autoFocus={i === 0}
              aria-label={`Digit ${i + 1} of 6`}
              aria-invalid={error?.code === "INVALID_CODE" || undefined}
              onChange={(e) => {
                const val = e.target.value.replace(/\D/g, "");
                if (!val) {
                  setDigits((x) => x.map((y, k) => (k === i ? "" : y)));
                  return;
                }
                // Typing a digit, or the phone's autofill putting all six in one box.
                fill(i, val.length > 1 && d ? val.replace(d, "") || val : val);
              }}
              onPaste={(e) => {
                e.preventDefault();
                fill(0, e.clipboardData.getData("text"));
              }}
              onKeyDown={(e) => {
                if (e.key === "Backspace" && !digits[i] && i > 0) {
                  e.preventDefault();
                  setDigits((x) => x.map((y, k) => (k === i - 1 ? "" : y)));
                  focus(i - 1);
                } else if (e.key === "ArrowLeft") {
                  e.preventDefault();
                  focus(i - 1);
                } else if (e.key === "ArrowRight") {
                  e.preventDefault();
                  focus(i + 1);
                }
              }}
              onFocus={(e) => e.target.select()}
              className={`identifier h-11 w-9 rounded-lg border bg-inset text-center text-xl font-semibold outline-none transition-colors focus:border-accent sm:h-12 sm:w-10 ${
                error?.code === "INVALID_CODE" ? "border-danger/60" : "border-border-soft"
              }`}
            />
          ))}
        </div>
        <button
          type="submit"
          disabled={!complete || busy}
          className="btn-accent inline-flex items-center justify-center gap-2 self-center rounded-lg px-5 py-2 text-sm font-semibold disabled:opacity-50"
        >
          {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <ShieldCheck className="h-4 w-4" aria-hidden />}
          {busy ? "Checking…" : "Verify"}
        </button>
      </form>
      {error && (
        <p role="alert" className="text-center text-xs text-danger">
          {error.message}
          {error.code === "INVALID_CODE" && error.attemptsLeft !== undefined
            ? ` ${error.attemptsLeft} ${error.attemptsLeft === 1 ? "try" : "tries"} left.`
            : ""}
        </p>
      )}
      {success && (
        <p role="status" className="banner-in flex items-center justify-center gap-1.5 text-xs font-medium text-accent">
          <ShieldCheck className="verify-pop h-4 w-4" aria-hidden />
          Verified. You confirmed {peerName}&apos;s code.
        </p>
      )}
    </div>
  );
}
