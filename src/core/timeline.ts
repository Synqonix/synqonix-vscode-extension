/** Layout of the timeline screen: which window to show and where each task's bar goes. Pure. */
const DAY = 86_400_000;
const startOfDay = (t: number) => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };

export type Zoom = "week" | "month";

export interface Window { from: number; to: number; days: number }

/** The window around `now`: weeks show 7 days per step, months about 31; `offset` moves it by whole steps. Starts on a Monday for weeks, the 1st for months. */
export function windowFor(now: number, zoom: Zoom, offset: number): Window {
  const d = new Date(startOfDay(now));
  if (zoom === "month") {
    const from = new Date(d.getFullYear(), d.getMonth() + offset * 3, 1).getTime();
    const to = new Date(d.getFullYear(), d.getMonth() + offset * 3 + 3, 1).getTime(); // three months
    return { from, to, days: Math.round((to - from) / DAY) };
  }
  const monday = new Date(d.getFullYear(), d.getMonth(), d.getDate() - ((d.getDay() + 6) % 7) + offset * 28).getTime();
  const to = new Date(new Date(monday).getFullYear(), new Date(monday).getMonth(), new Date(monday).getDate() + 28).getTime(); // four weeks
  return { from: monday, to, days: Math.round((to - monday) / DAY) };
}

export interface Bar { key: string; left: number; width: number; clippedStart: boolean; clippedEnd: boolean; milestone: boolean }

/**
 * Where a task's bar goes, as percentages of the window. A task with only a due date is a one-day marker on that day;
 * with only a start date it is a one-day marker on the start. Tasks entirely outside the window return undefined.
 */
export function barFor(key: string, start: string | null | undefined, due: string | null | undefined, w: Window): Bar | undefined {
  const s = start ? Date.parse(start) : NaN, e = due ? Date.parse(due) : NaN;
  if (Number.isNaN(s) && Number.isNaN(e)) return undefined;
  let a = startOfDay(Number.isNaN(s) ? e : s);
  let b = startOfDay(Number.isNaN(e) ? s : e) + DAY; // the due day is included
  if (b < a + DAY) b = a + DAY;
  if (b <= w.from || a >= w.to) return undefined;
  const clippedStart = a < w.from, clippedEnd = b > w.to;
  a = Math.max(a, w.from); b = Math.min(b, w.to);
  const span = w.to - w.from;
  return { key, left: ((a - w.from) / span) * 100, width: Math.max(((b - a) / span) * 100, 0.5), clippedStart, clippedEnd, milestone: b - a <= DAY };
}

/** Where the "today" line goes (percent), or undefined when today is outside the window. */
export function todayAt(now: number, w: Window): number | undefined {
  const t = startOfDay(now);
  return t >= w.from && t < w.to ? ((t - w.from) / (w.to - w.from)) * 100 : undefined;
}

/** Month labels along the top: where each month starts inside the window, in percent. */
export function monthMarks(w: Window): { label: string; at: number }[] {
  const out: { label: string; at: number }[] = [];
  for (let d = new Date(w.from); d.getTime() < w.to; d = new Date(d.getFullYear(), d.getMonth() + 1, 1)) {
    const t = Math.max(d.getTime(), w.from);
    out.push({ label: d.toLocaleDateString("en-US", { month: "short", year: "numeric" }), at: ((t - w.from) / (w.to - w.from)) * 100 });
    if (d.getDate() !== 1) d.setDate(1);
  }
  return out;
}
