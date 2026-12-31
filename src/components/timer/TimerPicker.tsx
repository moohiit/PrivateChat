"use client";

import { useRef, useState } from "react";
import { Popover } from "radix-ui";
import { Minus, Plus, Timer } from "lucide-react";
import TimerDial from "./TimerDial";
import Roll from "./Roll";
import {
  MAX_SECONDS,
  MIN_SECONDS,
  SCALES,
  UNIT_ORDER,
  formatDial,
  formatDuration,
  fromTtl,
  readout,
  stepBy,
  switchUnit,
  toTtl,
} from "@/lib/duration";

/**
 * The "Custom" disappearing timer: a button in the timer bar that opens a
 * circular dial. The dial is one continuous control from 5 seconds to 30 days:
 * it rolls from seconds into minutes, hours and days by itself as it turns.
 * The Sec/Min/Hours/Days buttons follow it (the highlight slides to the unit
 * the dial is in) and also drive it: a button switches the dial to that unit,
 * keeping the hand where it is. The picker holds a single value, in seconds, and
 * the number, unit and dial are all derived from it.
 *
 * Nothing is changed until Apply (crossing into another unit only changes the
 * selection); Apply hands the duration to
 * the conversation's existing timer setting (the same call the Off/1h/24h/7d
 * buttons make), and the button then shows the timer the server confirmed,
 * so it can never disagree with the saved state.
 *
 * Placement (Radix Popover, Floating UI underneath):
 *  - When the window has room beside the chat panel, the picker opens there,
 *    just outside the panel's right edge, level with the button and lifted a
 *    little, so it covers none of the conversation.
 *  - Otherwise (phones, narrow windows) it opens above or below the button.
 * Either way it is shifted to stay fully on screen, and it closes on Escape,
 * outside click, Cancel and Apply.
 */

/**
 * Beside the chat panel the picker takes the width the window leaves there,
 * between these two sizes (the dial scales with it), with a small gap from
 * the chat panel and from the window edge.
 */
const PANEL_MAX_W = 296;
const PANEL_MIN_W = 224;
const SIDE_GAP = 12;
const EDGE = 8;
/** How far above the button's row the side panel starts. */
const LIFT = 96;

