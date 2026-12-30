/**
 * Checks the timer picker's duration rules (src/lib/duration.ts): every value
 * the dial can produce is one the server accepts, saved timers map onto the
 * dial, drags do not jump across 12 o'clock, and the labels read right.
 * Run: npx tsx scripts/duration-check.ts
 */
import { DISAPPEAR_MAX_MS, DISAPPEAR_MIN_MS } from "../src/lib/protocol";
import {
  SCALES,
  UNIT_ORDER,
  angleFor,
  changeUnit,
  continueDrag,
  formatDial,
  formatDuration,
  fromTtl,
  snap,
  toTtl,
  valueAt,
} from "../src/lib/duration";

let pass = 0;
let fail = 0;
function check(name: string, ok: boolean) {
  console.log(`${ok ? "✓" : "✗"} ${name}`);
  if (ok) pass++;
  else fail++;
}

// Every value on every scale, at every angle, is within the server's range.
let allValid = true;
for (const u of UNIT_ORDER) {
  for (let a = 0; a <= 360; a += 0.5) {
    const ttl = toTtl({ unit: u, value: valueAt(u, a) });
    if (ttl < DISAPPEAR_MIN_MS || ttl > DISAPPEAR_MAX_MS) allValid = false;
  }
}
check("every dial position is a timer the server accepts (5 s .. 30 days)", allValid);

check("seconds move in 5 s steps", snap("seconds", 12) === 10 && snap("seconds", 13) === 15);
check("nothing below a scale's minimum", snap("seconds", 0) === 5 && snap("minutes", 0) === 1);
check("nothing above a scale's maximum", snap("days", 99) === 30 && snap("hours", 30) === 24);
check("a full turn of days is the 30-day limit", toTtl({ unit: "days", value: SCALES.days.max }) === DISAPPEAR_MAX_MS);

check("5 s opens on the seconds scale", JSON.stringify(fromTtl(5_000)) === '{"unit":"seconds","value":5}');
check("1 h opens as 60 minutes", JSON.stringify(fromTtl(3_600_000)) === '{"unit":"minutes","value":60}');
check("7 days opens on the days scale", JSON.stringify(fromTtl(604_800_000)) === '{"unit":"days","value":7}');
check("off opens at 5 minutes", JSON.stringify(fromTtl(0)) === '{"unit":"minutes","value":5}');
check("an uneven old value goes to the nearest step (90 min -> 2 h)", JSON.stringify(fromTtl(5_400_000)) === '{"unit":"hours","value":2}');
check("round trip: common timers open where they were saved",
  [5_000, 60_000, 300_000, 900_000, 3_600_000, 21_600_000, 86_400_000, 604_800_000]
    .every((t) => toTtl(fromTtl(t)) === t));

check("15 min sits at a quarter turn", angleFor({ unit: "minutes", value: 15 }) === 90);
check("half a turn of hours is 12", valueAt("hours", 180) === 12);
check("switching 15 min to hours keeps the closest value (1 h)", changeUnit({ unit: "minutes", value: 15 }, "hours").value === 1);
check("switching 2 h to minutes is 60 (the scale's end)", changeUnit({ unit: "hours", value: 2 }, "minutes").value === 60);

check("dragging past 12 from the end stays full", continueDrag(350, 5) === 360);
check("dragging back past 12 from the start stays empty", continueDrag(10, 355) === 0);
check("an ordinary drag follows the pointer", continueDrag(100, 120) === 120);

check("readout: singular and plural", formatDial({ unit: "minutes", value: 1 }) === "1 minute" && formatDial({ unit: "seconds", value: 30 }) === "30 seconds");
check("button labels", [5_000, 900_000, 3_600_000, 259_200_000, 5_400_000].map(formatDuration).join("|") === "5s|15 min|1h|3d|1h 30m");

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
