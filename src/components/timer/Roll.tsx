"use client";

import { useState } from "react";

/**
 * Text that rolls when it changes: the old text slides a little and fades out
 * while the new one comes in from the other side and settles. `dir` 1 (the
 * value went up) rolls upward, -1 rolls downward. Both copies share one grid
 * cell, so the layout never jumps; with reduced motion the text just changes.
 */
export default function Roll({
  text,
  dir,
  ms,
  hidden,
  className = "",
}: {
  text: string;
  dir: number;
  /** Length of the roll. */
  ms: number;
  /** Hide from screen readers (when the same text is given to them another way). */
  hidden?: boolean;
  className?: string;
}) {
  const [roll, setRoll] = useState({ cur: text, prev: null as string | null, dir, n: 0 });
  if (roll.cur !== text) {
    setRoll({ cur: text, prev: roll.cur, dir, n: roll.n + 1 });
  }
  const down = roll.dir < 0 ? " is-down" : "";
  return (
    <span aria-hidden={hidden || undefined} className={`timer-roll ${className}`} style={{ "--roll-ms": `${ms}ms` } as React.CSSProperties}>
      {roll.prev !== null && (
        <span
          key={`out-${roll.n}`}
          aria-hidden
          className={`timer-roll-out${down}`}
          onAnimationEnd={() => setRoll((r) => (r.n === roll.n ? { ...r, prev: null } : r))}
        >
          {roll.prev}
        </span>
      )}
      <span key={`in-${roll.n}`} className={roll.n ? `timer-roll-in${down}` : undefined}>
        {roll.cur}
      </span>
    </span>
  );
}
