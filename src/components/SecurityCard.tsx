"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Dialog } from "radix-ui";
import { KeyRound, LifeBuoy, ShieldAlert, X } from "lucide-react";
import { toast } from "sonner";
import { useRouter } from "next/navigation";
import {
  changePassphrase,
  createRecoveryCode,
  deleteAccount,
  recoveryStatus,
} from "@/lib/client/auth";
import RecoveryCodeView from "@/components/RecoveryCodeView";

type Status = { enabled: boolean; createdAt: number | null } | null;

/** Whether the account has a recovery code; `refresh` after making one. */
export function useRecoveryStatus() {
  const [status, setStatus] = useState<Status>(null);
  const refresh = useCallback(() => {
    recoveryStatus()
      .then(setStatus)
      .catch(() => setStatus(null));
  }, []);
  useEffect(() => {
    let alive = true;
    recoveryStatus()
      .then((s) => alive && setStatus(s))
      .catch(() => alive && setStatus(null));
    return () => {
      alive = false;
    };
  }, []);
  return { status, refresh };
}

/**
 * The account's recovery code and passphrase. Without a code (accounts made
 * before codes existed) it is a warning at the top of the dashboard; with one
 * it is a quiet card at the bottom.
 */
export default function SecurityCard({
  userId,
  username,
  status,
  onChanged,
}: {
  userId: string;
  username: string;
  status: Status;
  onChanged: () => void;
}) {
  if (!status) return null;
  const missing = !status.enabled;

  return (
    <section
      className={`surface flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between ${
        missing ? "border-warn/40 bg-warn/[0.06]" : ""
      }`}
    >
      <div className="flex items-start gap-3">
        <span
          className={`grid h-9 w-9 shrink-0 place-items-center rounded-lg ${
            missing ? "bg-warn/15 text-warn" : "bg-accent/10 text-accent"
          }`}
        >
          {missing ? (
            <ShieldAlert className="h-[1.1rem] w-[1.1rem]" aria-hidden />
          ) : (
            <LifeBuoy className="h-[1.1rem] w-[1.1rem]" aria-hidden />
          )}
        </span>
        <div className="flex flex-col gap-0.5">
          <span className="text-sm font-medium">
            {missing ? "No recovery code yet" : "Recovery code is set up"}
          </span>
          <span className="text-xs leading-relaxed text-faint">
            {missing
              ? "If you forget your passphrase without one, your key and saved history are lost. It takes a minute."
              : `Created ${new Date(status.createdAt ?? 0).toLocaleDateString()}. Making a new one stops the old one working.`}
          </span>
        </div>
      </div>
      <div className="flex shrink-0 gap-2">
        <RecoveryDialog
          userId={userId}
          username={username}
          replacing={!missing}
          onDone={onChanged}
          trigger={
            <button
              className={`${missing ? "btn-accent" : "btn-ghost"} rounded-lg px-3 py-2 text-xs font-semibold`}
            >
              {missing ? "Set up recovery code" : "New recovery code"}
            </button>
          }
        />
        <PassphraseDialog
          userId={userId}
          username={username}
          trigger={
            <button className="btn-ghost rounded-lg px-3 py-2 text-xs font-semibold">
              Change passphrase
            </button>
          }
        />
        <DeleteAccountDialog
          username={username}
          trigger={
            <button className="rounded-lg px-3 py-2 text-xs font-semibold text-danger hover:bg-danger/10">
              Delete account
            </button>
          }
        />
      </div>
    </section>
  );
}

