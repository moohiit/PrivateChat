"use client";

import { useState } from "react";
import { Check, Copy, Download, KeyRound } from "lucide-react";

/**
 * Shows a new recovery code once, with copy and download, and holds the
 * "continue" button until the person says they have saved it.
 */
export default function RecoveryCodeView({
  code,
  username,
  onDone,
  doneLabel = "Continue",
}: {
  code: string;
  username: string;
  onDone: () => void;
  doneLabel?: string;
}) {
  const [saved, setSaved] = useState(false);
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      /* the code is on screen to write down instead */
    }
  }

  function download() {
    const text = [
      "PrivateChat recovery code",
      "",
      `Username: ${username}`,
      `Recovery code: ${code}`,
      "",
      "Use it on the sign-in page under \"Forgot your passphrase?\" to set a",
      "new passphrase and keep your key, contacts and saved history.",
      "Anyone with this code and your username can do the same, so keep it",
      "somewhere private, away from this device.",
      "",
    ].join("\n");
    const url = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `privatechat-recovery-${username}.txt`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-start gap-3">
        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-accent/15 text-accent">
          <KeyRound className="h-[1.1rem] w-[1.1rem]" aria-hidden />
        </span>
        <p className="text-sm leading-relaxed text-muted">
          If you forget your passphrase, this code lets you set a new one and
          keep your key, contacts and saved history. It is shown only now.
          Nobody, including the server, can show it again.
        </p>
      </div>

      <div
        className="identifier select-all whitespace-nowrap rounded-xl border border-border-strong bg-black/40 px-3 py-4 text-center text-[0.95rem] tracking-wider text-accent sm:text-base"
        aria-label="Recovery code"
      >
        {code}
      </div>

      <div className="flex gap-2">
        <button
          type="button"
          onClick={copy}
          className="btn-ghost inline-flex flex-1 items-center justify-center gap-2 rounded-lg px-3 py-2 text-sm font-medium"
        >
          {copied ? (
            <Check className="h-4 w-4 text-accent" aria-hidden />
          ) : (
            <Copy className="h-4 w-4" aria-hidden />
          )}
          {copied ? "Copied" : "Copy"}
        </button>
        <button
          type="button"
          onClick={download}
          className="btn-ghost inline-flex flex-1 items-center justify-center gap-2 rounded-lg px-3 py-2 text-sm font-medium"
        >
          <Download className="h-4 w-4" aria-hidden />
          Download
        </button>
      </div>

      <label className="flex cursor-pointer items-start gap-2.5 text-sm text-muted">
        <input
          type="checkbox"
          checked={saved}
          onChange={(e) => setSaved(e.target.checked)}
          className="mt-0.5 h-4 w-4 accent-[var(--accent)]"
        />
        I have saved this code somewhere private.
      </label>

      <button
        type="button"
        disabled={!saved}
        onClick={onDone}
        className="btn-accent rounded-[0.625rem] px-4 py-3 text-sm font-semibold sm:py-2.5"
      >
        {doneLabel}
      </button>
    </div>
  );
}
