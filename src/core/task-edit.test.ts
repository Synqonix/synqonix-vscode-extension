import { describe, expect, it } from "vitest";
import { dateValue, parseDateInput, parseMinutes, parsePoints } from "./task-edit";

const date = (s: string) => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
const val = <T>(p: { ok: boolean; value?: T }) => (p.ok ? p.value : "invalid");

describe("typing a date", () => {
  const wed = date("2026-12-09"); // a Wednesday
  it("takes exact dates and rejects ones that do not exist", () => {
    expect(val(parseDateInput("2026-12-24", wed))).toBe("2026-12-24");
    expect(parseDateInput("2026-02-31", wed)).toEqual({ ok: false, reason: "That date does not exist." });
    expect(parseDateInput("2027-02-29", wed).ok).toBe(false); // not a leap year
    expect(val(parseDateInput("2028-02-29", wed))).toBe("2028-02-29");
  });
  it("understands today, tomorrow, yesterday and offsets", () => {
    expect(val(parseDateInput("today", wed))).toBe("2026-12-09");
    expect(val(parseDateInput(" Tomorrow ", wed))).toBe("2026-12-10");
    expect(val(parseDateInput("yesterday", wed))).toBe("2026-12-08");
    expect(val(parseDateInput("+3d", wed))).toBe("2026-12-12");
    expect(val(parseDateInput("+2w", wed))).toBe("2026-12-23");
  });
  it("rolls over month and year ends", () => {
    expect(val(parseDateInput("tomorrow", date("2026-12-31")))).toBe("2027-01-01");
    expect(val(parseDateInput("+3d", date("2028-02-27")))).toBe("2028-03-01");
  });
  it("picks the next weekday, never today", () => {
    expect(val(parseDateInput("fri", wed))).toBe("2026-12-11");
    expect(val(parseDateInput("Friday", wed))).toBe("2026-12-11");
    expect(val(parseDateInput("wed", wed))).toBe("2026-12-16");
    expect(val(parseDateInput("mon", wed))).toBe("2026-12-14");
    expect(val(parseDateInput("sun", date("2026-12-12")))).toBe("2026-12-13"); // Saturday to Sunday
    expect(parseDateInput("fridayy", wed).ok).toBe(false);
  });
  it("clears with none, and says what it accepts when it cannot read the text", () => {
    for (const t of ["none", "", "-", "clear"]) expect(val(parseDateInput(t, wed))).toBeNull();
    const bad = parseDateInput("soonish", wed);
    expect(bad.ok).toBe(false);
    expect(!bad.ok && bad.reason).toContain("tomorrow");
  });
  it("shows a stored timestamp as a plain date", () => {
    expect(dateValue("2026-12-24T00:00:00.000Z")).toBe("2026-12-24");
    expect(dateValue(null)).toBe("");
  });
});

describe("typing points and estimates", () => {
  it("points", () => {
    expect(val(parsePoints("5"))).toBe(5);
    expect(val(parsePoints("0.5"))).toBe(0.5);
    expect(val(parsePoints("none"))).toBeNull();
    for (const bad of ["-1", "abc", "1001", "1,5"]) expect(parsePoints(bad).ok).toBe(false);
  });
  it("minutes", () => {
    expect(val(parseMinutes("90"))).toBe(90);
    expect(val(parseMinutes("2h"))).toBe(120);
    expect(val(parseMinutes("1h 30m"))).toBe(90);
    expect(val(parseMinutes("1.5h"))).toBe(90);
    expect(val(parseMinutes("1:30"))).toBe(90);
    expect(val(parseMinutes("50:00"))).toBe(3000);
    expect(val(parseMinutes("none"))).toBeNull();
    for (const bad of ["0", "abc", "70000", "-5"]) expect(parseMinutes(bad).ok).toBe(false);
  });
});