type Measurable = { getBoundingClientRect(): DOMRect };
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
  /** The selection, in seconds, and which way it last moved (for the readout's roll). */
  const [sel, setSel] = useState(() => ({ seconds: fromTtl(current), dir: 1 }));
  /** Width when open beside the chat panel; null = open at the button. */
  const [besideWidth, setBesideWidth] = useState<number | null>(null);
  const beside = besideWidth !== null;
  const triggerRef = useRef<HTMLButtonElement>(null);
  /**
   * A point on the chat panel's right edge, level with the button. Measured on
   * every read, so the picker follows a resize or scroll while open.
   */
  const sideAnchor = useRef<Measurable>({
    getBoundingClientRect() {
      const button = triggerRef.current?.getBoundingClientRect();
      const panel = triggerRef.current
        ?.closest("[data-chat-panel]")
        ?.getBoundingClientRect();
      const x = panel?.right ?? button?.right ?? 0;
      return new DOMRect(x, button?.top ?? 0, 0, button?.height ?? 0);
    },
  });

  /** The width the picker can have beside the chat panel, or null if too narrow. */
  function roomBeside(): number | null {
    const panel = triggerRef.current
      ?.closest("[data-chat-panel]")
      ?.getBoundingClientRect();
    if (!panel) return null;
    // clientWidth leaves out the page scrollbar.
    const room = document.documentElement.clientWidth - panel.right - SIDE_GAP - EDGE;
    return room >= PANEL_MIN_W ? Math.min(PANEL_MAX_W, Math.floor(room)) : null;
  }

  function onOpenChange(next: boolean) {
    // Each opening starts from the saved timer, so Cancel leaves no trace.
    if (next) {
      setSel({ seconds: fromTtl(current), dir: 1 });
      setBesideWidth(roomBeside());
    }
    setOpen(next);
  }

  const { value, unit } = readout(sel.seconds);
  const ttl = toTtl(sel.seconds);

  function select(seconds: number) {
    setSel((prev) =>
      seconds === prev.seconds
        ? prev
        : { seconds, dir: seconds > prev.seconds ? 1 : -1 },
    );
  }

  function apply() {
    if (!connected) return; // keep the panel and the selection until it can be saved
    onApply(ttl);
    setOpen(false);
  }

  return (
    <Popover.Root open={open} onOpenChange={onOpenChange}>
      {beside && <Popover.Anchor virtualRef={sideAnchor} />}
      <Popover.Trigger asChild>
        <button
          ref={triggerRef}
          disabled={disabled}
          aria-pressed={active}
          aria-label={
            active ? `Custom timer: ${formatDuration(current)}. Change` : "Set a custom timer"
          }
          className={`inline-flex items-center gap-1 whitespace-nowrap rounded-md px-2 py-1 text-xs tabular-nums transition-colors disabled:opacity-40 data-[state=open]:ring-1 data-[state=open]:ring-accent/60 ${
            active ? "bg-accent-fill font-semibold text-accent-ink" : "btn-ghost"
          }`}
        >
          <Timer className="h-3 w-3 shrink-0" aria-hidden />
          {active ? formatDuration(current) : "Custom"}
        </button>
      </Popover.Trigger>

      <Popover.Portal>
        <Popover.Content
          side={beside ? "right" : "top"}
          align={beside ? "start" : "end"}
          alignOffset={beside ? -LIFT : 0}
          sideOffset={beside ? SIDE_GAP : 8}
          collisionPadding={EDGE}
          style={beside ? { width: besideWidth } : undefined}
          className="timer-pop z-50 flex w-[min(18.5rem,calc(100vw-1.5rem))] flex-col gap-3.5 rounded-2xl border border-border-strong bg-bg-elevated p-4 shadow-[0_18px_50px_-12px_rgba(0,0,0,0.7)]"
        >
          {/* Readout: the number and the unit it is in, each rolling on change */}
          <div className="flex flex-col items-center gap-1 pt-0.5">
            <span className="text-[0.65rem] font-medium uppercase tracking-[0.14em] text-faint">
              Disappears after seen
              {/* the ends of the range: the dial stops here rather than wrapping */}
              {sel.seconds === MAX_SECONDS && " · longest"}
              {sel.seconds === MIN_SECONDS && " · shortest"}
            </span>
            <output aria-live="polite" className="flex h-10 items-baseline justify-center gap-1.5">
              <span className="sr-only">{formatDial(sel.seconds)}</span>
              <Roll
                text={String(value)}
                dir={sel.dir}
                ms={200}
                hidden
                className="text-[2.15rem] font-semibold leading-none tracking-tight tabular-nums text-foreground"
              />
              <Roll
                text={SCALES[unit].short}
                dir={sel.dir}
                ms={240}
                hidden
                className="text-xs font-semibold uppercase tracking-[0.16em] text-accent"
              />
            </output>
          </div>

          {/* Unit buttons: show the dial's unit, and jump the dial to another */}
          <div
            role="radiogroup"
            aria-label="Unit"
            className="relative grid grid-cols-4 rounded-lg border border-border-soft bg-surface p-0.5"
          >
            <span
              aria-hidden
              className="absolute inset-y-0.5 left-0.5 w-[calc((100%-0.25rem)/4)] rounded-md bg-surface-strong shadow-[inset_0_0_0_1px_var(--border-strong)] transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none"
              style={{ transform: `translateX(${UNIT_ORDER.indexOf(unit) * 100}%)` }}
            />
            {UNIT_ORDER.map((u) => {
              const on = unit === u;
              return (
                <button
                  key={u}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  onClick={() => select(switchUnit(sel.seconds, u))}
                  className={`relative rounded-md py-1 text-xs transition-colors duration-300 ${
                    on ? "font-semibold text-foreground" : "text-muted hover:text-foreground"
                  }`}
                >
                  {SCALES[u].label}
                </button>
              );
            })}
          </div>

          {/* Dial, with step buttons as the non-drag alternative */}
          <div className="relative">
            <TimerDial seconds={sel.seconds} onChange={select} />
            <button
              type="button"
              onClick={() => select(stepBy(sel.seconds, -1))}
              disabled={sel.seconds <= MIN_SECONDS}
              aria-label="Shorter"
              className="btn-ghost absolute bottom-0 left-0 grid h-8 w-8 place-items-center rounded-full disabled:opacity-30"
            >
              <Minus className="h-4 w-4" aria-hidden />
            </button>
            <button
              type="button"
              onClick={() => select(stepBy(sel.seconds, 1))}
              disabled={sel.seconds >= MAX_SECONDS}
              aria-label="Longer"
              className="btn-ghost absolute bottom-0 right-0 grid h-8 w-8 place-items-center rounded-full disabled:opacity-30"
            >
              <Plus className="h-4 w-4" aria-hidden />
            </button>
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
