"use client";

import { useState } from "react";
import { Popover } from "radix-ui";
import { Minus, Plus, Timer } from "lucide-react";
import TimerDial from "./TimerDial";
import {
  PICKER_PRESETS,
  SCALES,
  UNIT_ORDER,
  changeUnit,
  formatDial,
  formatDuration,
  fromTtl,
  snap,
  toTtl,
  type DialValue,
} from "@/lib/duration";

/**
 * The "Custom" disappearing timer: a button in the timer bar that opens a
 * circular dial anchored to it. Nothing is changed until Apply; Apply hands
 * the duration to the conversation's existing timer setting (the same call
 * the Off/1h/24h/7d buttons make), and the button then shows the timer the
 * server confirmed, so it can never disagree with the saved state.
 *
 * Placement is Radix Popover (Floating UI underneath): above the button when
 * there is room, else below, shifted to stay inside the viewport. It closes on
 * Escape, outside click, Cancel and Apply.
 */
export default function TimerPicker({
  current,
  active,
  disabled,
  connected,
  onApply,
}: {
  /** The conversation's saved timer (ms, 0 = off), as the server reports it. */
  current: number;
  /** The saved timer is a custom one (not one of the bar's presets). */
  active: boolean;
  disabled: boolean;
  connected: boolean;
  onApply: (ttl: number) => void;
}) {
  const [open, setOpen] = useState(false);
  const [dial, setDial] = useState<DialValue>(() => fromTtl(current));

  function onOpenChange(next: boolean) {
    // Each opening starts from the saved timer, so Cancel leaves no trace.
    if (next) setDial(fromTtl(current));
    setOpen(next);
  }

  const s = SCALES[dial.unit];
  const ttl = toTtl(dial);

  function nudge(by: number) {
    setDial((d) => ({ ...d, value: snap(d.unit, d.value + by) }));
  }

  function apply() {
    if (!connected) return; // keep the panel and the selection until it can be saved
    onApply(ttl);
    setOpen(false);
  }

  return (
    <Popover.Root open={open} onOpenChange={onOpenChange}>
      <Popover.Trigger asChild>
        <button
          disabled={disabled}
          aria-pressed={active}
          aria-label={
            active ? `Custom timer: ${formatDuration(current)}. Change` : "Set a custom timer"
          }
          className={`inline-flex items-center gap-1 whitespace-nowrap rounded-md px-2 py-1 text-xs tabular-nums transition-colors disabled:opacity-40 data-[state=open]:ring-1 data-[state=open]:ring-accent/60 ${
            active ? "bg-accent font-semibold text-accent-ink" : "btn-ghost"
          }`}
        >
          <Timer className="h-3 w-3 shrink-0" aria-hidden />
          {active ? formatDuration(current) : "Custom"}
        </button>
      </Popover.Trigger>

      <Popover.Portal>
        <Popover.Content
          side="top"
          align="end"
          sideOffset={8}
          collisionPadding={12}
          className="timer-pop z-50 flex rounded-2xl border border-border-strong max-h-[var(--radix-popover-content-available-height)] w-[min(18.5rem,calc(100vw-1.5rem))] flex-col gap-3.5 overflow-y-auto bg-bg-elevated p-4 shadow-[0_18px_50px_-12px_rgba(0,0,0,0.7)]"
        >
          {/* Readout */}
          <div className="flex flex-col items-center gap-0.5 pt-0.5">
            <span className="text-[0.65rem] font-medium uppercase tracking-[0.14em] text-faint">
              Disappears after seen
            </span>
            <output
              aria-live="polite"
              className="text-2xl font-semibold tracking-tight tabular-nums text-foreground"
            >
              {formatDial(dial)}
            </output>
          </div>

          {/* Scale */}
          <div
            role="radiogroup"
            aria-label="Dial scale"
            className="grid grid-cols-4 gap-0.5 rounded-lg border border-border-soft bg-surface p-0.5"
          >
            {UNIT_ORDER.map((u) => {
              const on = dial.unit === u;
              return (
                <button
                  key={u}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  onClick={() => setDial((d) => changeUnit(d, u))}
                  className={`rounded-md py-1 text-xs transition-colors ${
                    on
                      ? "bg-surface-strong font-semibold text-foreground shadow-[inset_0_0_0_1px_var(--border-strong)]"
                      : "text-muted hover:text-foreground"
                  }`}
                >
                  {SCALES[u].label}
                </button>
              );
            })}
          </div>

          {/* Dial, with step buttons as the non-drag alternative */}
          <div className="relative">
            <TimerDial
              dial={dial}
              onChange={(value) => setDial((d) => ({ ...d, value }))}
            />
            <button
              type="button"
              onClick={() => nudge(-s.step)}
              disabled={dial.value <= s.min}
              aria-label={`Decrease by ${s.step} ${s.step === 1 ? s.word : `${s.word}s`}`}
              className="btn-ghost absolute bottom-0 left-0 grid h-9 w-9 place-items-center rounded-full disabled:opacity-30"
            >
              <Minus className="h-4 w-4" aria-hidden />
            </button>
            <button
              type="button"
              onClick={() => nudge(s.step)}
              disabled={dial.value >= s.max}
              aria-label={`Increase by ${s.step} ${s.step === 1 ? s.word : `${s.word}s`}`}
              className="btn-ghost absolute bottom-0 right-0 grid h-9 w-9 place-items-center rounded-full disabled:opacity-30"
            >
              <Plus className="h-4 w-4" aria-hidden />
            </button>
          </div>

          {/* Presets */}
          <div className="flex flex-wrap justify-center gap-1.5" aria-label="Quick choices" role="group">
            {PICKER_PRESETS.map((p) => {
              const on = toTtl(p.dial) === ttl;
              return (
                <button
                  key={p.label}
                  type="button"
                  aria-pressed={on}
                  onClick={() => setDial(p.dial)}
                  className={`rounded-full px-2.5 py-1 text-xs tabular-nums transition-colors ${
                    on
                      ? "bg-accent/15 font-semibold text-accent shadow-[inset_0_0_0_1px_rgba(182,255,60,0.45)]"
                      : "btn-ghost"
                  }`}
                >
                  {p.label}
                </button>
              );
            })}
          </div>

          {!connected && (
            <p className="text-center text-xs text-warn" role="status">
              Not connected. Your choice is kept; apply it once the chat reconnects.
            </p>
          )}

          {/* Actions */}
          <div className="flex gap-2 border-t border-border-soft pt-3">
            <Popover.Close className="btn-ghost flex-1 rounded-lg px-3 py-2 text-sm font-medium">
              Cancel
            </Popover.Close>
            <button
              type="button"
              onClick={apply}
              disabled={!connected}
              className="btn-accent flex-1 rounded-lg px-3 py-2 text-sm font-semibold"
            >
              Apply timer
            </button>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
