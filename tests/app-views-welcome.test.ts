import { describe, expect, it } from "vitest";
import type { Lang } from "../src/lib/lang.js";
import { MASCOT_COLUMNS } from "../src/app/views/mascot.js";
import { welcomeLines, type WelcomeModel } from "../src/app/views/welcome.js";
import { createTheme } from "../src/tui/theme.js";
import { commandHint } from "../src/lib/command-install.js";
import { overflowing, plain, viewContext } from "./app-views-fixtures.js";

/**
 * The welcome card keeps every fact whole: segments (cap, APIs, local model, each team member) move
 * to the next row instead of being cut, a money value is never cut, and the mascot gives way first.
 */

const full: WelcomeModel = {
  version: "0.1.0",
  folder: "~/proyectos/app",
  git: true,
  branch: "feat/smart-models",
  mode: "auto-edit",
  model: "anthropic/claude-sonnet-5.5",
  facts: { name: "Anthropic: Claude Sonnet 5.5", isFree: false, inputPer1M: 2, outputPer1M: 10 },
  ready: [{ name: "OpenRouter", keyless: false }, { name: "Groq", keyless: false }],
  local: { model: "qwen3.5:14b", contextTokens: 32_768 },
  instructions: [],
  effort: "high",
  budgetUsd: 20,
  isolated: false,
  roles: { advisor: "anthropic/claude-haiku-5.5", worker: "groq/openai/gpt-oss-120b", architect: "google/gemini-4-hydrogen" },
  roleFacts: {
    "anthropic/claude-haiku-5.5": { name: "Anthropic: Claude Haiku 5.5", isFree: false, inputPer1M: 0.1, outputPer1M: 0.5 },
    "google/gemini-4-hydrogen": { name: "Google: Gemini 4 Hydrogen", isFree: false, inputPer1M: 1.5, outputPer1M: 7.5 },
  },
  goal: "Terminar la tienda online con pagos y panel de pedidos para la panadería",
  sandbox: "online",
};

const FACTS: Record<Lang, readonly string[]> = {
  es: ["~/proyectos/app", "git feat/smart-models", "Auto-editar", "Claude Sonnet 5.5 $2/$10", "esfuerzo alto", "tope $20.00", "3 APIs", "local qwen3.5:14b (33k)",
    "Arquitecto Gemini 4 Hydrogen $1.5/$7.5", "Asesor Claude Haiku 5.5 $0.10/$0.50", "Subtareas GPT-OSS 120B", "con red (auto-ejecución + paquetes)"],
  en: ["~/proyectos/app", "git feat/smart-models", "Auto-edit", "Claude Sonnet 5.5 $2/$10", "effort high", "cap $20.00", "3 APIs", "local qwen3.5:14b (33k)",
    "Architect Gemini 4 Hydrogen $1.5/$7.5", "Advisor Claude Haiku 5.5 $0.10/$0.50", "Worker GPT-OSS 120B", "online (auto-exec + packages)"],
};

/** The rows inside the box, without its border. */
function cardRows(lines: readonly string[]): string[] {
  const bottom = lines.findIndex((line, index) => index > 0 && (line.startsWith("╰") || line.startsWith("+")));
  return lines.slice(1, bottom).map((line) => line.slice(2, -2));
}

/** A money value or a number cut by an ellipsis: `$20.0…`, `$0.50 ·…`. */
const CUT_MONEY = /[$\d.,/]\s?…|[$\d]\S*\s·…/u;

