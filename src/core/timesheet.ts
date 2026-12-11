import type { TimeEntry } from "../api/types";
import { formatMinutes } from "./format";
import type { Selection } from "./selection";

/** The project key in a task key (`SYN-12` → `SYN`). */
export const projectKeyOf = (taskKey: string) => taskKey.slice(0, taskKey.lastIndexOf("-"));

/** Entries that belong to the chosen projects. "All projects", or no choice yet, keep all of the user's time (the choice only narrows). */
export function entriesFor(entries: TimeEntry[], sel: Selection | undefined): TimeEntry[] {
  if (!sel || sel.mode === "all") return entries;
  const keys = new Set(sel.projects.map((p) => p.key.toUpperCase()));
  return entries.filter((e) => keys.has(projectKeyOf(e.taskKey).toUpperCase()));
}

/** Local calendar day of an instant, as `YYYY-MM-DD`. */
export const dayOf = (iso: string) => {
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

/** Midnight of the Monday that starts the week containing `now`, in local time. */
export function weekStart(now: Date): Date {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return d;
}

export interface Day { day: string; label: string; minutes: number; entries: TimeEntry[] }

/** Finished entries grouped by day, newest day first, newest entry first within a day. Running entries are left out (the status bar shows them). */
export function groupByDay(entries: TimeEntry[], now: Date): Day[] {
  const done = entries.filter((e) => !e.running);
  const days = new Map<string, TimeEntry[]>();
  for (const e of done) {
    const key = dayOf(e.startedAt);
    (days.get(key) ?? days.set(key, []).get(key)!).push(e);
  }
  const today = dayOf(now.toISOString());
  const yesterday = dayOf(new Date(now.getTime() - 86_400_000).toISOString());
  return [...days.entries()]
    .sort(([a], [b]) => (a < b ? 1 : -1))
    .map(([day, list]) => ({
      day,
      label: day === today ? "Today" : day === yesterday ? "Yesterday" : new Date(`${day}T12:00:00`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" }),
      minutes: list.reduce((n, e) => n + e.minutes, 0),
      entries: [...list].sort((a, b) => (a.startedAt < b.startedAt ? 1 : -1)),
    }));
}

/** Minutes logged in the week containing `now`. */
export function weekMinutes(entries: TimeEntry[], now: Date): number {
  const from = weekStart(now).getTime();
  return entries.filter((e) => !e.running && Date.parse(e.startedAt) >= from).reduce((n, e) => n + e.minutes, 0);
}

export const entryLabel = (e: TimeEntry) => `${e.taskKey}  ${e.taskTitle}`;
export const entryDetail = (e: TimeEntry) => [formatMinutes(e.minutes), e.note ?? ""].filter(Boolean).join(" · ");
