import { afterAll, describe, expect, it } from "vitest";
import { getLang, setLang } from "../src/lib/lang.js";
import type { SafeText } from "../src/lib/safe-text.js";
import { firstRunPrompt } from "../src/app/views/first-run.js";
import { footerLines } from "../src/app/views/footer.js";
import type { ViewContext } from "../src/app/views/format.js";
import { quotaOf } from "../src/app/views/format.js";
import { permissionPrompt } from "../src/app/views/permission-prompt.js";
import { quotaCardPrompt } from "../src/app/views/quota-card.js";
import { usagePanelLines } from "../src/app/views/usage-panel.js";
import { welcomeLines } from "../src/app/views/welcome.js";
import { commandRequest, fileRequest, frame, HOUR, LANGS, NOW, ORIGIN, overflowing, provider, RED_REQUEST, renderPrompt, usageRows, viewContext, WIDTHS } from "./app-views-fixtures.js";

/**
 * Spec §12.3 render snapshots: welcome, first-run card, footer, the three permission prompts, the
 * quota card and the /uso panel, in es and en at 40, 80 and 120 columns, as @xterm/headless shows
 * them. Every row is first checked to fit the width the view was given (the emulator would wrap it).
 */

type View = (ctx: ViewContext) => SafeText[];

const views: Readonly<Record<string, View>> = {
  welcome: (ctx) =>
    welcomeLines(
      {
        version: "0.1.0",
        folder: "~/proyectos/panaderia",
        git: true,
        mode: "ask",
        model: "freevibe/agent",
        ready: [{ name: "Kilo", keyless: true }],
        local: { model: "qwen3.5", contextTokens: 16_384 },
        instructions: [{ name: "AGENTS.md", bytes: 2_150 }],
      },
      ctx,
    ),
  "welcome-last-session": (ctx) =>
    welcomeLines(
      {
        version: "0.1.0",
        folder: "~/proyectos/panaderia",
        git: true,
        branch: "main",
        mode: "ask",
        model: "freevibe/agent",
        ready: [{ name: "Kilo", keyless: true }],
        instructions: [],
        lastSession: { ageMs: 55 * 60_000, firstPrompt: "Haz un video de 30 segundos con el logo de la panadería y música suave" },
      },
      ctx,
    ),
  "welcome-paid": (ctx) =>
    welcomeLines(
      {
        version: "0.1.0",
        folder: "/Users/ana/proyectos/app",
        git: true,
        branch: "main",
        mode: "ask",
        model: "openrouter/anthropic/claude-sonnet-5.5",
        facts: { name: "Anthropic: Claude Sonnet 5.5", isFree: false, inputPer1M: 2, outputPer1M: 10 },
        ready: [{ name: "OpenRouter", keyless: false }, { name: "Kilo", keyless: true }],
        instructions: [],
        roles: { architect: "google/gemini-4-hydrogen", advisor: "anthropic/claude-haiku-5.5" },
        roleFacts: {
          "google/gemini-4-hydrogen": { name: "Google: Gemini 4 Hydrogen", isFree: false, inputPer1M: 1.5, outputPer1M: 7.5 },
          "anthropic/claude-haiku-5.5": { name: "Anthropic: Claude Haiku 5.5", isFree: false, inputPer1M: 0.1, outputPer1M: 0.5 },
        },
        effort: "medium",
        isolated: false,
      },
      ctx,
    ),
  "first-run": (ctx) =>
    renderPrompt(
      firstRunPrompt({ folder: "~/proyectos/panaderia", keyless: { name: "Kilo", hourlyLimit: 200, sharedNetwork: true, mayTrain: true }, localSuggestion: "qwen3.5" }, ctx),
      ctx,
    ),
  footer: (ctx) => {
    const kilo = usageRows()[0];
    const meter = kilo?.usage.meters[0];
    return footerLines(
      {
        last: { origin: ORIGIN, privacy: "yes" },
        model: "freevibe/agent",
        context: { estimate: 3_100 },
        turnRequests: 5,
        meters: meter ? [{ provider: "kilo", meter, quota: quotaOf(provider("kilo"), meter) }] : [],
        mode: "ask",
        chatOnly: false,
        running: true,
      },
      ctx,
    );
  },
  "footer-full": (ctx) =>
    footerLines(
      {
        last: { origin: { provider: "openrouter", model: "nvidia/nemotron-3-ultra-550b-a55b:free", served: "nvidia/nemotron-3-ultra-550b-a55b:free" }, privacy: "no" },
        facts: { name: "NVIDIA: Nemotron 3 Ultra", isFree: true, inputPer1M: 0, outputPer1M: 0, contextLength: 1_000_000 },
        model: "openrouter/nvidia/nemotron-3-ultra-550b-a55b:free",
        context: { estimate: 12_000, limit: 1_000_000 },
        turnRequests: 0,
        meters: [],
        mode: "ask",
        chatOnly: false,
        effort: "medium",
        sessionCostUsd: 1.2,
        budgetUsd: 20,
        running: false,
        notice: { kind: "loop-detected", loopKind: "repeat", summary: "same edit" },
      },
      ctx,
    ),
  "permission-file": (ctx) => renderPrompt(permissionPrompt(fileRequest(), ctx), ctx),
  "permission-command": (ctx) =>
    renderPrompt(permissionPrompt(commandRequest("npm test", { runsProjectCode: true }, "ejecuto los tests para comprobar el cambio"), ctx, { firstCommand: true }), ctx),
  "permission-red": (ctx) => renderPrompt(permissionPrompt(RED_REQUEST, ctx), ctx),
  "quota-card": (ctx) => {
    const rows = usageRows();
    return renderPrompt(
      quotaCardPrompt(
        {
          model: "freevibe/agent",
          rows: [rows[0], rows[3]].flatMap((row) => (row ? [{ usage: { ...row.usage, state: { kind: "exhausted" as const } }, ...(row.provider ? { provider: row.provider } : {}) }] : [])),
          waitUntil: { at: NOW + HOUR, basis: "freevibe" },
          localModel: "qwen3.5",
          addKeySuggestions: ["Groq", "Gemini"],
        },
        ctx,
      ),
      ctx,
    );
  },
  "usage-panel": (ctx) => usagePanelLines(usageRows(), ctx),
};

describe("view snapshots (es/en × 40/80/120 columns)", () => {
  const lang = getLang();
  afterAll(() => setLang(lang));

  for (const [name, view] of Object.entries(views)) {
    for (const language of LANGS) {
      for (const columns of WIDTHS) {
        it(`${name} · ${language} · ${columns}`, async () => {
          const ctx = viewContext(columns, language);
          const lines = view(ctx);
          expect(lines.length).toBeGreaterThan(0);
          expect(overflowing(lines, ctx.width)).toEqual([]);
          const shown = await frame(lines, columns);
          expect(shown.length).toBe(lines.length);
          expect(shown.join("\n")).toMatchSnapshot();
        });
      }
    }
  }
});
