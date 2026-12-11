import { describe, expect, it } from "vitest";
import type { TimeEntry } from "../api/types";
import { dayOf, entriesFor, groupByDay, projectKeyOf, weekMinutes, weekStart } from "./timesheet";

const e = (id: string, taskKey: string, startedAt: string, minutes: number, over: Partial<TimeEntry> = {}): TimeEntry =>
  ({ id, taskKey, taskTitle: "t", taskId: "x", userId: "u", userName: "U", startedAt, endedAt: startedAt, minutes, running: false, note: null, ...over });

// Local noon times, so the day does not depend on the machine's timezone.
const at = (y: number, m: number, d: number, h = 12) => new Date(y, m - 1, d, h).toISOString();

describe("timesheet", () => {
  it("finds the project key in a task key", () => {
    expect(projectKeyOf("SYN-12")).toBe("SYN");
    expect(projectKeyOf("AB2-7")).toBe("AB2");
  });

  it("narrows to the chosen projects, but all projects or no choice keeps everything", () => {
    const list = [e("1", "SYN-1", at(2026, 3, 2), 30), e("2", "WEB-4", at(2026, 3, 2), 20)];
    const syn = { id: "p", key: "SYN", name: "n" };
    expect(entriesFor(list, { mode: "some", projects: [syn] }).map((x) => x.id)).toEqual(["1"]);
    expect(entriesFor(list, { mode: "all" })).toHaveLength(2);
    expect(entriesFor(list, undefined)).toHaveLength(2);
  });

  it("groups by day with totals, newest first, leaving running entries out", () => {
    const now = new Date(2026, 2, 4, 15); // Wed 4 Mar 2026
    const days = groupByDay([
      e("a", "SYN-1", at(2026, 3, 4, 9), 30), e("b", "SYN-2", at(2026, 3, 4, 11), 45), e("c", "SYN-1", at(2026, 3, 3), 60),
      e("d", "SYN-1", at(2026, 3, 1), 15), e("r", "SYN-1", at(2026, 3, 4, 14), 5, { running: true }),
    ], now);
    expect(days.map((d) => [d.label, d.minutes])).toEqual([["Today", 75], ["Yesterday", 60], [days[2].label, 15]]);
    expect(days[0].entries.map((x) => x.id)).toEqual(["b", "a"]);
    expect(days[2].day).toBe("2026-03-01");
  });

  it("starts the week on Monday", () => {
    expect(dayOf(weekStart(new Date(2026, 2, 4, 15)).toISOString())).toBe("2026-03-02"); // Wed → Mon
    expect(dayOf(weekStart(new Date(2026, 2, 8, 10)).toISOString())).toBe("2026-03-02"); // Sun → Mon before
    expect(dayOf(weekStart(new Date(2026, 2, 2, 0, 5)).toISOString())).toBe("2026-03-02");
  });

  it("totals the week so far", () => {
    const now = new Date(2026, 2, 4, 15);
    expect(weekMinutes([e("a", "S-1", at(2026, 3, 4), 30), e("b", "S-1", at(2026, 3, 2, 8), 20), e("c", "S-1", at(2026, 3, 1), 99), e("r", "S-1", at(2026, 3, 4), 7, { running: true })], now)).toBe(50);
  });
});
