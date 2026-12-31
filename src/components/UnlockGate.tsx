"use client";

import { useEffect, useState, type ReactNode } from "react";
import {
  ensureUnlockedKey,
  unlockIdentity,
  type UnlockStatus,
} from "@/lib/client/auth";

/**
 * Ensures the user's private key is unlocked before rendering the app. After a
 * reload the key is restored silently from the IndexedDB cache. If only a
 * wrapped key is available (saved on this device, or as the encrypted backup on
 * the server for a new device), we ask for the passphrase. If there is no key
 * on this device and no backup on the server, we say so.
 */
export default function UnlockGate({
  userId,
  username,
  children,
  frame = (content) => content,
}: {
  userId: string;
  username: string;
  children: ReactNode;
  /** Wraps what is shown while the key is not unlocked yet (the page frame). */
  frame?: (content: ReactNode) => ReactNode;
}) {
  const [status, setStatus] = useState<UnlockStatus | "checking">("checking");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    ensureUnlockedKey(userId).then((s) => {
      if (active) setStatus(s);
    });
    return () => {
      active = false;
    };
  }, [userId]);

  async function onUnlock(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const res = await unlockIdentity(userId, username, password);
    setBusy(false);
    if (res.ok) {
      setPassword("");
      setStatus("ready");
    } else {
      setError(res.error ?? "Could not unlock.");
    }
  }

  if (status === "ready") return <>{children}</>;

  if (status === "checking") {
    return frame(
      <div className="flex items-center justify-center py-20 text-sm text-faint">
        Unlocking your keys…
      </div>,
    );
  }

  if (status === "no-key") {
    return frame(
      <div className="surface mx-auto w-full max-w-sm p-6 text-center">
        <h2 className="text-lg font-semibold">No key found for this account</h2>
        <p className="mt-2 text-sm text-muted">
          This browser has no saved key for{" "}
          <span className="identifier text-foreground">@{username}</span>, and
          the server has no encrypted backup to restore it from.
        </p>
        <p className="mt-3 text-xs text-faint">
          Sign in once on the device where you created the account. That
          uploads the encrypted backup, and this device can then restore the
          key with your passphrase.
        </p>
      </div>,
    );
  }

  // needs-passphrase
  return frame(
    <form onSubmit={onUnlock} className="surface mx-auto w-full max-w-sm p-6">
      <h2 className="text-lg font-semibold">Unlock your keys</h2>
      <p className="mt-2 text-sm text-muted">
        Enter your passphrase to unlock your private key. If this device has
        no copy yet, the encrypted backup is fetched from the server, unlocked
        here and checked before it is saved.
      </p>
      <input
        type="password"
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        autoComplete="current-password"
        placeholder="passphrase"
        className="field mt-4 w-full px-3 py-2.5 text-base text-foreground sm:text-sm"
        required
        autoFocus
      />
      {error && <p className="mt-2 text-sm text-danger">{error}</p>}
      <button
        type="submit"
        disabled={busy || !password}
        className="btn-accent mt-4 w-full rounded-[0.625rem] px-4 py-2.5 text-sm font-semibold"
      >
        {busy ? "Unlocking…" : "Unlock"}
      </button>
    </form>,
  );
}