function Shell({
  open,
  onOpenChange,
  trigger,
  title,
  children,
  closable = true,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  trigger: ReactNode;
  title: string;
  children: ReactNode;
  closable?: boolean;
}) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Trigger asChild>{trigger}</Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay fixed inset-0 z-50 bg-black/65 backdrop-blur-sm" />
        <Dialog.Content className="dialog-content surface fixed left-1/2 top-1/2 z-50 max-h-[calc(100dvh-2rem)] w-[calc(100vw-2rem)] max-w-sm -translate-x-1/2 -translate-y-1/2 overflow-y-auto bg-bg-elevated p-5 shadow-2xl">
          <div className="mb-4 flex items-center justify-between gap-3">
            <Dialog.Title className="flex items-center gap-2 text-base font-semibold tracking-tight">
              <KeyRound className="h-4 w-4 text-accent" aria-hidden />
              {title}
            </Dialog.Title>
            {closable && (
              <Dialog.Close
                aria-label="Close"
                className="grid h-8 w-8 place-items-center rounded-lg text-faint hover:bg-surface-strong hover:text-foreground"
              >
                <X className="h-4 w-4" aria-hidden />
              </Dialog.Close>
            )}
          </div>
          <Dialog.Description className="sr-only">{title}</Dialog.Description>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function RecoveryDialog({
  userId,
  username,
  replacing,
  onDone,
  trigger,
}: {
  userId: string;
  username: string;
  replacing: boolean;
  onDone: () => void;
  trigger: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState("");
  const [code, setCode] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function reset(next: boolean) {
    // Once a code exists it has to be confirmed as saved; an outside click
    // or Escape must not lose it.
    if (!next && code) return;
    setOpen(next);
    if (!next) {
      setPassword("");
      setError(null);
    }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      // The status is refreshed only once the code is confirmed as saved:
      // refreshing moves this card, which would close the dialog showing it.
      setCode(await createRecoveryCode(userId, username, password));
      setPassword("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not make a code.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Shell
      open={open}
      onOpenChange={reset}
      trigger={trigger}
      title={code ? "Your recovery code" : replacing ? "New recovery code" : "Set up a recovery code"}
      closable={!code}
    >
      {code ? (
        <RecoveryCodeView
          code={code}
          username={username}
          doneLabel="Done"
          onDone={() => {
            setCode(null);
            setOpen(false);
            toast.success("Recovery code saved");
            onDone();
          }}
        />
      ) : (
        <form onSubmit={submit} className="flex flex-col gap-4">
          <p className="text-sm leading-relaxed text-muted">
            {replacing
              ? "A new code replaces the old one, which stops working. "
              : ""}
            Enter your passphrase to unlock your key; a copy of it is then
            locked with the new code.
          </p>
          <PasswordField
            label="Passphrase"
            value={password}
            onChange={setPassword}
            autoComplete="current-password"
          />
          {error && <ErrorLine text={error} />}
          <button
            type="submit"
            disabled={busy || password.length < 8}
            className="btn-accent rounded-lg px-4 py-2.5 text-sm font-semibold"
          >
            {busy ? "Working…" : "Make the code"}
          </button>
        </form>
      )}
    </Shell>
  );
}

function PassphraseDialog({
  userId,
  username,
  trigger,
}: {
  userId: string;
  username: string;
  trigger: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function change(openNow: boolean) {
    setOpen(openNow);
    if (!openNow) {
      setCurrent("");
      setNext("");
      setAgain("");
      setError(null);
    }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (next.length < 8) return setError("The new passphrase needs at least 8 characters.");
    if (next !== again) return setError("The two new passphrases are not the same.");
    setBusy(true);
    try {
      await changePassphrase(userId, username, current, next);
      change(false);
      toast.success("Passphrase changed");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not change it.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Shell open={open} onOpenChange={change} trigger={trigger} title="Change passphrase">
      <form onSubmit={submit} className="flex flex-col gap-4">
        <p className="text-sm leading-relaxed text-muted">
          Your key stays the same; only the lock on it changes. Other devices
          ask for the new passphrase the next time they need it.
        </p>
        <PasswordField label="Current passphrase" value={current} onChange={setCurrent} autoComplete="current-password" />
        <PasswordField label="New passphrase" value={next} onChange={setNext} autoComplete="new-password" />
        <PasswordField label="New passphrase again" value={again} onChange={setAgain} autoComplete="new-password" />
        {error && <ErrorLine text={error} />}
        <button
          type="submit"
          disabled={busy || !current || !next}
          className="btn-accent rounded-lg px-4 py-2.5 text-sm font-semibold"
        >
          {busy ? "Working…" : "Change passphrase"}
        </button>
      </form>
    </Shell>
  );
}

function DeleteAccountDialog({ username, trigger }: { username: string; trigger: ReactNode }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState("");
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function change(openNow: boolean) {
    if (busy) return;
    setOpen(openNow);
    if (!openNow) {
      setPassword("");
      setTyped("");
      setError(null);
    }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await deleteAccount(username, password);
      // The session is gone: the home page now shows the signed-out landing.
      router.replace("/");
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not delete the account.");
      setBusy(false);
    }
  }

  const confirmed = typed.trim().toLowerCase() === username.toLowerCase();
  return (
    <Shell open={open} onOpenChange={change} trigger={trigger} title="Delete account">
      <form onSubmit={submit} className="flex flex-col gap-4">
        <p className="text-sm leading-relaxed text-muted">
          This deletes your account, your key backup and recovery copy, and every chat you are in, with
          the messages, photos, voice notes and files saved for them. The people you talk to lose those
          chats too. It cannot be undone.
        </p>
        <label className="flex flex-col gap-1.5 text-sm text-muted">
          Type your username, <span className="identifier text-foreground">{username}</span>, to confirm
          <input
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            autoComplete="off"
            className="field px-3 py-2.5 text-base text-foreground sm:text-sm"
            required
          />
        </label>
        <PasswordField label="Passphrase" value={password} onChange={setPassword} autoComplete="current-password" />
        {error && <ErrorLine text={error} />}
        <button
          type="submit"
          disabled={busy || !password || !confirmed}
          className="rounded-lg bg-danger px-4 py-2.5 text-sm font-semibold text-danger-ink transition-opacity hover:opacity-90 disabled:opacity-40"
        >
          {busy ? "Deleting…" : "Delete my account"}
        </button>
      </form>
    </Shell>
  );
}

function PasswordField({
  label,
  value,
  onChange,
  autoComplete,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  autoComplete: string;
}) {
  return (
    <label className="flex flex-col gap-1.5 text-sm text-muted">
      {label}
      <input
        type="password"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        autoComplete={autoComplete}
        className="field px-3 py-2.5 text-base text-foreground sm:text-sm"
        required
      />
    </label>
  );
}

function ErrorLine({ text }: { text: string }) {
  return (
    <p className="rounded-lg border border-danger/30 bg-danger/10 px-3 py-2 text-sm text-danger">
      {text}
    </p>
  );
}
