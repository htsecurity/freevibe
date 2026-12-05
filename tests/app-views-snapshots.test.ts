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
