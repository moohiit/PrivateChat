import { DISAPPEAR_MAX_MS, DISAPPEAR_MIN_MS } from "./protocol";

/**
 * Durations for the disappearing-message timer picker. Pure functions only,
 * so scripts/duration-check.ts can test them without a browser.
 *
 * The dial shows one scale at a time. A full turn is 60 seconds, 60 minutes,
 * 24 hours or 30 days, and each scale moves in its own step, so every value
 * the dial can produce is one the server accepts (5 s .. 30 days).
 */

export type DialUnit = "seconds" | "minutes" | "hours" | "days";

export type UnitScale = {
  unit: DialUnit;
  /** Tab label. */
  label: string;
  /** Singular word for the big readout ("15 minutes"). */
  word: string;
  ms: number;
  /** A full turn of the dial, in this unit. */
  max: number;
  /** Smallest selectable value, and the increment between values. */
  min: number;
  step: number;
  /** Tick marks around the dial, and which values get a number. */
  ticks: number;
  labelEvery: number;
};

export const SCALES: Record<DialUnit, UnitScale> = {
  seconds: {
    unit: "seconds",
    label: "Sec",
    word: "second",
    ms: 1_000,
    max: 60,
    min: 5,
    step: 5,
    ticks: 60,
    labelEvery: 5,
  },
  minutes: {
    unit: "minutes",
    label: "Min",
    word: "minute",
    ms: 60_000,
    max: 60,
    min: 1,
    step: 1,
    ticks: 60,
    labelEvery: 5,
  },
  hours: {
    unit: "hours",
    label: "Hours",
    word: "hour",
    ms: 3_600_000,
    max: 24,
    min: 1,
    step: 1,
    ticks: 48,
    labelEvery: 3,
  },
  days: {
    unit: "days",
    label: "Days",
    word: "day",
    ms: 86_400_000,
    max: 30,
    min: 1,
    step: 1,
    ticks: 60,
    labelEvery: 5,
  },
};

export const UNIT_ORDER: DialUnit[] = ["seconds", "minutes", "hours", "days"];

/** A position on the dial: a unit and a whole number of steps in it. */
export type DialValue = { unit: DialUnit; value: number };

/** Round to the unit's step and keep within its min..max. */
export function snap(unit: DialUnit, raw: number): number {
  const s = SCALES[unit];
  const stepped = Math.round(raw / s.step) * s.step;
  return Math.min(s.max, Math.max(s.min, stepped));
}

export function toTtl({ unit, value }: DialValue): number {
  const ttl = value * SCALES[unit].ms;
  return Math.min(DISAPPEAR_MAX_MS, Math.max(DISAPPEAR_MIN_MS, ttl));
}

/**
 * The dial position that shows a timer. The scale is the smallest one the
 * timer fits on; a value the dial cannot show exactly (set before the dial
 * existed, such as 90 minutes) goes to the nearest one it can.
 */
export function fromTtl(ttl: number): DialValue {
  if (!(ttl > 0)) return { unit: "minutes", value: 5 };
  const unit: DialUnit =
    ttl < 60_000
      ? "seconds"
      : ttl <= 3_600_000
        ? "minutes"
        : ttl <= 86_400_000
          ? "hours"
          : "days";
  return { unit, value: snap(unit, ttl / SCALES[unit].ms) };
}

/** Move to another scale, keeping the duration as close as that scale allows. */
export function changeUnit(current: DialValue, unit: DialUnit): DialValue {
  const ms = current.value * SCALES[current.unit].ms;
  return { unit, value: snap(unit, ms / SCALES[unit].ms) };
}

/** Degrees clockwise from 12 o'clock for a value on its scale. */
export function angleFor({ unit, value }: DialValue): number {
  return (value / SCALES[unit].max) * 360;
}

/** The value at an angle (degrees clockwise from 12 o'clock), snapped. */
export function valueAt(unit: DialUnit, angle: number): number {
  return snap(unit, (angle / 360) * SCALES[unit].max);
}

/**
 * Follow a drag around the dial without jumping across 12 o'clock: from the
 * end of the scale the dial stays full, from the start it stays empty, until
 * the pointer comes back round.
 */
export function continueDrag(previous: number, next: number): number {
  if (previous > 270 && next < 90) return 360;
  if (previous < 90 && next > 270) return 0;
  return next;
}

/** "15 minutes", "1 hour": the big readout in the picker. */
export function formatDial({ unit, value }: DialValue): string {
  const w = SCALES[unit].word;
  return `${value} ${value === 1 ? w : `${w}s`}`;
}

/**
 * Short label for a timer: "45s", "15 min", "2h", "3d", or the two largest
 * parts of an uneven value ("1h 30m"). Used on the Custom button and in a
 * message's tooltip.
 */
export function formatDuration(ms: number): string {
  const total = Math.round(ms / 1000);
  const d = Math.floor(total / 86_400);
  const h = Math.floor((total % 86_400) / 3_600);
  const m = Math.floor((total % 3_600) / 60);
  const s = total % 60;
  if (!d && !h && !m) return `${s}s`;
  if (!d && !h && !s) return `${m} min`;
  const parts: string[] = [];
  if (d) parts.push(`${d}d`);
  if (h) parts.push(`${h}h`);
  if (m) parts.push(`${m}m`);
  if (s) parts.push(`${s}s`);
  return parts.slice(0, 2).join(" ");
}

/** Quick choices inside the picker. */
export const PICKER_PRESETS: { label: string; dial: DialValue }[] = [
  { label: "5s", dial: { unit: "seconds", value: 5 } },
  { label: "1 min", dial: { unit: "minutes", value: 1 } },
  { label: "5 min", dial: { unit: "minutes", value: 5 } },
  { label: "15 min", dial: { unit: "minutes", value: 15 } },
  { label: "30 min", dial: { unit: "minutes", value: 30 } },
  { label: "60 min", dial: { unit: "minutes", value: 60 } },
];
