"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { recoverAccount } from "@/lib/client/auth";
import Brand from "@/components/Brand";

/** Forgot passphrase: username + recovery code + a new passphrase. */
export default function RecoverForm() {
  const router = useRouter();
  const [username, setUsername] = useState("");
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (password.length < 8) return setError("The new passphrase needs at least 8 characters.");
    if (password !== confirm) return setError("The two passphrases are not the same.");
    setBusy(true);
    try {
      await recoverAccount(username, code, password);
      router.push("/");
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "something went wrong");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="w-full max-w-sm">
      <div className="mb-8 flex justify-center sm:justify-start">
        <Brand size="md" />
      </div>

      <div className="surface p-6 sm:p-7">
        <span className="identifier text-xs uppercase tracking-[0.2em] text-accent">
          recover
        </span>
        <h1 className="mt-2 text-2xl font-semibold tracking-tight">
          Forgot your passphrase?
        </h1>
        <p className="mt-2 text-sm leading-relaxed text-muted">
          Enter the recovery code you saved when you created your account, and
          choose a new passphrase. Your key, contacts and saved history stay as
          they are.
        </p>

        <form onSubmit={onSubmit} className="mt-6 flex flex-col gap-4">
          <label className="flex flex-col gap-1.5 text-sm text-muted">
            Username
            <input
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              autoComplete="username"
              autoCapitalize="none"
              spellCheck={false}
              className="field identifier px-3 py-2.5 text-base text-foreground sm:text-sm"
              placeholder="your_handle"
              required
            />
          </label>

          <label className="flex flex-col gap-1.5 text-sm text-muted">
            Recovery code
            <input
              value={code}
              onChange={(e) => setCode(e.target.value)}
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              className="field identifier px-3 py-2.5 text-base tracking-wider text-foreground sm:text-sm"
              placeholder="XXXXX-XXXXX-XXXXX-XXXXX-XXXXX"
              required
            />
          </label>

          <label className="flex flex-col gap-1.5 text-sm text-muted">
            New passphrase
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="new-password"
              className="field px-3 py-2.5 text-base text-foreground sm:text-sm"
              placeholder="at least 8 characters"
              required
            />
          </label>

          <label className="flex flex-col gap-1.5 text-sm text-muted">
            New passphrase again
            <input
              type="password"
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
              autoComplete="new-password"
              className="field px-3 py-2.5 text-base text-foreground sm:text-sm"
              required
            />
          </label>

          {error && (
            <p className="rounded-lg border border-danger/30 bg-danger/10 px-3 py-2 text-sm text-danger">
              {error}
            </p>
          )}

          <button
            type="submit"
            disabled={busy}
            className="btn-accent mt-1 rounded-[0.625rem] px-4 py-3 text-sm font-semibold sm:py-2.5"
          >
            {busy ? "Working…" : "Set new passphrase"}
          </button>
        </form>
      </div>

      <p className="mt-5 text-center text-sm text-muted">
        Remembered it?{" "}
        <Link href="/login" className="text-accent hover:underline">
          Sign in
        </Link>
      </p>
      <p className="mt-4 text-center text-xs leading-relaxed text-faint">
        Accounts have no email address, so there is no reset link. Without the
        recovery code a lost passphrase cannot be replaced: the server cannot
        open your key, by design.
      </p>
    </div>
  );
}