describe("welcome card keeps every fact whole", () => {
  for (const [lang, columns] of [["es", 80], ["es", 120], ["en", 80], ["en", 120]] as const) {
    it(`shows cap, APIs, local model, folder and the whole team · ${lang} · ${columns}`, () => {
      const ctx = viewContext(columns, lang);
      const lines = welcomeLines(full, ctx);
      expect(overflowing(lines, ctx.width)).toEqual([]);
      const rows = cardRows(plain(lines));
      const text = rows.join("\n");
      for (const fact of FACTS[lang]) expect(text).toContain(fact);
      for (const row of rows) expect(row).not.toMatch(CUT_MONEY);
    });
  }

  for (const [lang, columns] of [["es", 40], ["en", 40], ["es", 63]] as const) {
    it(`never cuts a money value on a narrow terminal · ${lang} · ${columns}`, () => {
      const ctx = viewContext(columns, lang);
      const lines = welcomeLines(full, ctx);
      expect(overflowing(lines, ctx.width)).toEqual([]);
      const rows = cardRows(plain(lines));
      for (const row of rows) expect(row).not.toMatch(CUT_MONEY);
      const text = rows.join("\n");
      for (const money of ["$2/$10", "$20.00", "$1.5/$7.5", "$0.10/$0.50"]) expect(text).toContain(money);
    });
  }

  it("keeps the facts whole without colour and with ASCII glyphs", () => {
    for (const ctx of [viewContext(80, "es", false), { ...viewContext(80, "es"), theme: createTheme({ color: true, ascii: true }) }]) {
      const lines = welcomeLines(full, ctx);
      expect(overflowing(lines, ctx.width)).toEqual([]);
      const text = cardRows(plain(lines)).join("\n");
      for (const fact of FACTS.es) expect(text).toContain(fact);
    }
  });

  it("drops the mascot before cutting a fact that fits without it", () => {
    // 58 cells: wider than the 54-cell column beside the mascot, narrower than the 72-cell box.
    const folder = "~/proyectos/clientes/panaderia-la-espiga/tienda-online-v2";
    const ctx = viewContext(80, "es");
    const rows = plain(welcomeLines({ ...full, folder }, ctx));
    expect(rows.some((row) => /[▀▄]/u.test(row))).toBe(false);
    expect(cardRows(rows).join("\n")).toContain(folder);
    expect(rows[1]?.slice(2, 2 + MASCOT_COLUMNS)).not.toMatch(/^[▀▄ ]+$/u);
  });

  it("a $0 cap reads «solo gratis» / «free only», as /maxcost says it, never «tope $0.00»", () => {
    const es = plain(welcomeLines({ ...full, budgetUsd: 0 }, viewContext(120, "es"))).join(" ");
    expect(es).toContain("solo gratis");
    expect(es).not.toContain("tope $0.00");
    const en = plain(welcomeLines({ ...full, budgetUsd: 0 }, viewContext(120, "en"))).join(" ");
    expect(en).toContain("free only");
    expect(en).not.toContain("cap $0.00");
  });

  it("keeps the mascot when every fact fits beside it", () => {
    const rows = plain(welcomeLines(full, viewContext(80, "es")));
    expect(rows.some((row) => /[▀▄]/u.test(row))).toBe(true);
  });
});

const npxHint = commandHint({ kind: "one-shot" });

describe("install hint after an npx run (J38)", () => {
  it("is absent unless asked for", () => {
    const text = plain(welcomeLines(full, viewContext(100, "es"))).join("\n");
    expect(text).not.toContain("npm install -g");
  });

  it("says how to type just freevibe, in each language, with the command alone on one row", () => {
    // 80 columns is macOS Terminal's default: the command must never be split across rows (J38 review).
    for (const [lang, lead] of [["es", "Para escribir solo freevibe (y usar sus comandos), instálalo una vez:"], ["en", "To type just freevibe (and use its commands), install it once:"]] as const) {
      for (const width of [120, 80, 50, 30]) {
        const rows = plain(welcomeLines({ ...full, ...(npxHint ? { commandHint: npxHint } : {}) }, viewContext(width, lang)));
        expect(rows.join(" ").replace(/\s+/g, " ")).toContain(lead);
        expect(rows.map((row) => row.trim())).toContain("npm install -g https://github.com/htsecurity/freevibe/tarball/main");
      }
    }
  });
});

describe("hint for an install off PATH (J38)", () => {
  it("names the folder, then the line to paste alone on its own row", () => {
    const line = `printf '\\n%s\\n' 'export PATH="$HOME/.npm-global/bin:$PATH"' >> ~/.zshrc`;
    const hint = commandHint({ kind: "off-path", binDir: "/Users/ana/.npm-global/bin" }, () => line, "darwin");
    const rows = plain(welcomeLines({ ...full, ...(hint ? { commandHint: hint } : {}) }, viewContext(80, "es")));
    expect(rows.join(" ").replace(/\s+/g, " ")).toContain("freevibe está instalado en /Users/ana/.npm-global/bin, pero tu terminal no busca comandos ahí: pega esto y abre una terminal nueva:");
    expect(rows.map((row) => row.trim())).toContain(line);
  });

  it("keeps two spaces in a row in the folder name, so the pasted line points at the right folder", () => {
    const line = `printf '\\n%s\\n' 'export PATH="/Volumes/two  sp/bin:$PATH"' >> ~/.zshrc`;
    const hint = commandHint({ kind: "off-path", binDir: "/Volumes/two  sp/bin" }, () => line, "darwin");
    const rows = plain(welcomeLines({ ...full, ...(hint ? { commandHint: hint } : {}) }, viewContext(160, "en")));
    expect(rows.map((row) => row.trim())).toContain(line);
  });

  it("an unsafe folder name never reaches the terminal", () => {
    const hint = commandHint({ kind: "off-path", binDir: "/x/\u001b]0;pwned\u0007/bin" }, () => undefined, "darwin");
    const lines = welcomeLines({ ...full, ...(hint ? { commandHint: hint } : {}) }, viewContext(200, "en"));
    expect(lines.join("")).not.toContain("pwned");
    expect(plain(lines).join("\n")).toContain("freevibe is installed, but your terminal does not find it. Add the bin folder inside the one `npm prefix -g` prints to your PATH");
  });
});
