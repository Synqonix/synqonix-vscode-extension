import { describe, expect, it } from "vitest";
import { parseDuration } from "./duration";

describe("parseDuration", () => {
  it("understands the usual ways of writing a duration", () => {
    const cases: [string, number][] = [["45", 45], ["45m", 45], [" 45 min ", 45], ["1h", 60], ["1h 30m", 90], ["1h30", NaN], ["1.5h", 90], ["2 hours", 120], ["1:30", 90], ["0:45", 45], ["24h", 1440]];
    for (const [input, want] of cases) {
      if (Number.isNaN(want)) expect(parseDuration(input)).toBeNull();
      else expect(parseDuration(input), input).toBe(want);
    }
  });
  it("refuses empty, zero, negative and too long values", () => {
    for (const bad of ["", "  ", "0", "0m", "-5", "25h", "1441", "abc", "1h abc", "1:75x", "1.5"]) expect(parseDuration(bad), bad).toBeNull();
  });
});
