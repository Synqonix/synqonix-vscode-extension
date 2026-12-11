import { describe, expect, it } from "vitest";
import { gridRange, monthGrid, monthOf, placeTasks } from "./calendar";

const now = new Date(2026, 11, 6, 15).getTime(); // 6 Dec 2026 (a Sunday)

describe("the month grid", () => {
  it("covers whole weeks starting on Monday", () => {
    const g = monthGrid(2026, 11, now); // December 2026 starts on a Tuesday
    expect(g).toHaveLength(5);
    expect(g.every((w) => w.length === 7)).toBe(true);
    expect(g[0][0]).toMatchObject({ date: "2026-11-30", inMonth: false });
    expect(g[0][1]).toMatchObject({ date: "2026-12-01", inMonth: true, day: 1 });
    expect(g.at(-1)!.at(-1)).toMatchObject({ date: "2027-01-03", inMonth: false });
  });
  it("marks today once", () => {
    const days = monthGrid(2026, 11, now).flat();
    expect(days.filter((d) => d.today).map((d) => d.date)).toEqual(["2026-12-06"]);
  });
  it("handles a month that needs four weeks and one that needs six", () => {
    expect(monthGrid(2027, 1, now)).toHaveLength(4); // Feb 2027 starts on a Monday, 28 days
    expect(monthGrid(2026, 7, now)).toHaveLength(6); // Aug 2026 starts on a Saturday, 31 days
  });
  it("moves between months across year ends", () => {
    expect(monthOf(now, 1)).toEqual({ year: 2027, month: 0 });
    expect(monthOf(now, -12)).toEqual({ year: 2025, month: 11 });
    expect(monthOf(new Date(2026, 0, 31).getTime(), 1)).toEqual({ year: 2026, month: 1 }); // 31 Jan + 1 month is February
  });
  it("asks the server for exactly the grid", () => {
    const { from, to } = gridRange(monthGrid(2026, 11, now));
    expect(new Date(from).getTime()).toBe(new Date(2026, 10, 30, 0, 0, 0).getTime());
    expect(new Date(to).getTime()).toBe(new Date(2027, 0, 3, 23, 59, 59, 999).getTime());
  });
});

describe("placing tasks", () => {
  it("puts tasks on their local due day, and drops the rest", () => {
    const t = (id: string, due: string | null) => ({ id, dueDate: due });
    const placed = placeTasks(monthGrid(2026, 11, now), [t("a", new Date(2026, 11, 24, 23, 30).toISOString()), t("b", new Date(2026, 11, 24, 0, 5).toISOString()), t("c", null), t("d", new Date(2030, 0, 1).toISOString())]);
    const day = placed.flat().find((d) => d.date === "2026-12-24")!;
    expect(day.tasks.map((x) => x.id)).toEqual(["a", "b"]);
    expect(placed.flat().reduce((n, d) => n + d.tasks.length, 0)).toBe(2);
  });
});
