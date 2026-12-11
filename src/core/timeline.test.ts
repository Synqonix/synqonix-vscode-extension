import { describe, expect, it } from "vitest";
import { barFor, monthMarks, todayAt, windowFor } from "./timeline";

const now = new Date(2026, 11, 9, 15).getTime(); // Wednesday 9 Dec 2026
const d = (y: number, m: number, day: number) => new Date(y, m, day, 10).toISOString();

describe("the window", () => {
  it("starts weeks on Monday and shows four of them", () => {
    const w = windowFor(now, "week", 0);
    expect(new Date(w.from).getDay()).toBe(1);
    expect(new Date(w.from).getDate()).toBe(7);
    expect(w.days).toBe(28);
    expect(new Date(windowFor(now, "week", 1).from).getDate()).toBe(4); // 28 days later: 4 Jan
  });
  it("shows three whole months and steps by three", () => {
    const w = windowFor(now, "month", 0);
    expect(new Date(w.from).getMonth()).toBe(11);
    expect(new Date(w.to).getFullYear()).toBe(2027);
    expect(new Date(w.to).getMonth()).toBe(2);
    expect(new Date(windowFor(now, "month", -1).from).getMonth()).toBe(8);
  });
});

describe("bars", () => {
  const w = windowFor(now, "week", 0); // 7 Dec 2026 to 4 Jan 2027
  it("puts a task over its days, the due day included", () => {
    const b = barFor("A-1", d(2026, 11, 7), d(2026, 11, 9), w)!;
    expect(b.left).toBeCloseTo(0);
    expect(b.width).toBeCloseTo((3 / 28) * 100);
    expect(b.milestone).toBe(false);
  });
  it("treats one date as a one-day marker", () => {
    expect(barFor("A", null, d(2026, 11, 10), w)).toMatchObject({ milestone: true, left: expect.closeTo((3 / 28) * 100) });
    expect(barFor("A", d(2026, 11, 10), null, w)!.milestone).toBe(true);
    expect(barFor("A", null, null, w)).toBeUndefined();
  });
  it("clips what runs past the edges and drops what is outside", () => {
    const b = barFor("A", d(2026, 10, 1), d(2027, 1, 1), w)!;
    expect(b).toMatchObject({ left: 0, clippedStart: true, clippedEnd: true });
    expect(b.width).toBeCloseTo(100);
    expect(barFor("A", d(2026, 10, 1), d(2026, 11, 6), w)).toBeUndefined();
    expect(barFor("A", d(2027, 0, 4), d(2027, 0, 9), w)).toBeUndefined();
  });
  it("copes with a due date before the start", () => {
    expect(barFor("A", d(2026, 11, 12), d(2026, 11, 10), w)!.width).toBeGreaterThan(0);
  });
});

describe("marks", () => {
  it("places today and month starts, across a year end", () => {
    const w = windowFor(now, "week", 0);
    expect(todayAt(now, w)).toBeCloseTo((2 / 28) * 100);
    expect(todayAt(new Date(2027, 5, 1).getTime(), w)).toBeUndefined();
    expect(monthMarks(w).map((m) => m.label)).toEqual(["Dec 2026", "Jan 2027"]);
    expect(monthMarks(w)[1].at).toBeCloseTo((25 / 28) * 100); // 1 Jan is the 26th day
  });
});
