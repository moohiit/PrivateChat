"use client";

import { memo, useEffect, useRef, useState } from "react";
import {
  MAX_POSITION,
  MIN_POSITION,
  MAX_SECONDS,
  MIN_SECONDS,
  SCALES,
  UNIT_ORDER,
  angleDelta,
  formatDial,
  lapOf,
  positionForPress,
  positionOf,
  settle,
  stepBy,
  unitOf,
  type DialUnit,
} from "@/lib/duration";

/**
 * The circular timer dial: one continuous instrument that turns through four
 * laps, seconds -> minutes -> hours -> days (see src/lib/duration.ts). Turning
 * past 12 o'clock rolls into the next unit and the same drag carries on;
 * turning back rolls back. Click or drag (mouse, touch, pen); it is also a
 * keyboard slider.
 *
 * What is drawn:
 *  - the scale (ticks and numbers) of the unit showing; when the unit changes
 *    the old scale turns away and fades while the new one turns in;
 *  - an accent sector from 12 o'clock to the hand, over a faint full disc once
 *    a lap has been completed, so rolling over never looks like a reset;
 *  - a hand and knob, which follow the pointer while dragging and otherwise
 *    ease to the selected value (the ease runs only on a change).
 *
 * The drawn angle is kept "unwrapped" (lap * 360 + angle), so easing from
 * 59 s to 1 min moves forward through 12 o'clock rather than all the way back.
 */

const SIZE = 200;
const C = SIZE / 2;
const R_FACE = 98;
const R_LABEL = 84;
const R_TICK = 74;
const R_SECTOR = 62;
const R_CENTER = 19;
/** Ease time for the hand and sector when the value changes. */
const EASE_MS = 260;
/**
 * A drag may run this far past either end of the range before the pointer and
 * the hand part company, so a small overshoot at 30 days comes straight back.
 */
const OVERSHOOT = 90;

/** Point at `angle` degrees clockwise from 12 o'clock, radius `r`. */
function polar(angle: number, r: number): [number, number] {
  const a = (angle * Math.PI) / 180;
  return [C + r * Math.sin(a), C - r * Math.cos(a)];
}

