import { DISAPPEAR_MAX_MS, DISAPPEAR_MIN_MS } from "./protocol";

/**
 * Durations for the disappearing-message timer picker. Pure functions only,
 * so scripts/duration-check.ts can test them without a browser.
 *
 * The picker holds one value: a whole number of seconds. Everything shown
 * (the number, the unit, the dial's scale and where its hand points) is
 * derived from it.
 *
 * The dial is one continuous instrument that turns through four laps:
 *
 *   lap 0  seconds   5 .. 59 s    6° a second
 *   lap 1  minutes   1 .. 59 min  6° a minute
 *   lap 2  hours     1 .. 23 h    15° an hour
 *   lap 3  days      1 .. 30 d    12° a day (30 d is a full turn, the limit)
 *
 * Turning clockwise past 12 o'clock rolls into the next lap (59 s -> 1 min),
 * anticlockwise back into the previous one (1 min -> 59 s). A value's place on
 * the dial is its "position": degrees from the start of lap 0, unwrapped, so
 * position = lap * 360 + angle within the lap. All of these are integers.
 */

export type DialUnit = "seconds" | "minutes" | "hours" | "days";

export type UnitScale = {
  unit: DialUnit;
  /** The unit as the readout shows it ("SEC"). */
  short: string;
  /** For screen readers and the readout's full text ("15 minutes"). */
  word: string;
  /** Seconds in one of this unit. */
  seconds: number;
  /** Units in a full turn of the dial. */
  lap: number;
  /** Smallest and largest selectable value on this lap. */
  first: number;
  last: number;
  /** Tick marks in a turn, and which values get a number. */
  ticks: number;
  labelEvery: number;
  /** The number at 12 o'clock: where this lap hands over (or the limit). */
  top: string;
};

export const SCALES: Record<DialUnit, UnitScale> = {
  seconds: { unit: "seconds", short: "SEC", word: "second", seconds: 1, lap: 60, first: 5, last: 59, ticks: 60, labelEvery: 5, top: "1m" },
  minutes: { unit: "minutes", short: "MIN", word: "minute", seconds: 60, lap: 60, first: 1, last: 59, ticks: 60, labelEvery: 5, top: "1h" },
  hours: { unit: "hours", short: "HOUR", word: "hour", seconds: 3_600, lap: 24, first: 1, last: 23, ticks: 48, labelEvery: 3, top: "1d" },
  days: { unit: "days", short: "DAY", word: "day", seconds: 86_400, lap: 30, first: 1, last: 30, ticks: 60, labelEvery: 5, top: "30" },
};

export const UNIT_ORDER: DialUnit[] = ["seconds", "minutes", "hours", "days"];

/** Every value the dial can select, in seconds, shortest first. */
export const STEPS: readonly number[] = UNIT_ORDER.flatMap((u) => {
  const s = SCALES[u];
  return Array.from({ length: s.last - s.first + 1 }, (_, i) => (s.first + i) * s.seconds);
});

export const MIN_SECONDS = STEPS[0];
export const MAX_SECONDS = STEPS[STEPS.length - 1];
/** Where a fresh picker starts when no timer is set: on the seconds lap. */
export const DEFAULT_SECONDS = 30;

export function unitOf(seconds: number): DialUnit {
  return seconds < 60 ? "seconds" : seconds < 3_600 ? "minutes" : seconds < 86_400 ? "hours" : "days";
}

export function lapOf(seconds: number): number {
  return UNIT_ORDER.indexOf(unitOf(seconds));
}

/** The number and unit to show: 120 -> { value: 2, unit: "minutes" }. */
export function readout(seconds: number): { value: number; unit: DialUnit } {
  const unit = unitOf(seconds);
  return { value: Math.round(seconds / SCALES[unit].seconds), unit };
}

/** "15 minutes", "1 day": the readout in words. */
export function formatDial(seconds: number): string {
  const { value, unit } = readout(seconds);
  const w = SCALES[unit].word;
  return `${value} ${value === 1 ? w : `${w}s`}`;
}

