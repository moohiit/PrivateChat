/**
 * Checks the timer picker's duration rules (src/lib/duration.ts): one value in
 * seconds, a continuous dial that rolls seconds -> minutes -> hours -> days and
 * back, drags that survive 12 o'clock and do not flicker on a boundary, and
 * only values the server accepts.
 * Run: npx tsx scripts/duration-check.ts
 */
import { DISAPPEAR_MAX_MS, DISAPPEAR_MIN_MS } from "../src/lib/protocol";
import {
  MAX_POSITION,
  MAX_SECONDS,
  MIN_SECONDS,
  STEPS,
  angleDelta,
  formatDial,
  formatDuration,
  fromTtl,
  lapOf,
  positionForPress,
  positionOf,
  readout,
  settle,
  stepAt,
  stepBy,
  switchUnit,
  toTtl,
} from "../src/lib/duration";

let pass = 0;
let fail = 0;
function check(name: string, ok: boolean, detail = "") {
  console.log(`${ok ? "✓" : "✗"} ${name}${!ok && detail ? `  (${detail})` : ""}`);
  if (ok) pass++;
  else fail++;
}
const show = (s: number) => {
  const { value, unit } = readout(s);
  return `${value} ${unit}`;
};

// --- the ladder -------------------------------------------------------------
check("every selectable value is a timer the server accepts (5 s .. 30 days)",
  STEPS.every((s) => toTtl(s) === s * 1000 && s * 1000 >= DISAPPEAR_MIN_MS && s * 1000 <= DISAPPEAR_MAX_MS));
check("the ladder is integer seconds, strictly increasing",
  STEPS.every((s, i) => Number.isInteger(s) && (i === 0 || s > STEPS[i - 1])));
check("ends: 5 s and 30 days", MIN_SECONDS === 5 && MAX_SECONDS === 30 * 86_400);
check("positions are integers and increase with the value",
  STEPS.every((s, i) => Number.isInteger(positionOf(s)) && (i === 0 || positionOf(s) > positionOf(STEPS[i - 1]))));
check("each unit is one lap: 59 s, 59 min, 23 h end just before 12 o'clock",
  positionOf(59) === 354 && positionOf(59 * 60) === 714 && positionOf(23 * 3600) === 1065);
check("30 days is a full fourth lap (the limit, at 12 o'clock)", MAX_POSITION === 1440);
check("canonical values: 30 SEC, 15 MIN, 12 HOUR, 7 DAY",
  [30, 900, 43_200, 604_800].map(show).join("|") === "30 seconds|15 minutes|12 hours|7 days");

// --- forward and reverse transitions (one step) -----------------------------
const up = (s: number) => show(stepBy(s, 1));
const down = (s: number) => show(stepBy(s, -1));
check("58 SEC -> 59 SEC", up(58) === "59 seconds");
check("59 SEC -> 1 MIN", up(59) === "1 minutes");
check("59 MIN -> 1 HOUR", up(59 * 60) === "1 hours");
check("22 HOUR -> 23 HOUR", up(22 * 3600) === "23 hours");
check("23 HOUR -> 1 DAY (24 hours is 1 day)", up(23 * 3600) === "1 days");
check("1 MIN -> 59 SEC", down(60) === "59 seconds");
check("1 HOUR -> 59 MIN", down(3600) === "59 minutes");
check("1 DAY -> 23 HOUR", down(86_400) === "23 hours");
check("stops at 30 days, never wraps to seconds", stepBy(MAX_SECONDS, 1) === MAX_SECONDS && stepBy(MAX_SECONDS, 5) === MAX_SECONDS);
check("stops at 5 s, never zero or negative", stepBy(MIN_SECONDS, -1) === MIN_SECONDS && stepBy(7, -10) === MIN_SECONDS);

// --- simulated drags (the same model TimerDial runs on pointer angles) ------
/** Feed pointer angles to the drag model; returns every value it selected. */
function drag(start: number, angles: number[]) {
  const clampRaw = (r: number) => Math.min(MAX_POSITION + 90, Math.max(-90, r));
  const at = (r: number) => Math.min(MAX_POSITION, Math.max(0, r));
  let raw = clampRaw(positionForPress(start, angles[0]));
  let last = angles[0];
  let value = settle(start, at(raw));
  const seen = [value];
  for (const a of angles.slice(1)) {
    raw = clampRaw(raw + angleDelta(last, a));
    last = a;
    const next = settle(value, at(raw));
    if (next !== value) seen.push(next);
    value = next;
  }
  return { value, seen };
}
/** Pointer angles turning `turns` times from `from` degrees, in `step`° moves. */
function turn(from: number, turns: number, step: number) {
  const out: number[] = [];
  const n = Math.round((Math.abs(turns) * 360) / step);
  for (let i = 0; i <= n; i++) out.push((((from + Math.sign(turns) * i * step) % 360) + 360) % 360);
  return out;
}
const inOrder = (seen: number[], want: number[]) =>
  want.every((s, i) => seen.indexOf(s) >= 0 && (i === 0 || seen.indexOf(s) > seen.indexOf(want[i - 1])));

