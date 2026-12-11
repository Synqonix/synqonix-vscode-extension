/** What people type when editing a task, turned into what the API takes. No VS Code needed. */

export type Parsed<T> = { ok: true; value: T } | { ok: false; reason: string };

const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const pad = (n: number) => String(n).padStart(2, "0");
const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);

/** Words that clear a field. */
const CLEAR = new Set(["", "none", "clear", "-", "no", "remove"]);

export const DATE_HELP = "2026-12-24, today, tomorrow, fri, +3d, +2w, or none to clear";

/**
 * A date as typed: `2026-12-24`, `today`, `tomorrow`, `yesterday`, a weekday (`fri`: the next one, never today),
 * `+3d`, `+2w`, or `none` to clear. `today` is passed in so the result never depends on the clock of the test.
 * The value is `YYYY-MM-DD`, or null to clear.
 */
export function parseDateInput(raw: string, today: Date): Parsed<string | null> {
  const t = raw.trim().toLowerCase();
  if (CLEAR.has(t)) return { ok: true, value: null };
  let m: RegExpExecArray | null;
  if ((m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(t))) {
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    // Reject 2026-02-31 and the like instead of letting Date roll it over to March.
    return ymd(d) === t ? { ok: true, value: t } : { ok: false, reason: "That date does not exist." };
  }
  if (t === "today") return { ok: true, value: ymd(today) };
  if (t === "tomorrow") return { ok: true, value: ymd(addDays(today, 1)) };
  if (t === "yesterday") return { ok: true, value: ymd(addDays(today, -1)) };
  if ((m = /^\+(\d{1,3})\s*([dw])$/.exec(t))) return { ok: true, value: ymd(addDays(today, Number(m[1]) * (m[2] === "w" ? 7 : 1))) };
  const day = DAYS.findIndex((d) => t === d || (t.length >= 3 && t.length <= 9 && ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"][DAYS.indexOf(d)].startsWith(t) && t.startsWith(d)));
  if (day >= 0) {
    const ahead = ((day - today.getDay() + 6) % 7) + 1; // 1 to 7: the next one, never today
    return { ok: true, value: ymd(addDays(today, ahead)) };
  }
  return { ok: false, reason: `Not a date. Try ${DATE_HELP}.` };
}

/** Story points: `5`, `0.5`, or none to clear. */
export function parsePoints(raw: string): Parsed<number | null> {
  const t = raw.trim().toLowerCase();
  if (CLEAR.has(t)) return { ok: true, value: null };
  if (!/^\d+(\.\d+)?$/.test(t)) return { ok: false, reason: "Enter a number such as 3 or 0.5, or none to clear." };
  const n = Number(t);
  return n >= 0 && n <= 1000 ? { ok: true, value: n } : { ok: false, reason: "Points go from 0 to 1000." };
}

/** A time estimate: `90`, `90m`, `2h`, `1h 30m`, `1.5h`, `1:30`, or none to clear. Whole minutes up to 1000 hours. */
export function parseMinutes(raw: string): Parsed<number | null> {
  const t = raw.trim().toLowerCase();
  if (CLEAR.has(t)) return { ok: true, value: null };
  let minutes: number;
  let m: RegExpExecArray | null;
  if ((m = /^(\d{1,4}):(\d{2})$/.exec(t))) minutes = Number(m[1]) * 60 + Number(m[2]);
  else if ((m = /^(\d+(?:\.\d+)?)\s*h(?:ours?|rs?)?(?:\s*(\d+)\s*m(?:in(?:ute)?s?)?)?$/.exec(t))) minutes = Math.round(Number(m[1]) * 60) + (m[2] ? Number(m[2]) : 0);
  else if ((m = /^(\d+)\s*(?:m|min|mins|minutes?)?$/.exec(t))) minutes = Number(m[1]);
  else return { ok: false, reason: "Try 90m, 2h, 1h 30m or 1:30, or none to clear." };
  return minutes >= 1 && minutes <= 60_000 ? { ok: true, value: minutes } : { ok: false, reason: "Enter between 1 minute and 1000 hours." };
}

/** Shows a stored date (`2026-12-24` or a full timestamp) the way the input accepts it. */
export const dateValue = (iso: string | null | undefined) => (iso ? iso.slice(0, 10) : "");

/** Checklist, comment and field text must not be empty or only spaces. */
export const requireText = (v: string | undefined) => (v && v.trim() ? undefined : "This cannot be empty.");