/** Unwrapped degrees from the start of lap 0 (see the comment at the top). */
export function positionOf(seconds: number): number {
  const { value, unit } = readout(seconds);
  const s = SCALES[unit];
  return lapOf(seconds) * 360 + (value * 360) / s.lap;
}

export const MIN_POSITION = positionOf(MIN_SECONDS); // 30
export const MAX_POSITION = positionOf(MAX_SECONDS); // 1440

/** The selectable value nearest a duration in seconds (ties go up). */
export function nearestStep(seconds: number): number {
  if (seconds <= MIN_SECONDS) return MIN_SECONDS;
  if (seconds >= MAX_SECONDS) return MAX_SECONDS;
  const i = STEPS.findIndex((s) => s >= seconds);
  const below = STEPS[i - 1];
  return seconds - below < STEPS[i] - seconds ? below : STEPS[i];
}

/** `by` steps along the ladder (crossing units freely), kept within it. */
export function stepBy(seconds: number, by: number): number {
  const i = Math.min(STEPS.length - 1, Math.max(0, STEPS.indexOf(nearestStep(seconds)) + by));
  return STEPS[i];
}

/** The value whose position is nearest `p` (degrees, unwrapped). */
export function stepAt(p: number): number {
  let best = STEPS[0];
  let dist = Infinity;
  for (const s of STEPS) {
    const d = Math.abs(positionOf(s) - p);
    if (d < dist) {
      best = s;
      dist = d;
    }
  }
  return best;
}

/**
 * How far past the halfway point between two steps the pointer must go before
 * the value changes. It keeps a pointer resting on a boundary (59 s | 1 min)
 * from flickering between the two.
 */
export const HYSTERESIS_DEG = 1.5;

/** The value for a drag at position `p`, starting from `current`. */
export function settle(current: number, p: number): number {
  const next = stepAt(p);
  if (next === current) return current;
  const pc = positionOf(current);
  const half = Math.abs(positionOf(next) - pc) / 2;
  return Math.abs(p - pc) > half + HYSTERESIS_DEG ? next : current;
}

/** How close to 12 o'clock a press counts as "on the seam" between laps. */
const SEAM_DEG = 10;

/**
 * Where a press at `angle` (0..360, clockwise from 12) lands, while the dial
 * shows `current`: on the lap now showing, so a click changes the number but
 * never the unit. A press on the seam at 12 o'clock goes to the end of the lap
 * the hand is nearer, so pressing the knob at 30 days (or at 59 s) keeps it
 * there instead of jumping to the other end of the lap.
 */
export function positionForPress(current: number, angle: number): number {
  const unit = unitOf(current);
  const s = SCALES[unit];
  const base = lapOf(current) * 360;
  const nearEnd = positionOf(current) - base > 180;
  let a = angle;
  if (nearEnd && a < SEAM_DEG) a = 360;
  else if (!nearEnd && a > 360 - SEAM_DEG) a = 0;
  const lo = positionOf(s.first * s.seconds);
  const hi = positionOf(s.last * s.seconds);
  return Math.min(hi, Math.max(lo, base + a));
}

/**
 * Turn the pointer's change of angle into a change of position. The change is
 * taken the short way round, so 359° -> 1° is +2°, not -358°.
 */
export function angleDelta(from: number, to: number): number {
  return ((((to - from) % 360) + 540) % 360) - 180;
}

/** Saved timer (ms, 0 = off) -> picker value. Off opens on the seconds lap. */
export function fromTtl(ttl: number): number {
  if (!(ttl > 0)) return DEFAULT_SECONDS;
  return nearestStep(Math.round(ttl / 1000));
}

/** Picker value -> the timer the server takes (ms, 5 s .. 30 days). */
export function toTtl(seconds: number): number {
  return Math.min(DISAPPEAR_MAX_MS, Math.max(DISAPPEAR_MIN_MS, seconds * 1000));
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
