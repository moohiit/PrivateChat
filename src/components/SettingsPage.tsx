"use client";

import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { useLobby } from "@/lib/client/lobby";
import SecurityCard, {
  DeleteAccountDialog,
  useRecoveryStatus,
} from "@/components/SecurityCard";

/** Account settings: recovery code and passphrase, visibility, blocked people, deletion. */
export default function SettingsPage({ username }: { username: string }) {
  const { selfUserId } = useLobby();
  const recovery = useRecoveryStatus();

  return (
    <div className="flex w-full flex-col gap-4">
      <div className="flex items-center gap-2">
        <Link
          href="/"
          transitionTypes={["nav-back"]}
          aria-label="Back to conversations"
          className="grid h-9 w-9 place-items-center rounded-lg text-faint hover:bg-surface-strong hover:text-foreground"
        >
          <ArrowLeft className="h-[1.1rem] w-[1.1rem]" aria-hidden />
        </Link>
        <h1 className="text-xl font-semibold tracking-tight sm:text-2xl">
          Settings
        </h1>
      </div>

      <SecurityCard
        userId={selfUserId}
        username={username}
        status={recovery.status}
        onChanged={recovery.refresh}
      />
      <VisibilityCard />
      <BlockedCard />

      <section className="surface mt-4 flex flex-col gap-3 border-danger/30 p-4 sm:flex-row sm:items-center sm:justify-between sm:p-5">
        <div className="min-w-0">
          <h2 className="text-sm font-medium tracking-tight text-danger">
            Delete account
          </h2>
          <p className="mt-0.5 text-xs text-faint">
            Removes your account and your chats for good.
          </p>
        </div>
        <DeleteAccountDialog
          username={username}
          trigger={
            <button className="shrink-0 rounded-lg border border-danger/40 px-3 py-2 text-xs font-semibold text-danger hover:bg-danger/10">
              Delete account
            </button>
          }
        />
      </section>
    </div>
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

/** People I blocked, with Unblock. Hidden while the list is empty. */
function BlockedCard() {
  const { blocked, setBlocked } = useLobby();
  if (blocked.length === 0) return null;
  return (
    <section className="surface flex flex-col p-4 sm:p-5">
      <header className="mb-3 flex items-center justify-between">
        <h2 className="text-sm font-medium tracking-tight">Blocked</h2>
        <span className="identifier rounded-full bg-surface-strong px-2 py-0.5 text-xs text-faint">
          {blocked.length}
        </span>
      </header>
      <ul className="flex flex-col gap-2">
        {blocked.map((u) => (
          <li
            key={u.userId}
            className="flex items-center justify-between gap-2 rounded-lg bg-surface-strong px-3 py-2.5"
          >
            <span className="identifier truncate text-sm">
              {u.username ? `@${u.username}` : "Someone"}
            </span>
            <button
              onClick={() => setBlocked(u.userId, false)}
              className="btn-ghost rounded-md px-3 py-1.5 text-xs"
            >
              Unblock
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
