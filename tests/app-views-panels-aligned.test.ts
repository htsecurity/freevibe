import { afterAll, describe, expect, it } from "vitest";
import type { ModelStatRow, SessionStatsSnapshot } from "../src/agent/stats.js";
import { getLang, setLang } from "../src/lib/lang.js";
import { pricePerMillion } from "../src/app/views/format.js";
import { securityPanelLines } from "../src/app/views/security-panel.js";
import { statsPanelLines } from "../src/app/views/stats-panel.js";
import { statusPanelLines } from "../src/app/views/status-panel.js";
import { LANGS, NOW, overflowing, plain, viewContext, WIDTHS } from "./app-views-fixtures.js";

/** /seguridad, /estadisticas and /estado: output flows as indented text, values in one column. */

const BOX = /[╭╮╰╯│]/u;

function modelRow(overrides: Partial<ModelStatRow>): ModelStatRow {
  return {
    ref: "openrouter/nvidia/nemotron-3-ultra-550b-a55b:free", provider: "openrouter", model: "nvidia/nemotron-3-ultra-550b-a55b:free", role: "coder",
    requests: 2, promptTokens: 3_900, completionTokens: 128, cachedTokens: 0, tokensEstimated: false, reasoningChars: 180, totalLatencyMs: 4_200, costUsd: 0, isFree: true,
    ...overrides,
  };
}

function snapshot(byModel: readonly ModelStatRow[]): SessionStatsSnapshot {
  return {
    startedAt: NOW - 175_000, elapsedMs: 175_000, turns: 1, totalRequests: 3, totalPromptTokens: 5_900, totalCompletionTokens: 228, totalCachedTokens: 0, cacheSavingsUsd: 0,
    totalReasoningChars: 180, avgLatencyMs: 2_100, totalCostUsd: 0.01, estimatedSavingsUsd: 0, budgetUsd: 20, effort: "medium", filesEdited: 1, linesAdded: 4, linesRemoved: 0,
    commandsRun: 1, subtasksRun: 0, advisorCalls: 1, webCalls: 0, loopsDetected: 0, loopsResolved: 0, loopsBroken: 0, providerSwitches: 0, byModel, byTool: {},
  };
}

/** Column where the value starts on a `   Label   value` row. */
function valueColumn(row: string): number {
  const match = /^ {3}\S+(?: \S+)*? {2,}(?=\S)/u.exec(row);
  return match ? match[0].length : -1;
}

describe("aligned panels", () => {
  const lang = getLang();
  afterAll(() => setLang(lang));

  it("/seguridad in host mode: no box, one warning line, every value in the same column", () => {
    for (const language of LANGS) {
      for (const columns of [80, 120]) {
        const ctx = viewContext(columns, language);
        const lines = securityPanelLines({ kind: "host" }, ctx);
        const text = plain(lines);
        expect(overflowing(lines, ctx.width)).toEqual([]);
        expect(text.some((row) => BOX.test(row))).toBe(false);
        expect(text.filter((row) => row.trimStart().startsWith("! "))).toHaveLength(1);
        const facts = text.filter((row) => /^ {3}\S/u.test(row) && !row.trimStart().startsWith("!"));
        const starts = new Set(facts.map(valueColumn));
        expect(facts.length).toBeGreaterThanOrEqual(3);
        expect([...starts]).toHaveLength(1);
      }
    }
  });

  it("/seguridad in a sandbox: isolation, network, copy, limits and changes aligned", () => {
    const ctx = viewContext(120, "es");
    const text = plain(securityPanelLines({ kind: "sandbox", tier: "docker", grade: "attended", network: "none" }, ctx));
    const facts = text.filter((row) => /^ {3}\S/u.test(row));
    expect(facts.map((row) => row.trim().split(/\s{2,}/u)[0])).toEqual(["Aislamiento", "Red", "Copia", "Límites", "Cambios", "Datos"]);
    expect(new Set(facts.map(valueColumn)).size).toBe(1);
    expect(text.join("\n")).not.toContain("! ");
  });

  it("/estadisticas: no box; one row per model with role, requests, tokens, cost in their own columns", () => {
    const rows = [
      modelRow({}),
      modelRow({ ref: "openrouter/anthropic/claude-haiku-4.5", model: "anthropic/claude-haiku-4.5", role: "advisor", requests: 1, promptTokens: 2_000, completionTokens: 100, costUsd: 0.01, isFree: false }),
    ];
    for (const language of LANGS) {
      for (const columns of WIDTHS) {
        const ctx = viewContext(columns, language);
        const lines = statsPanelLines(snapshot(rows), ctx);
        const text = plain(lines);
        expect(overflowing(lines, ctx.width)).toEqual([]);
        expect(text.some((row) => BOX.test(row))).toBe(false);
        if (columns < 80) continue;
        const nemotron = text.filter((row) => row.includes("Nemotron 3 Ultra"));
        const haiku = text.filter((row) => row.includes("Haiku 4.5"));
        expect(nemotron).toHaveLength(1);
        expect(haiku).toHaveLength(1);
        const role = language === "es" ? "Programador" : "Coder";
        expect(nemotron[0]).toMatch(new RegExp(`Nemotron 3 Ultra +${role} +2 +3[.,]9k/128`, "u"));
        // The role column starts at the same cell on both rows, and so does the cost.
        expect(nemotron[0]?.indexOf(role)).toBe(haiku[0]?.indexOf(language === "es" ? "Asesor" : "Advisor"));
        const free = language === "es" ? "gratis" : "free";
        expect(nemotron[0]?.indexOf(free)).toBe(haiku[0]?.indexOf("~$"));
      }
    }
  });

  it("/estadisticas at 120 columns shows the latency and a share bar of tokens", () => {
    const ctx = viewContext(120, "es");
    const text = plain(statsPanelLines(snapshot([modelRow({})]), ctx));
    const row = text.find((line) => line.includes("Nemotron 3 Ultra"));
    expect(row).toMatch(/2,1 s +gratis +█{10} 100 %$/u);
    expect(text.some((line) => /Modelo +Rol +Pet\./u.test(line))).toBe(true);
  });

  it("/estado: the label column fits the longest label in both languages", () => {
    for (const language of LANGS) {
      const ctx = viewContext(120, language);
      const text = plain(statusPanelLines({
        gateway: { port: 51234, routes: ["freevibe/agent"], benches: [] },
        daemon: { port: 4141, running: false }, folder: "~/p", mode: "plan", shell: "bash", sessionId: "s", instructions: [],
      }, ctx));
      const rows = text.filter((row) => /^ {3}\S/u.test(row));
      expect(rows.length).toBeGreaterThanOrEqual(8);
      expect(new Set(rows.map(valueColumn)).size).toBe(1);
    }
  });

  it("prices: /1M only on paid models", () => {
    viewContext(80, "es");
    expect(plain([pricePerMillion({ isFree: true, inputPer1M: 0, outputPer1M: 0 })])).toEqual(["gratis"]);
    expect(plain([pricePerMillion({ isFree: false, inputPer1M: 0.27, outputPer1M: 1.1 })])[0]).toMatch(/^\$0\.27\/\$1\.1\d*\/1M$/u);
  });
});
