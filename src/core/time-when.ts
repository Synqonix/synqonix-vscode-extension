/** Parses when the person started working, as typed in an input box. Local time. Pure: `now` is passed in. */
import { parseDuration } from "./duration";
import type { Parsed } from "./task-edit";

export const WHEN_HELP = "14:30, yesterday 9:00, 2026-12-05 14:30 or -2h (two hours ago)";

const DAY = 86_400_000;

function clock(raw: string): { h: number; m: number } | undefined {
  const t = raw.trim().toLowerCase();
  const m = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/.exec(t);
  if (!m) return undefined;
  let h = Number(m[1]);
  const min = m[2] ? Number(m[2]) : 0;
  if (m[3]) { if (h < 1 || h > 12) return undefined; h = (h % 12) + (m[3] === "pm" ? 12 : 0); }
  if (h > 23 || min > 59) return undefined;
  if (!m[2] && !m[3]) return undefined; // a bare number is ambiguous (minutes? hours?), so ask for 14:30 or 2pm
  return { h, m: min };
}

export function parseWhen(raw: string, now: number): Parsed<Date> {
  const text = raw.trim().toLowerCase();
  const bad = (reason: string): Parsed<Date> => ({ ok: false, reason });
  if (!text) return bad(`Enter a time such as ${WHEN_HELP}.`);
  const today = new Date(now);
  const at = (y: number, mo: number, d: number, c: { h: number; m: number }) => new Date(y, mo, d, c.h, c.m, 0, 0);
  let when: Date | undefined;
  let m: RegExpExecArray | null;
  if (text === "now") when = new Date(now);
  else if ((m = /^-\s*(.+)$/.exec(text))) {
    const mins = parseDuration(m[1]);
    if (!mins) return bad("After the minus sign enter a duration such as -90m or -2h.");
    when = new Date(now - mins * 60_000);
  } else if ((m = /^(today|yesterday)(?:\s+(.+))?$/.exec(text))) {
    const c = m[2] ? clock(m[2]) : { h: 9, m: 0 };
    if (!c) return bad("Enter the time as 14:30 or 2pm.");
    const base = new Date(today.getFullYear(), today.getMonth(), today.getDate() - (m[1] === "yesterday" ? 1 : 0));
    when = at(base.getFullYear(), base.getMonth(), base.getDate(), c);
  } else if ((m = /^(\d{4})-(\d{2})-(\d{2})(?:\s+(.+))?$/.exec(text))) {
    const c = m[4] ? clock(m[4]) : { h: 9, m: 0 };
    if (!c) return bad("Enter the time as 14:30 or 2pm.");
    const y = Number(m[1]), mo = Number(m[2]) - 1, d = Number(m[3]);
    when = at(y, mo, d, c);
    if (when.getMonth() !== mo || when.getDate() !== d) return bad("That date does not exist.");
  } else {
    const c = clock(text);
    if (!c) return bad(`Enter a time such as ${WHEN_HELP}.`);
    when = at(today.getFullYear(), today.getMonth(), today.getDate(), c);
  }
  if (when.getTime() > now + 60_000) return bad("That time is in the future.");
  if (when.getTime() < now - 366 * DAY) return bad("That is more than a year ago.");
  return { ok: true, value: when };
}
