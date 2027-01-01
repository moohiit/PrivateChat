/**
 * Personal profile details: rules shared by the browser and the API.
 * No imports, so both sides can use it.
 */

export const GENDERS = ["male", "female", "trans", "undisclosed"] as const;
export type Gender = (typeof GENDERS)[number];

export const GENDER_LABELS: Record<Gender, string> = {
  male: "Male",
  female: "Female",
  trans: "Trans",
  undisclosed: "Prefer not to describe",
};

export function isGender(value: unknown): value is Gender {
  return typeof value === "string" && (GENDERS as readonly string[]).includes(value);
}

export const MIN_DOB = "1900-01-01";

/** Today as YYYY-MM-DD in local time (the date input's own format). */
export function todayIso(now = new Date()): string {
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${now.getFullYear()}-${m}-${d}`;
}

/**
 * A real calendar date between 1900-01-01 and today. "Today" allows a day of
 * slack, since the browser's day can be ahead of the server's.
 */
export function isValidDob(value: unknown, now = Date.now()): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  const t = Date.UTC(y, m - 1, d);
  const back = new Date(t);
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== m - 1 || back.getUTCDate() !== d) return false;
  return value >= MIN_DOB && t <= now + 24 * 60 * 60 * 1000;
}

/** "14 March 1998" for a YYYY-MM-DD date, without time-zone shifts. */
export function formatDob(value: string): string {
  const [y, m, d] = value.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString(undefined, {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
}

/* ---------------------------------- About --------------------------------- */

export const MAX_ABOUT = 200;
/** How many times the About text can change in any 24 hours. */
export const ABOUT_EDITS_PER_DAY = 3;
export const ABOUT_WINDOW_MS = 24 * 60 * 60 * 1000;

/** Trim, fold runs of blank lines, keep at most MAX_ABOUT characters' worth. */
export function normalizeAbout(value: string): string {
  return value.replace(/\r\n?/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

/**
 * The About edits still inside the last 24 hours, how many more are allowed
 * now, and (when none are) when the next one is: 24 hours after the oldest
 * edit in the window.
 */
export function aboutAllowance(
  edits: readonly number[],
  now: number,
): { recent: number[]; remaining: number; retryAt: number | null } {
  const recent = edits.filter((t) => Number.isFinite(t) && now - t < ABOUT_WINDOW_MS && t <= now).sort((a, b) => a - b);
  const remaining = Math.max(0, ABOUT_EDITS_PER_DAY - recent.length);
  const retryAt = remaining > 0 ? null : recent[recent.length - ABOUT_EDITS_PER_DAY] + ABOUT_WINDOW_MS;
  return { recent, remaining, retryAt };
}