function sectorPath(angle: number): string {
  const [x, y] = polar(Math.min(angle, 359.999), R_SECTOR);
  const large = angle > 180 ? 1 : 0;
  return `M ${C} ${C} L ${C} ${C - R_SECTOR} A ${R_SECTOR} ${R_SECTOR} 0 ${large} 1 ${x.toFixed(3)} ${y.toFixed(3)} Z`;
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** The range of drawn positions that belong to a value's lap. */
function lapRange(seconds: number): [number, number] {
  const lap = lapOf(seconds);
  return [Math.max(MIN_POSITION, lap * 360), Math.min(MAX_POSITION, lap * 360 + 360)];
}

/** Ticks and numbers depend only on the unit, so they render once per unit. */
const Scale = memo(function Scale({ unit }: { unit: DialUnit }) {
  const s = SCALES[unit];
  const ticks = [];
  const labels = [];
  for (let i = 0; i < s.ticks; i++) {
    const v = (i * s.lap) / s.ticks;
    const angle = (i / s.ticks) * 360;
    const major = v % s.labelEvery === 0;
    const [x1, y1] = polar(angle, R_TICK);
    const [x2, y2] = polar(angle, R_TICK - (i === 0 ? 11 : major ? 9 : 4.5));
    ticks.push(
      <line
        key={i}
        x1={x1}
        y1={y1}
        x2={x2}
        y2={y2}
        className={i === 0 ? "stroke-accent" : major ? "stroke-foreground" : "stroke-foreground/35"}
        strokeWidth={i === 0 ? 2 : major ? 1.6 : 1}
        strokeLinecap="round"
      />,
    );
    if (major) {
      const [lx, ly] = polar(angle, R_LABEL);
      labels.push(
        <text
          key={i}
          x={lx}
          y={ly}
          textAnchor="middle"
          dominantBaseline="central"
          className={`text-[9.5px] tabular-nums ${
            i === 0 ? "fill-accent font-semibold" : "fill-muted font-medium"
          }`}
        >
          {/* 12 o'clock is where this lap hands over to the next unit */}
          {i === 0 ? s.top : v}
        </text>,
      );
    }
  }
  return (
    <>
      {ticks}
      {labels}
    </>
  );
});

export default function TimerDial({
  seconds,
  onChange,
}: {
  /** The selected duration, a value from the duration ladder. */
  seconds: number;
  onChange: (seconds: number) => void;
}) {
  const target = positionOf(seconds);
  const unit = unitOf(seconds);

  /** The position the hand and sector are drawn at (eases toward `target`). */
  const [shown, setShown] = useState(target);
  const [dragging, setDragging] = useState(false);
  /**
   * The unit showing and the one before it, so the old scale can turn away
   * while the new one turns in. `n` keys the animation so a quick back-and-
   * forth restarts it rather than stacking.
   */
  const [scales, setScales] = useState({ cur: unit, prev: null as DialUnit | null, dir: 1, n: 0 });
  if (scales.cur !== unit) {
    setScales({
      cur: unit,
      prev: scales.cur,
      dir: UNIT_ORDER.indexOf(unit) > UNIT_ORDER.indexOf(scales.cur) ? 1 : -1,
      n: scales.n + 1,
    });
  }

  const svgRef = useRef<SVGSVGElement>(null);
  const shownRef = useRef(target);
  const frame = useRef<number | null>(null);
  /** Drag state, in refs so rapid pointer events never read stale values. */
  const drag = useRef({ raw: 0, lastAngle: 0, value: seconds });

  useEffect(() => {
    shownRef.current = shown;
  }, [shown]);

  // Ease the hand and sector to the selected value whenever it changes (not mid-drag).
  useEffect(() => {
    if (dragging) return;
    if (frame.current) cancelAnimationFrame(frame.current);
    const from = shownRef.current;
    if (Math.abs(from - target) < 0.01) return;
    // With reduced motion the hand moves in a single frame.
    const duration = prefersReducedMotion() ? 0 : EASE_MS;
    const start = performance.now();
    const tick = (now: number) => {
      const t = duration ? Math.min(1, (now - start) / duration) : 1;
      const eased = 1 - Math.pow(1 - t, 3);
      setShown(from + (target - from) * eased);
      frame.current = t < 1 ? requestAnimationFrame(tick) : null;
    };
    frame.current = requestAnimationFrame(tick);
    return () => {
      if (frame.current) cancelAnimationFrame(frame.current);
      frame.current = null;
    };
  }, [target, dragging]);

  /** Pointer position -> [angle clockwise from 12, distance from centre] in SVG units. */
  function locate(e: React.PointerEvent): [number, number] | null {
    const svg = svgRef.current;
    if (!svg) return null;
    const box = svg.getBoundingClientRect();
    const scale = SIZE / box.width;
    const x = (e.clientX - box.left) * scale - C;
    const y = (e.clientY - box.top) * scale - C;
    const angle = ((Math.atan2(x, -y) * 180) / Math.PI + 360) % 360;
    return [angle, Math.hypot(x, y)];
  }

  /** Move to drag position `raw`: pick the value, draw the hand within its lap. */
  function follow(raw: number) {
    const d = drag.current;
    d.raw = clamp(raw, -OVERSHOOT, MAX_POSITION + OVERSHOOT);
    const p = clamp(d.raw, 0, MAX_POSITION);
    const next = settle(d.value, p);
    if (next !== d.value) {
      d.value = next;
      onChange(next);
    }
    const [lo, hi] = lapRange(next);
    setShown(clamp(p, lo, hi));
  }

  function onPointerDown(e: React.PointerEvent<SVGSVGElement>) {
    const hit = locate(e);
    // Only a press on the dial face starts a selection.
    if (!hit || hit[1] > R_FACE) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    if (frame.current) cancelAnimationFrame(frame.current);
    drag.current = { raw: 0, lastAngle: hit[0], value: seconds };
    setDragging(true);
    follow(positionForPress(seconds, hit[0]));
  }

  function onPointerMove(e: React.PointerEvent<SVGSVGElement>) {
    if (!dragging) return;
    const hit = locate(e);
    if (!hit) return;
    const d = drag.current;
    // The short way round, so crossing 12 o'clock is a small step, not a lap.
    const delta = angleDelta(d.lastAngle, hit[0]);
    d.lastAngle = hit[0];
    follow(d.raw + delta);
  }

  function endDrag(e: React.PointerEvent<SVGSVGElement>) {
    if (!dragging) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    setDragging(false); // the effect eases the hand onto the selected value
  }

  function onKeyDown(e: React.KeyboardEvent) {
    const by: Record<string, number> = {
      ArrowUp: 1,
      ArrowRight: 1,
      ArrowDown: -1,
      ArrowLeft: -1,
      PageUp: 5,
      PageDown: -5,
    };
    let next: number;
    if (e.key === "Home") next = MIN_SECONDS;
    else if (e.key === "End") next = MAX_SECONDS;
    else if (e.key in by) next = stepBy(seconds, by[e.key]);
    else return;
    e.preventDefault();
    if (next !== seconds) onChange(next);
  }

  const lapStart = lapOf(seconds) * 360;
  /** How much of this lap the sector covers, 0..360. */
  const sector = clamp(shown - lapStart, 0, 360);
  /** Where the hand points; it runs on smoothly through 12 o'clock. */
  const handAngle = ((shown % 360) + 360) % 360;
  const knob = polar(handAngle, R_SECTOR);
  const hand = polar(handAngle, R_SECTOR - 10);

  return (
    <div
      role="slider"
      tabIndex={0}
      aria-label="Timer duration"
      aria-valuemin={MIN_SECONDS}
      aria-valuemax={MAX_SECONDS}
      aria-valuenow={seconds}
      aria-valuetext={formatDial(seconds)}
      onKeyDown={onKeyDown}
      className="timer-dial-focus mx-auto aspect-square w-[min(100%,13.75rem,66vw,40vh)] rounded-full"
    >
      <svg
        ref={svgRef}
        viewBox={`0 0 ${SIZE} ${SIZE}`}
        className={`timer-dial-in h-full w-full touch-none select-none ${
          dragging ? "cursor-grabbing" : "cursor-pointer"
        }`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
      >
        <defs>
          <radialGradient id="timer-face" cx="50%" cy="38%" r="70%">
            <stop offset="0%" stopColor="rgba(255,255,255,0.075)" />
            <stop offset="100%" stopColor="rgba(255,255,255,0.02)" />
          </radialGradient>
        </defs>

        {/* Face */}
        <circle cx={C} cy={C} r={R_FACE} fill="url(#timer-face)" className="stroke-border-strong" strokeWidth={1} />

        {/* Scale: the outgoing unit turns away while the new one turns in */}
        <g aria-hidden>
          {scales.prev && (
            <g
              key={`out-${scales.n}`}
              className="timer-scale timer-scale-out"
              data-dir={scales.dir}
              onAnimationEnd={() =>
                setScales((x) => (x.n === scales.n ? { ...x, prev: null } : x))
              }
            >
              <Scale unit={scales.prev} />
            </g>
          )}
          <g
            key={`in-${scales.n}`}
            className={scales.n ? "timer-scale timer-scale-in" : "timer-scale"}
            data-dir={scales.dir}
          >
            <Scale unit={scales.cur} />
          </g>
        </g>

        {/* Track, completed lap, sector */}
        <circle cx={C} cy={C} r={R_SECTOR} className="fill-foreground/[0.04]" />
        <circle
          cx={C}
          cy={C}
          r={R_SECTOR}
          className="fill-accent-fill"
          opacity={lapStart > 0 ? 0.2 : 0}
          style={{ transition: "opacity 240ms ease-out" }}
        />
        {sector > 0.01 &&
          (sector >= 359.99 ? (
            <circle cx={C} cy={C} r={R_SECTOR} className="fill-accent-fill" opacity={0.92} />
          ) : (
            <path d={sectorPath(sector)} className="fill-accent-fill" opacity={0.92} />
          ))}

        {/* Hand + knob */}
        <line x1={C} y1={C} x2={hand[0]} y2={hand[1]} className="stroke-accent-ink/45" strokeWidth={1.5} strokeLinecap="round" />
        <circle
          cx={knob[0]}
          cy={knob[1]}
          r={dragging ? 7.5 : 6.5}
          className="fill-accent stroke-bg"
          strokeWidth={2.5}
          style={{ transition: "r 120ms ease-out" }}
        />

        {/* Centre */}
        <circle cx={C} cy={C} r={R_CENTER} className="fill-bg-elevated stroke-border-strong" strokeWidth={1} />
        <g
          transform={`translate(${C - 8} ${C - 8.5}) scale(0.667)`}
          className="stroke-accent"
          fill="none"
          strokeWidth={2.2}
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden
        >
          {/* timer glyph (24×24 grid) */}
          <path d="M10 2h4" />
          <path d="M12 14l3-3" />
          <circle cx="12" cy="14" r="8" />
        </g>
      </svg>
    </div>
  );
}
