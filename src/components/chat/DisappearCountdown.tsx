"use client";

import { forwardRef, useEffect, useState } from "react";
import type { ChatMessage } from "@/lib/client/useChat";
import { formatTimer as formatDuration } from "@/lib/duration";

const R = 11;
const CIRC = 2 * Math.PI * R;

/** "6d 23h", "4h 05m", "12:07" (minutes:seconds). */
function short(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  const d = Math.floor(s / 86_400);
  const h = Math.floor((s % 86_400) / 3_600);
  const m = Math.floor((s % 3_600) / 60);
  const sec = s % 60;
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${String(m).padStart(2, "0")}m`;
  return `${m}:${String(sec).padStart(2, "0")}`;
}

/**
 * The header's disappearing-messages timer, drawn as a small analog dial.
 *
 * While a message is waiting to disappear, it counts down to the next one: the
 * ring empties as its time runs out and a hand sweeps round once a minute, so
 * the clock is visibly running. With the timer on but nothing waiting yet (the
 * clock starts when a message is seen), the ring is full and still, labelled
 * with the timer. Hidden when the timer is off and nothing is waiting.
 */
const DisappearCountdown = forwardRef<
  HTMLButtonElement,
  { messages: ChatMessage[]; ttl: number; onClick: () => void }
>(function DisappearCountdown({ messages, ttl, onClick }, ref) {
  const [now, setNow] = useState(() => Date.now());
  const pending = messages.some((m) => m.expiresAt);

  useEffect(() => {
    if (!pending) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [pending]);

  let next: ChatMessage | null = null;
  for (const m of messages) {
    if (m.expiresAt && m.expiresAt > now && (!next || m.expiresAt < next.expiresAt!)) next = m;
  }
  if (!next && ttl <= 0) return null;

  const total = next ? next.ttl || ttl || next.expiresAt! - now : ttl;
  const left = next ? next.expiresAt! - now : ttl;
  const frac = Math.min(1, Math.max(0, left / total));
  const low = next !== null && frac < 0.1;
  const label = next ? short(left) : formatDuration(ttl);
  const aria = next
    ? `Disappearing messages: ${formatDuration(ttl || total)}. The next message disappears in ${label}. Change timer`
    : `Disappearing messages: ${label} after a message is seen. Change timer`;

  return (
    <button
      ref={ref}
      type="button"
      onClick={onClick}
      aria-label={aria}
      title={aria.replace(/\. Change timer$/, "")}
      className={`countdown-in inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full py-1 pl-1 pr-2.5 transition-colors hover:bg-surface-strong ${
        low ? "text-warn" : "text-accent"
      }`}
    >
      <svg viewBox="0 0 28 28" className="h-7 w-7 shrink-0" aria-hidden>
        {/* Face */}
        <circle cx="14" cy="14" r={R} fill="none" stroke="var(--border)" strokeWidth="2.5" />
        {/* Time left: the ring empties anticlockwise from twelve */}
        <circle
          cx="14"
          cy="14"
          r={R}
          fill="none"
          stroke="currentColor"
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeDasharray={CIRC}
          strokeDashoffset={CIRC * (1 - frac)}
          transform="rotate(-90 14 14)"
          className="transition-[stroke-dashoffset] duration-1000 ease-linear motion-reduce:transition-none"
        />
        {/* Hand: sweeps once a minute while counting */}
        <g className={next ? "countdown-sweep" : ""} style={{ transformOrigin: "14px 14px" }}>
          <line x1="14" y1="14" x2="14" y2="7.5" stroke="var(--foreground)" strokeWidth="1.6" strokeLinecap="round" />
        </g>
        <circle cx="14" cy="14" r="1.6" fill="var(--foreground)" />
      </svg>
      <span className="identifier text-xs font-semibold tabular-nums">{label}</span>
    </button>
  );
});

export default DisappearCountdown;
