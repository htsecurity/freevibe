import { describe, expect, it } from "vitest";
import { clockTime, dayKey, dayStart, monthStart, nextDayStart, nextMonthStart, zonedMidnight } from "../src/usage/reset-time.js";

const HOUR = 60 * 60 * 1000;
const LA = "America/Los_Angeles";
const MADRID = "Europe/Madrid";

describe("calendar days per zone", () => {
  it("UTC days are 24 h", () => {
    const now = Date.UTC(2026, 11, 4, 10, 42);
    expect(dayStart(now, "UTC")).toBe(Date.UTC(2026, 11, 4));
    expect(nextDayStart(now, "UTC")).toBe(Date.UTC(2026, 11, 5));
  });

  it("Pacific midnight is 08:00 UTC in winter and 07:00 UTC in summer", () => {
    expect(dayStart(Date.UTC(2026, 11, 4, 10), LA)).toBe(Date.UTC(2026, 11, 4, 8));
    expect(dayStart(Date.UTC(2026, 6, 4, 10), LA)).toBe(Date.UTC(2026, 6, 4, 7));
    // 05:00 UTC on 4 Dec is still 3 Dec in California.
    expect(dayStart(Date.UTC(2026, 11, 4, 5), LA)).toBe(Date.UTC(2026, 11, 3, 8));
  });

  it("the Pacific spring-forward day (8 Mar 2026) is 23 h and the fall-back day (1 Nov 2026) is 25 h", () => {
    const spring = Date.UTC(2026, 2, 8, 20);
    expect(nextDayStart(spring, LA) - dayStart(spring, LA)).toBe(23 * HOUR);
    const fall = Date.UTC(2026, 10, 1, 20);
    expect(nextDayStart(fall, LA) - dayStart(fall, LA)).toBe(25 * HOUR);
    expect(dayStart(fall, LA)).toBe(Date.UTC(2026, 10, 1, 7));
    expect(nextDayStart(fall, LA)).toBe(Date.UTC(2026, 10, 2, 8));
  });

  it("local days follow the user's zone across its own DST changes (Madrid, 29 Mar and 25 Oct 2026)", () => {
    const spring = Date.UTC(2026, 2, 29, 12);
    expect(dayStart(spring, MADRID)).toBe(Date.UTC(2026, 2, 28, 23));
    expect(nextDayStart(spring, MADRID) - dayStart(spring, MADRID)).toBe(23 * HOUR);
    const fall = Date.UTC(2026, 9, 25, 12);
    expect(nextDayStart(fall, MADRID) - dayStart(fall, MADRID)).toBe(25 * HOUR);
    expect(dayKey(Date.UTC(2026, 9, 24, 22, 30), MADRID)).toBe("2026-10-25");
  });

  it("a zone whose DST jump is at midnight starts the day at 01:00 (Santiago, 6 Sep 2026)", () => {
    const start = zonedMidnight(2026, 9, 6, "America/Santiago");
    expect(clockTime(start, "America/Santiago")).toBe("01:00");
    expect(dayKey(start, "America/Santiago")).toBe("2026-09-06");
  });
});

describe("months and clocks", () => {
  it("month boundaries per zone", () => {
    const now = Date.UTC(2026, 11, 4, 10);
    expect(monthStart(now, "UTC")).toBe(Date.UTC(2026, 11, 1));
    expect(nextMonthStart(now, "UTC")).toBe(Date.UTC(2027, 0, 1));
    expect(monthStart(now, LA)).toBe(Date.UTC(2026, 11, 1, 8));
  });

  it("shows a UTC reset in local time with the provider's rule alongside (rule 5: 01:00 (00:00 UTC))", () => {
    const reset = nextDayStart(Date.UTC(2026, 11, 4, 10), "UTC");
    expect(clockTime(reset, MADRID)).toBe("01:00");
    expect(clockTime(reset, "UTC")).toBe("00:00");
    expect(clockTime(nextDayStart(Date.UTC(2026, 11, 4, 10), LA), MADRID)).toBe("09:00");
  });
});
