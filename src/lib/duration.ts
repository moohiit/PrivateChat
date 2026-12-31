import { DISAPPEAR_MAX_MS, DISAPPEAR_MIN_MS } from "./protocol";

export type DialUnit = "seconds" | "minutes" | "hours" | "days";

export type UnitScale = {
  unit: DialUnit;
  label: string;
  short: string;
  word: string;
  seconds: number;
  lap: number;
  first: number;
  last: number;
  ticks: number;
  labelEvery: number;
  top: string;
};

export const SCALES: Record<DialUnit, UnitScale> = {
  seconds: { unit: "seconds", label: "Sec", short: "SEC", word: "second", seconds: 1, lap: 60, first: 5, last: 59, ticks: 60, labelEvery: 5, top: "1m" },
  minutes: { unit: "minutes", label: "Min", short: "MIN", word: "minute", seconds: 60, lap: 60, first: 1, last: 59, ticks: 60, labelEvery: 5, top: "1h" },
  hours: { unit: "hours", label: "Hours", short: "HOUR", word: "hour", seconds: 3_600, lap: 24, first: 1, last: 23, ticks: 48, labelEvery: 3, top: "1d" },
  days: { unit: "days", label: "Days", short: "DAY", word: "day", seconds: 86_400, lap: 30, first: 1, last: 30, ticks: 60, labelEvery: 5, top: "30" },
};

export const UNIT_ORDER: DialUnit[] = ["seconds", "minutes", "hours", "days"];

export const STEPS: readonly number[] = UNIT_ORDER.flatMap((u) => {
  const s = SCALES[u];
  return Array.from({ length: s.last - s.first + 1 }, (_, i) => (s.first + i) * s.seconds);
});

export const MIN_SECONDS = STEPS[0];
export const MAX_SECONDS = STEPS[STEPS.length - 1];
export const DEFAULT_SECONDS = 30;

export function unitOf(seconds: number): DialUnit {
  return seconds < 60 ? "seconds" : seconds < 3_600 ? "minutes" : seconds < 86_400 ? "hours" : "days";
}

export function lapOf(seconds: number): number {
  return UNIT_ORDER.indexOf(unitOf(seconds));
}

export function readout(seconds: number): { value: number; unit: DialUnit } {
  const unit = unitOf(seconds);
  return { value: Math.round(seconds / SCALES[unit].seconds), unit };
}

export function formatDial(seconds: number): string {
  const { value, unit } = readout(seconds);
  const w = SCALES[unit].word;
  return `${value} ${value === 1 ? w : `${w}s`}`;
}

export function positionOf(seconds: number): number {
  const { value, unit } = readout(seconds);
  const s = SCALES[unit];
  return lapOf(seconds) * 360 + (value * 360) / s.lap;
}

export const MIN_POSITION = positionOf(MIN_SECONDS); // 30
export const MAX_POSITION = positionOf(MAX_SECONDS); // 1440

export function nearestStep(seconds: number): number {
  if (seconds <= MIN_SECONDS) return MIN_SECONDS;
  if (seconds >= MAX_SECONDS) return MAX_SECONDS;
  const i = STEPS.findIndex((s) => s >= seconds);
  const below = STEPS[i - 1];
  return seconds - below < STEPS[i] - seconds ? below : STEPS[i];
}

export function stepBy(seconds: number, by: number): number {
  const i = Math.min(STEPS.length - 1, Math.max(0, STEPS.indexOf(nearestStep(seconds)) + by));
  return STEPS[i];
}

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


export const HYSTERESIS_DEG = 1.5;

export function settle(current: number, p: number): number {
  const next = stepAt(p);
  if (next === current) return current;
  const pc = positionOf(current);
  const half = Math.abs(positionOf(next) - pc) / 2;
  return Math.abs(p - pc) > half + HYSTERESIS_DEG ? next : current;
}

const SEAM_DEG = 10;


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


export function angleDelta(from: number, to: number): number {
  return ((((to - from) % 360) + 540) % 360) - 180;
}

// Switch the dial to another unit, keeping the hand where it is: the same
// fraction of a turn on the new unit's scale (15 min, a quarter turn -> 6 h).
export function switchUnit(seconds: number, unit: DialUnit): number {
  if (unitOf(seconds) === unit) return seconds;
  const from = readout(seconds);
  const turn = from.value / SCALES[from.unit].lap;
  const s = SCALES[unit];
  const value = Math.min(s.last, Math.max(s.first, Math.round(turn * s.lap)));
  return value * s.seconds;
}

export function fromTtl(ttl: number): number {
  if (!(ttl > 0)) return DEFAULT_SECONDS;
  return nearestStep(Math.round(ttl / 1000));
}

export function toTtl(seconds: number): number {
  return Math.min(DISAPPEAR_MAX_MS, Math.max(DISAPPEAR_MIN_MS, seconds * 1000));
}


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

/** A disappearing timer as the chat shows it: "24h" for a day, else as formatDuration. */
export function formatTimer(ms: number): string {
  return ms === 86_400_000 ? "24h" : formatDuration(ms);
}
