/** Month grid for the calendar screen. Pure: local dates in, weeks of days out. Weeks start on Monday. */
import type { Task } from "../api/types";

export interface CalendarDay<T> { date: string; day: number; inMonth: boolean; today: boolean; tasks: T[] }

const pad = (n: number) => String(n).padStart(2, "0");
const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** The month `offset` months from the one containing `now` (0 = this month). */
export function monthOf(now: number, offset: number): { year: number; month: number } {
  const d = new Date(now);
  const t = new Date(d.getFullYear(), d.getMonth() + offset, 1);
  return { year: t.getFullYear(), month: t.getMonth() };
}

/** Every day shown for a month, whole weeks Monday to Sunday (4 to 6 of them). */
export function monthGrid(year: number, month: number, now: number): CalendarDay<never>[][] {
  const first = new Date(year, month, 1);
  const lead = (first.getDay() + 6) % 7; // Monday = 0
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const weeks = Math.ceil((lead + daysInMonth) / 7);
  const today = ymd(new Date(now));
  return Array.from({ length: weeks }, (_, w) =>
    Array.from({ length: 7 }, (_, i) => {
      const d = new Date(year, month, 1 - lead + w * 7 + i);
      return { date: ymd(d), day: d.getDate(), inMonth: d.getMonth() === month, today: ymd(d) === today, tasks: [] };
    }));
}

/** The first and last instant to ask the server for: the whole grid, local midnight to local midnight. */
export function gridRange(grid: CalendarDay<unknown>[][]): { from: string; to: string } {
  const [fy, fm, fd] = grid[0][0].date.split("-").map(Number);
  const [ly, lm, ld] = grid.at(-1)!.at(-1)!.date.split("-").map(Number);
  return { from: new Date(fy, fm - 1, fd, 0, 0, 0).toISOString(), to: new Date(ly, lm - 1, ld, 23, 59, 59, 999).toISOString() };
}

/** Puts each task on the day it is due (local time). Tasks outside the grid or without a date are left out. */
export function placeTasks<T extends { dueDate: string | null }>(grid: CalendarDay<never>[][], tasks: T[]): CalendarDay<T>[][] {
  const byDay = new Map<string, T[]>();
  for (const t of tasks) {
    if (!t.dueDate) continue;
    const k = ymd(new Date(t.dueDate));
    byDay.set(k, [...(byDay.get(k) ?? []), t]);
  }
  return grid.map((week) => week.map((d) => ({ ...d, tasks: byDay.get(d.date) ?? [] })));
}

export const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
export type DatedTask = Pick<Task, "dueDate">;
