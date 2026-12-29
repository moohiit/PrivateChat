"use client";

import { useState, type ReactElement } from "react";
import { Dialog } from "radix-ui";
import { DISAPPEAR_MAX_MS, DISAPPEAR_MIN_MS } from "@/lib/protocol";

/**
 * "Custom" disappearing timer: the person picks any duration from 5 seconds
 * to 30 days. Like the presets, the timer of each message starts only when
 * the other person has seen it.
 */

const UNITS = [
  { label: "seconds", ms: 1_000 },
  { label: "minutes", ms: 60_000 },
  { label: "hours", ms: 3_600_000 },
  { label: "days", ms: 86_400_000 },
] as const;

/** "45s", "10m", "2h 30m", "3d": short label for a duration. */
export function formatDuration(ms: number): string {
  const s = Math.round(ms / 1000);
  const d = Math.floor(s / 86_400);
  const h = Math.floor((s % 86_400) / 3_600);
  const m = Math.floor((s % 3_600) / 60);
  const sec = s % 60;
  const parts: string[] = [];
  if (d) parts.push(`${d}d`);
  if (h) parts.push(`${h}h`);
  if (m) parts.push(`${m}m`);
  if (sec) parts.push(`${sec}s`);
  return parts.slice(0, 2).join(" ") || "0s";
}

/** Largest unit that expresses `ms` as a whole number, for the initial form. */
function split(ms: number): { amount: string; unit: number } {
  for (let i = UNITS.length - 1; i >= 0; i--) {
    if (ms >= UNITS[i].ms && ms % UNITS[i].ms === 0) {
      return { amount: String(ms / UNITS[i].ms), unit: i };
    }
  }
  return { amount: "30", unit: 0 };
}

export default function DisappearTimerDialog({
  trigger,
  current,
  onSave,
}: {
  trigger: ReactElement;
  /** The conversation's timer now (ms, 0 = off), used to fill the form. */
  current: number;
  onSave: (ttl: number) => void;
}) {
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState("30");
  const [unit, setUnit] = useState(0);

  const value = Number(amount);
  const ttl = Number.isFinite(value) ? Math.round(value * UNITS[unit].ms) : NaN;
  const error = !amount.trim() || !Number.isFinite(ttl) || ttl <= 0
    ? "Enter a number."
    : ttl < DISAPPEAR_MIN_MS
      ? "The shortest timer is 5 seconds."
      : ttl > DISAPPEAR_MAX_MS
        ? "The longest timer is 30 days."
        : null;

  function onOpenChange(next: boolean) {
    if (next) {
      const init = current > 0 ? split(current) : { amount: "30", unit: 0 };
      setAmount(init.amount);
      setUnit(init.unit);
    }
    setOpen(next);
  }

  function save(e: React.FormEvent) {
    e.preventDefault();
    if (error) return;
    onSave(ttl);
    setOpen(false);
  }

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Trigger asChild>{trigger}</Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay fixed inset-0 z-50 bg-black/65 backdrop-blur-sm" />
        <Dialog.Content className="dialog-content surface fixed left-1/2 top-1/2 z-50 w-[calc(100vw-2rem)] max-w-sm -translate-x-1/2 -translate-y-1/2 bg-bg-elevated p-5 shadow-2xl">
          <form onSubmit={save} className="flex flex-col gap-4">
            <div className="flex flex-col gap-1.5">
              <Dialog.Title className="text-base font-semibold tracking-tight">
                ⏱ Custom timer
              </Dialog.Title>
              <Dialog.Description className="text-sm leading-relaxed text-muted">
                New messages disappear this long after the other person has
                seen them. From 5 seconds to 30 days.
              </Dialog.Description>
            </div>

            <div className="flex gap-2">
              <input
                type="number"
                inputMode="decimal"
                min={0}
                step="any"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                aria-label="Amount"
                aria-invalid={!!error}
                autoFocus
                className="field w-24 px-3 py-2 text-base text-foreground sm:text-sm"
              />
              <select
                value={unit}
                onChange={(e) => setUnit(Number(e.target.value))}
                aria-label="Unit"
                className="field flex-1 px-3 py-2 text-base text-foreground sm:text-sm"
              >
                {UNITS.map((u, i) => (
                  <option key={u.label} value={i}>
                    {u.label}
                  </option>
                ))}
              </select>
            </div>

            <p
              className={`text-xs ${error ? "text-warn" : "text-faint"}`}
              aria-live="polite"
            >
              {error ?? `Messages disappear ${formatDuration(ttl)} after they are seen.`}
            </p>

            <div className="flex justify-end gap-2">
              <Dialog.Close className="btn-ghost rounded-lg px-4 py-2 text-sm font-medium">
                Cancel
              </Dialog.Close>
              <button
                type="submit"
                disabled={!!error}
                className="btn-accent rounded-lg px-4 py-2 text-sm font-semibold"
              >
                Set timer
              </button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
