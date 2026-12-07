import { afterAll, describe, expect, it } from "vitest";
import type { CustomPlanResult, RoleDetail } from "../src/agent/orchestrator/custom-planner.js";
import { getLang, setLang } from "../src/lib/lang.js";
import { planCardLines } from "../src/app/views/plan-card.js";
import { createTheme } from "../src/tui/theme.js";
import { LANGS, NOW, overflowing, plain, viewContext } from "./app-views-fixtures.js";

/** The /plan-uso card: a box (the confirm follows it), one row per role, readable at 80 columns. */

function detail(name: string, overrides: Partial<RoleDetail> = {}): RoleDetail {
  return { ref: `openrouter/${name}`, name, general: 54, coding: 48, source: "measured", isNew: false, isFree: false, priceLabel: "$1.50/$7.50", projectedUsd: 1.21, ...overrides };
}

const PLAN: CustomPlanResult = {
  source: "data",
  title: "Plan personalizado · tope $20 · 4 h",
  summary: "Analizados 373 modelos de 2 APIs: equipo con los mejores modelos baratos para programar toda la tarde.",
  budgetUsd: 20,
  hours: 4,
  effort: "high",
  preference: "balanced",
  assignments: { architect: "openrouter/a", coder: "openrouter/c", advisor: "openrouter/h", worker: "openrouter/w", reviewer: "openrouter/r" },
  roleNotes: { coder: "Escribe y prueba el código de cada paso." },
  roleDetails: {
    architect: detail("Google: Gemini 4 Hydrogen Preview Experimental", { isNew: true }),
    coder: detail("Claude Sonnet 5.5", { priceLabel: "$2/$10", projectedUsd: 4.05 }),
    advisor: detail("Claude Haiku 5.5", { priceLabel: "$0.10/$0.50", projectedUsd: 0.08 }),
    worker: detail("DeepSeek V4.1 Flash (1017)", { priceLabel: "$0.02/$0.20", projectedUsd: 0.02, source: "price" }),
    reviewer: detail("Nemotron 3 Ultra", { isFree: true, priceLabel: "gratis", projectedUsd: 0, source: "none" }),
  },
  recommendations: ["Sube a «máx» solo en bugs críticos (/esfuerzo)."],
  missingApiTips: ["Conecta Groq para subtareas gratis más rápidas."],
  projection: { hours: 4, effort: "high", totalRequests: 180, totalUsd: 5.38, singleFlagshipUsd: 7.7, savingsPct: 30, roles: [] },
  scannedModelsCount: 373,
  newModels: [],
  marketAsOf: NOW - 10 * 60_000,
  overBudget: true,
};

const ROLES: Record<"es" | "en", readonly string[]> = {
  es: ["arquitecto", "programador", "asesor", "subtareas", "revisor"],
  en: ["architect", "coder", "advisor", "worker", "reviewer"],
};

describe("plan card", () => {
  const lang = getLang();
  afterAll(() => setLang(lang));

  it("keeps one row per role at 80 and 120 columns, with every row inside the box", () => {
    for (const language of LANGS) {
      for (const columns of [80, 120]) {
        const ctx = viewContext(columns, language);
        const lines = planCardLines(PLAN, ["Gemini 4 Neon"], ctx);
        const text = plain(lines);
        expect(overflowing(lines, ctx.width)).toEqual([]);
        for (const role of ROLES[language]) {
          const rows = text.filter((row) => row.startsWith(`│ ${role} `));
          expect(rows, `${language} ${columns} ${role}`).toHaveLength(1);
        }
        const coder = text.find((row) => row.startsWith(`│ ${ROLES[language][1]} `));
        expect(coder).toContain("Claude Sonnet 5.5");
        expect(coder).toContain("$2/$10/1M");
        expect(coder).toContain("~$4.05");
        // The API's "Org: " prefix is noise next to the role.
        expect(text.join("\n")).not.toContain("Google:");
        // Score and price start in the same column on every role row.
        const rows = ROLES[language].slice(0, 4).map((role) => text.find((row) => row.startsWith(`│ ${role} `)) ?? "");
        expect(new Set(rows.map((row) => row.indexOf("$"))).size).toBe(1);
      }
    }
  });

  it("keeps its content: summary, budget bar, effort, notes, new models, tips and the data line", () => {
    const ctx = viewContext(120, "es");
    const text = plain(planCardLines(PLAN, ["Gemini 4 Neon"], ctx)).join("\n");
    for (const part of ["Plan personalizado", "Analizados 373 modelos", "~$5.38", "de $20.00", "esfuerzo", "alto", "Escribe y prueba", "Nuevos este mes: Gemini 4 Neon", "Sube a «máx»", "Conecta Groq", "hace 10 min", "NUEVO", "gratis"]) {
      expect(text).toContain(part);
    }
  });

  it("never prints «gratis/1M»: a zero-priced model reads as free even when its flag says paid", () => {
    const ctx = viewContext(80, "es");
    const zero: CustomPlanResult = { ...PLAN, roleDetails: { ...PLAN.roleDetails, worker: detail("Gemma 4 31B", { isFree: false, priceLabel: "gratis", projectedUsd: 0 }) } };
    const text = plain(planCardLines(zero, [], ctx)).join("\n");
    expect(text).not.toContain("/1M ~$0.00");
    expect(text).not.toMatch(/(?:gratis|free)\/1M/u);
  });

  it("draws its marks from the glyph table: no ⚠ or ━, ASCII under FREEVIBE_ASCII", () => {
    const ctx = viewContext(80, "es");
    const unicode = plain(planCardLines(PLAN, [], ctx)).join("\n");
    expect(unicode).not.toMatch(/[⚠━]/u);
    expect(unicode).toContain("! Ni el equipo más barato");
    expect(unicode).toMatch(/█+░+/u);
    const ascii = plain(planCardLines(PLAN, [], { ...ctx, theme: createTheme({ color: true, ascii: true }) })).join("\n");
    expect(ascii).not.toMatch(/[★█░━⚠→╭│]/u);
  });
});
