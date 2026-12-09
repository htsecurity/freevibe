/** PAR-75 (part): `/estadisticas` says "1 turno" / "1 turn", as the TUI does, and the plural otherwise. */
import { describe, expect, it } from "vitest";
import { statsCard } from "../src/agent/service/info-cards.js";
import { SessionStatsTracker, type SessionStatsSnapshot } from "../src/agent/stats.js";

const snapshot = (turns: number): SessionStatsSnapshot => ({ ...new SessionStatsTracker().snapshot({ effort: "medium" }), turns });
const sessionLine = (turns: number): { readonly en?: string; readonly es?: string } => statsCard(snapshot(turns)).lines[0]?.text ?? {};

describe("the stats card's turn count", () => {
  it("is singular for one turn", () => {
    expect(sessionLine(1)).toMatchObject({ es: expect.stringContaining("1 turno ·"), en: expect.stringContaining("1 turn ·") });
  });

  it("is plural otherwise", () => {
    expect(sessionLine(2)).toMatchObject({ es: expect.stringContaining("2 turnos ·"), en: expect.stringContaining("2 turns ·") });
    expect(sessionLine(0)).toMatchObject({ es: expect.stringContaining("0 turnos ·") });
  });
});