const cw = drag(30, turn(180, 3.5, 2));
check("one clockwise drag runs seconds -> minutes -> hours -> days", lapOf(cw.value) === 3, show(cw.value));
check("...through 59 SEC, 1 MIN, 59 MIN, 1 HOUR, 23 HOUR, 1 DAY in order",
  inOrder(cw.seen, [59, 60, 3540, 3600, 82_800, 86_400]));
check("...and the value only ever goes up", cw.seen.every((s, i) => i === 0 || s > cw.seen[i - 1]));

const ccw = drag(cw.value, turn(180, -3.5, 2));
check("one anticlockwise drag runs back days -> hours -> minutes -> seconds", lapOf(ccw.value) === 0, show(ccw.value));
check("...through 1 DAY > 23 HOUR, 1 HOUR > 59 MIN, 1 MIN > 59 SEC",
  inOrder(ccw.seen, [86_400, 82_800, 3600, 3540, 60, 59]));

const across = drag(50, [300, 330, 350, 359, 1, 5, 20]);
check("crossing 359° -> 0° is a small step forward, not a reverse lap", lapOf(across.value) === 1 && across.value <= 5 * 60, show(across.value));
check("angleDelta takes the short way", angleDelta(359, 1) === 2 && angleDelta(1, 359) === -2 && angleDelta(90, 100) === 10);

const fast = drag(30, turn(0, 2.5, 40));
check("fast movement (40° jumps) still lands on the hours lap", lapOf(fast.value) === 2, show(fast.value));
const slow = drag(30, turn(0, 1.2, 0.25));
check("slow movement (0.25° moves) rolls into minutes", lapOf(slow.value) === 1, show(slow.value));

// A pointer jiggling on the 59 s | 1 min boundary.
const jiggle = drag(59, [354, 359.2, 0.8, 359.4, 0.6, 359.1, 0.9, 359.3]);
check("a pointer resting on the 59 s | 1 min boundary does not flicker", jiggle.seen.length === 1, jiggle.seen.map(show).join(" > "));
const cross = drag(59, [354, 358, 2, 6, 2, 358, 354]);
check("a real crossing still rolls over and back", cross.seen.map(show).join(">") === "59 seconds>1 minutes>59 seconds", cross.seen.map(show).join(" > "));
check("hysteresis is small: 2° past 12 is enough either way", settle(59, 362) === 60 && settle(60, 358) === 59);

const past = drag(29 * 86_400, [330, 350, 359, 10, 60, 120, 60, 10, 340]);
check("dragging past 30 days holds at 30 days", past.seen.includes(MAX_SECONDS));
check("...and coming back comes straight off the limit", past.value < MAX_SECONDS && lapOf(past.value) === 3, show(past.value));
const below = drag(10, [60, 20, 5, 340, 300]);
check("dragging below 5 s holds at 5 s (never wraps to days)", below.value === MIN_SECONDS, show(below.value));

check("a click stays on the unit showing (minutes lap, 90° = 15 min)", stepAt(positionForPress(600, 90)) === 900);
check("a click on the hours lap at 180° is 12 hours", stepAt(positionForPress(7200, 180)) === 43_200);
check("pressing the knob at 30 days (12 o'clock) keeps 30 days",
  [358, 0, 2].every((a) => stepAt(positionForPress(MAX_SECONDS, a)) === MAX_SECONDS));
check("pressing at 12 o'clock on a lap's start keeps its first value (1 h)",
  [358, 0, 2].every((a) => stepAt(positionForPress(3600, a)) === 3600));
check("pressing at 12 o'clock at 59 s keeps 59 s", stepAt(positionForPress(59, 1)) === 59);

// --- unit buttons ------------------------------------------------------------
check("unit button keeps the hand: 15 min (quarter turn) -> 6 HOUR", switchUnit(900, "hours") === 6 * 3600);
check("unit button: 30 SEC -> 30 MIN -> 12 HOUR -> 15 DAY",
  switchUnit(30, "minutes") === 1800 && switchUnit(1800, "hours") === 12 * 3600 && switchUnit(12 * 3600, "days") === 15 * 86_400);
check("unit button clamps to the unit's range (59 min -> 23 h, 1 day -> 5 s)",
  switchUnit(59 * 60, "hours") === 23 * 3600 && switchUnit(86_400, "seconds") === 5);
check("unit button on the unit already showing changes nothing", switchUnit(900, "minutes") === 900);
check("every unit button result is a value on the ladder",
  STEPS.every((v) => (["seconds", "minutes", "hours", "days"] as const).every((u) => STEPS.includes(switchUnit(v, u)))));

// --- saved timers and labels ------------------------------------------------
check("off opens on the seconds lap (30 s)", fromTtl(0) === 30);
check("presets open where they were saved: 5 s, 1 h, 24 h, 7 d",
  [5_000, 3_600_000, 86_400_000, 604_800_000].every((t) => toTtl(fromTtl(t)) === t));
check("a saved value off the ladder goes to the nearest step (90 s -> 2 min)", fromTtl(90_000) === 120);
check("readout in words: singular and plural", formatDial(60) === "1 minute" && formatDial(30) === "30 seconds" && formatDial(86_400) === "1 day");
check("button labels", [5_000, 900_000, 3_600_000, 259_200_000, 5_400_000].map(formatDuration).join("|") === "5s|15 min|1h|3d|1h 30m");

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
