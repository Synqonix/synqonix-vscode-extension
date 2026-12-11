import { describe, expect, it } from "vitest";
import { checkIdle, minutesAfterDiscard, recordActivity, startIdle } from "./idle";

const min = 60_000;

describe("idle detection", () => {
  it("stays quiet while there is activity", () => {
    let s = startIdle(0);
    for (let t = 1; t <= 30; t++) {
      s = recordActivity(s, t * min);
      const r = checkIdle(s, t * min + 30_000, 10);
      s = r.state;
      expect(r.idleMinutes).toBeNull();
    }
  });

  it("reports the idle time once past the threshold", () => {
    let s = startIdle(0);
    let found: number | null = null;
    for (let t = 1; t <= 12 && found === null; t++) {
      const r = checkIdle(s, t * min, 10);
      s = r.state;
      found = r.idleMinutes;
    }
    expect(found).toBe(10);
  });

  it("treats a long gap between heartbeats as sleep, counted from the last sign of life", () => {
    const s = { lastActivity: 0, lastTick: 5 * min };
    expect(checkIdle(s, 65 * min, 10).idleMinutes).toBe(60);
    // The user was active just before the sleep: the idle time is the sleep only.
    expect(checkIdle({ lastActivity: 4 * min, lastTick: 5 * min }, 65 * min, 10).idleMinutes).toBe(60);
  });

  it("is off with a threshold of 0", () => {
    expect(checkIdle(startIdle(0), 500 * min, 0).idleMinutes).toBeNull();
  });

  it("works out what is left after discarding", () => {
    expect(minutesAfterDiscard(45, 10)).toBe(35);
    expect(minutesAfterDiscard(10, 12)).toBe(0);
  });
});
