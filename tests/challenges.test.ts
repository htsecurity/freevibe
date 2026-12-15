import { describe, expect, it } from "vitest";
import { challengeByCode, dailyChallenge, matchChallenge, DECK_SIZE } from "../src/arena/challenges.js";

describe("The Arena challenge deck", () => {
  it("deals a complete, stable UTC cycle without a repeated brief", () => {
    const days = Array.from({ length: DECK_SIZE }, (_, n) => dailyChallenge(Date.UTC(2026, 11, 14 + n), "es"));
    expect(new Set(days.map((day) => day.code)).size).toBe(120);
    expect(new Set(days.map((day) => day.task)).size).toBe(120);
    expect(dailyChallenge(Date.parse("2026-12-14T23:59:59Z"), "en").code).toBe(days[0]?.code);
    expect(dailyChallenge(Date.UTC(2026, 11, 14 + DECK_SIZE), "es")).toEqual(days[0]);
    for (const day of days) {
      expect(challengeByCode(day.code, "es")).toEqual(day);
      expect(matchChallenge(day.task, "en")?.code).toBe(day.code);
      expect(day.task).toContain("index.html");
    }
  });
  it("never treats edited or private text as a public challenge", () => {
    const brief = challengeByCode("fv-001", "en");
    if (!brief) throw new Error("Missing challenge");
    expect(brief.title).toBe("Free shipping");
    expect(matchChallenge(brief.task, "es")?.title).toBe("Envío gratis");
    expect(matchChallenge(brief.task + " my-client", "en")).toBeUndefined();
    for (const raw of ["", "FV-000", "FV-121", "FV-1", "FV-001/path", "FV-001\n", "FV-001;pwd"]) expect(challengeByCode(raw, "en")).toBeUndefined();
  });
});
