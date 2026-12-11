import { describe, expect, it } from "vitest";
import { parseWhen } from "./time-when";

const now = new Date(2026, 11, 6, 15, 30).getTime(); // Sunday 6 Dec 2026, 15:30
const ok = (raw: string) => { const r = parseWhen(raw, now); if (!r.ok) throw new Error(r.reason); return r.value; };
const bad = (raw: string) => { const r = parseWhen(raw, now); return r.ok ? "ok" : r.reason; };

describe("when did you start", () => {
  it("reads a clock time as today", () => {
    expect(ok("14:30")).toEqual(new Date(2026, 11, 6, 14, 30));
    expect(ok("9:05")).toEqual(new Date(2026, 11, 6, 9, 5));
    expect(ok("2pm")).toEqual(new Date(2026, 11, 6, 14, 0));
    expect(ok("12am")).toEqual(new Date(2026, 11, 6, 0, 0));
    expect(ok("12:15 pm")).toEqual(new Date(2026, 11, 6, 12, 15));
  });
  it("reads yesterday and today with an optional time (9:00 by default)", () => {
    expect(ok("yesterday 9:00")).toEqual(new Date(2026, 11, 5, 9, 0));
    expect(ok("yesterday")).toEqual(new Date(2026, 11, 5, 9, 0));
    expect(ok("today 8:15")).toEqual(new Date(2026, 11, 6, 8, 15));
  });
  it("crosses month and year ends", () => {
    const jan1 = new Date(2027, 0, 1, 10).getTime();
    const r = parseWhen("yesterday 22:00", jan1);
    expect(r.ok && r.value).toEqual(new Date(2026, 11, 31, 22, 0));
  });
  it("reads full dates and time ago", () => {
    expect(ok("2026-12-05 14:30")).toEqual(new Date(2026, 11, 5, 14, 30));
    expect(ok("2026-11-30")).toEqual(new Date(2026, 10, 30, 9, 0));
    expect(ok("-2h")).toEqual(new Date(now - 2 * 3_600_000));
    expect(ok("-1h 30m")).toEqual(new Date(now - 90 * 60_000));
    expect(ok("now")).toEqual(new Date(now));
  });
  it("explains what is wrong", () => {
    expect(bad("")).toMatch(/Enter a time/);
    expect(bad("soon")).toMatch(/Enter a time/);
    expect(bad("14")).toMatch(/Enter a time/); // ambiguous
    expect(bad("25:00")).toMatch(/Enter a time/);
    expect(bad("17:00")).toBe("That time is in the future.");
    expect(bad("-0m")).toMatch(/minus sign/);
    expect(bad("-x")).toMatch(/minus sign/);
    expect(bad("2026-02-30")).toBe("That date does not exist.");
    expect(bad("2026-13-01")).toBe("That date does not exist.");
    expect(bad("2025-01-01")).toBe("That is more than a year ago.");
    expect(bad("yesterday 99:00")).toMatch(/14:30/);
  });
});
