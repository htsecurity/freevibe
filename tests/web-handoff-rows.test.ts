/**
 * S6-R2-02: the handoff card a resumed conversation ends with says how the last turn ended in the
 * terminal's words (src/app/views/handoff.ts endedText), never the raw stop code, and spells out invisible
 * characters in the objective and the files like every other card.
 */
import { describe, expect, it } from "vitest";
import type { TurnSummary } from "../src/agent/types.js";
import { translate, type Lang } from "../web/i18n-strings.js";
import { handoffRows } from "../web/project/handoff-rows.js";

type StopReason = NonNullable<TurnSummary["stoppedBy"]>;

const ALL: readonly StopReason[] = ["done", "step-cap", "user", "error", "quota", "requests", "deadline", "stuck", "sandbox-lost", "budget"];
const words = (lang: Lang) => (key: Parameters<typeof translate>[1], vars?: Readonly<Record<string, string | number>>): string => translate(lang, key, vars);
const handoff = (ended: string, objective = "Arregla las facturas") => ({ objective, files: [] as string[], ended });

describe("the handoff card's rows (S6-R2-02)", () => {
  it("says how the turn ended in the terminal's words, in Spanish and English", () => {
    expect(handoffRows(handoff("done"), words("es"))).toEqual(["Objetivo: Arregla las facturas", "Final: completado"]);
    expect(handoffRows(handoff("done"), words("en"))).toEqual(["Goal: Arregla las facturas", "Ended: finished"]);
    expect(handoffRows(handoff("step-cap"), words("es")).at(-1)).toBe("Final: paró en el límite de pasos");
    expect(handoffRows(handoff("user"), words("es")).at(-1)).toBe("Final: lo paraste tú");
    expect(handoffRows(handoff("sandbox-lost"), words("en")).at(-1)).toBe("Ended: the sandbox stopped responding");
  });

  it("has words for every stop reason, never the code itself", () => {
    for (const lang of ["es", "en"] as const) {
      for (const reason of ALL) {
        const last = handoffRows(handoff(reason), words(lang)).at(-1) ?? "";
        expect(last).not.toMatch(new RegExp(`: ${reason}$`, "u"));
        expect(last).not.toMatch(/⟨U\+/u);
      }
    }
  });

  it("an unknown code is shown spelled out, not dropped", () => {
    expect(handoffRows(handoff("nuevo​código"), words("es")).at(-1)).toBe("Final: nuevo⟨U+200B⟩código");
  });

  it("spells out invisible characters in the objective, the files and the failure", () => {
    const rows = handoffRows({
      objective: "factura​fdp.js", files: ["src/a‮b.ts"], failing: { command: "npm​ test", error: "boom" }, ended: "error",
    }, words("es"));
    expect(rows).toEqual([
      "Objetivo: factura⟨U+200B⟩fdp.js",
      "Archivos: src/a⟨U+202E⟩b.ts",
      "Último fallo: npm⟨U+200B⟩ test — boom",
      "Final: paró por un error",
    ]);
  });
});
