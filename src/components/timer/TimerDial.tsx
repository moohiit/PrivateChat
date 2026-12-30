"use client";

import { memo, useEffect, useRef, useState } from "react";
import {
  SCALES,
  angleFor,
  continueDrag,
  formatDial,
  snap,
  valueAt,
  type DialValue,
} from "@/lib/duration";

/**
 * The circular timer dial: radial ticks, numbers, an accent sector that grows
 * clockwise from 12 o'clock, and a knob on its edge. Click or drag (mouse,
 * touch, pen) to pick a value; it is also a keyboard slider.
 *
 * The value is always a snapped step. While dragging, the sector follows the
 * pointer exactly and the value snaps under it; on release, and whenever the
 * value changes another way, the sector eases to the snapped position. That
 * easing runs only on a change; nothing animates while the dial is idle.
 */

const SIZE = 200;
const C = SIZE / 2;
const R_FACE = 98;
const R_LABEL = 84;
const R_TICK = 74;
const R_SECTOR = 62;
const R_CENTER = 19;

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

/** Ticks and numbers depend only on the scale, so they render once per unit. */
const Scale = memo(function Scale({ unit }: { unit: DialValue["unit"] }) {
  const s = SCALES[unit];
  const ticks = [];
  const labels = [];
  for (let i = 0; i < s.ticks; i++) {
    const v = (i * s.max) / s.ticks;
    const angle = (i / s.ticks) * 360;
    const major = v % s.labelEvery === 0;
    const [x1, y1] = polar(angle, R_TICK);
    const [x2, y2] = polar(angle, R_TICK - (major ? 9 : 4.5));
    ticks.push(
      <line
        key={i}
        x1={x1}
        y1={y1}
        x2={x2}
        y2={y2}
        className={major ? "stroke-foreground" : "stroke-foreground/35"}
        strokeWidth={major ? 1.6 : 1}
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
          className="fill-muted text-[9.5px] font-medium tabular-nums"
        >
          {v}
        </text>,
      );
    }
  }
  return (
    <g aria-hidden>
      {ticks}
      {labels}
    </g>
  );
});

export default function TimerDial({
  dial,
  onChange,
}: {
  dial: DialValue;
  onChange: (value: number) => void;
}) {
  const s = SCALES[dial.unit];
  const target = angleFor(dial);
  const minAngle = angleFor({ unit: dial.unit, value: s.min });

  /** The angle the sector is drawn at (eases toward `target`). */
  const [shown, setShown] = useState(target);
  const [dragging, setDragging] = useState(false);
  const svgRef = useRef<SVGSVGElement>(null);
  const lastRaw = useRef(target);
  const shownRef = useRef(target);
  const frame = useRef<number | null>(null);

  useEffect(() => {
    shownRef.current = shown;
  }, [shown]);

  // Ease the sector to the snapped value whenever it changes (not mid-drag).
  useEffect(() => {
    if (dragging) return;
    if (frame.current) cancelAnimationFrame(frame.current);
    const from = shownRef.current;
    if (Math.abs(from - target) < 0.01) return;
    // With reduced motion the sector moves in a single frame.
    const duration = prefersReducedMotion() ? 0 : 220;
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

  /** Pointer position → [angle clockwise from 12, distance from centre] in SVG units. */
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

  function apply(raw: number) {
    const clamped = Math.max(minAngle, Math.min(360, raw));
    lastRaw.current = raw;
    setShown(clamped);
    const v = valueAt(dial.unit, clamped);
    if (v !== dial.value) onChange(v);
  }

  function onPointerDown(e: React.PointerEvent<SVGSVGElement>) {
    const hit = locate(e);
    // Only a press on the dial face starts a selection.
    if (!hit || hit[1] > R_FACE) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    if (frame.current) cancelAnimationFrame(frame.current);
    setDragging(true);
    // A press near 12 o'clock means "the start", not "the end".
    apply(hit[0] > 355 ? 0 : hit[0]);
  }

  function onPointerMove(e: React.PointerEvent<SVGSVGElement>) {
    if (!dragging) return;
    const hit = locate(e);
    if (hit) apply(continueDrag(lastRaw.current, hit[0]));
  }

  function endDrag(e: React.PointerEvent<SVGSVGElement>) {
    if (!dragging) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    setDragging(false); // the effect eases the sector onto the snapped value
  }

  function onKeyDown(e: React.KeyboardEvent) {
    const big = s.step * (dial.unit === "hours" ? 3 : 5);
    const next: Record<string, number> = {
      ArrowUp: dial.value + s.step,
      ArrowRight: dial.value + s.step,
      ArrowDown: dial.value - s.step,
      ArrowLeft: dial.value - s.step,
      PageUp: dial.value + big,
      PageDown: dial.value - big,
      Home: s.min,
      End: s.max,
    };
    if (!(e.key in next)) return;
    e.preventDefault();
    const v = snap(dial.unit, next[e.key]);
    if (v !== dial.value) onChange(v);
  }

  const knob = polar(Math.max(shown, 0.001), R_SECTOR);
  const hand = polar(shown, R_SECTOR - 10);

  return (
    <div
      role="slider"
      tabIndex={0}
      aria-label={`Timer, in ${dial.unit}`}
      aria-valuemin={s.min}
      aria-valuemax={s.max}
      aria-valuenow={dial.value}
      aria-valuetext={formatDial(dial)}
      onKeyDown={onKeyDown}
      className="timer-dial-focus mx-auto aspect-square w-[min(100%,13.25rem,64vw,36vh)] rounded-full"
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

        <Scale unit={dial.unit} />

        {/* Track + sector */}
        <circle cx={C} cy={C} r={R_SECTOR} className="fill-foreground/[0.04]" />
        {shown > 0.01 &&
          (shown >= 359.99 ? (
            <circle cx={C} cy={C} r={R_SECTOR} className="fill-accent" opacity={0.92} />
          ) : (
            <path d={sectorPath(shown)} className="fill-accent" opacity={0.92} />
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
