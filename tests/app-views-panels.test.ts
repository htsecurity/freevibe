import { afterAll, describe, expect, it } from "vitest";
import { buildFileDiff } from "../src/agent/diff.js";
import type { ToolResult } from "../src/agent/types.js";
import { getLang, setLang } from "../src/lib/lang.js";
import { firstRunPrompt, homeFolderPrompt, nextTimeLine, refusedFolderLines, type RefusedFolder } from "../src/app/views/first-run.js";
import { helpDetailLines, helpLines, HELP_COMMANDS } from "../src/app/views/help.js";
import { keyDetailPrompt, keysPanelLines, keysPanelPrompt, type KeysPanelRow } from "../src/app/views/keys-panel.js";
import { AGENT_ROUTES, modelPickerPrompt } from "../src/app/views/model-picker.js";
import { statusPanelLines } from "../src/app/views/status-panel.js";
import { MAX_CARD_DIFF_ROWS, MAX_OUTPUT_TAIL, toolCardLines, type ToolCard } from "../src/app/views/tool-card.js";
import { toolGroupsPrompt, toolsPrompt } from "../src/app/views/tools-panel.js";
import { usageDetailLines, usagePanelPrompt } from "../src/app/views/usage-panel.js";
import { welcomeLines } from "../src/app/views/welcome.js";
import { LANGS, NOW, overflowing, plain, provider, renderPrompt, usageRows, viewContext, WIDTHS } from "./app-views-fixtures.js";

/** The other views of the §13 S14 row: tool cards, pickers and panels, in es and en at every width. */

const done = (summary: { en: string; es: string }, extra: Partial<ToolResult> = {}): ToolResult => ({ content: "", ok: true, summary, ...extra });

describe("panels and cards", () => {
  const lang = getLang();
  afterAll(() => setLang(lang));

  it("tool card: one line, glyph by state, status right-aligned when it fits", () => {
    const ctx = viewContext(80, "es");
    const read: ToolCard = { call: { id: "1", name: "read_file", args: JSON.stringify({ path: "slugify.js" }) }, state: { kind: "finished", result: done({ en: "18 lines", es: "18 líneas" }), declined: false } };
    const [line] = plain(toolCardLines(read, ctx));
    expect(line).toMatch(/^ {3}○ Leer {2}slugify\.js +✓ 18 líneas$/u);
    expect(line?.length).toBe(ctx.width);
    const declined: ToolCard = { ...read, state: { kind: "finished", result: done({ en: "x", es: "x" }), declined: true } };
    expect(plain(toolCardLines(declined, ctx))[0]).toContain("! rechazado");
    const awaiting: ToolCard = { call: { id: "2", name: "run_command", args: JSON.stringify({ command: "npm test" }) }, state: { kind: "awaiting" } };
    expect(plain(toolCardLines(awaiting, ctx))[0]).toContain("● Ejecutar  npm test");
  });

  it("tool card: untrusted args never break the line; malformed JSON is tolerated", () => {
    const ctx = viewContext(40, "en");
    const evil: ToolCard = { call: { id: "1", name: "write_file", args: JSON.stringify({ path: "a\u001b]0;x\u0007\nb.js" }) }, state: { kind: "running" } };
    const lines = toolCardLines(evil, ctx);
    expect(overflowing(lines, ctx.width)).toEqual([]);
    expect(plain(lines).join("")).not.toContain("\u001b]");
    const broken: ToolCard = { call: { id: "2", name: "grep", args: "{not json" }, state: { kind: "running" } };
    expect(plain(toolCardLines(broken, ctx))[0]).toContain("Search");
  });

  it("tool card: an edit shows at most 20 diff rows, then «… N más (/diff)»", () => {
    const ctx = viewContext(80, "es");
    const before = Array.from({ length: 80 }, (_, i) => `a${i}`).join("\n");
    const after = Array.from({ length: 80 }, (_, i) => `b${i}`).join("\n");
    const card: ToolCard = { call: { id: "1", name: "edit_file", args: JSON.stringify({ path: "x.txt" }) }, state: { kind: "finished", result: done({ en: "ok", es: "ok" }, { diff: buildFileDiff("x.txt", before, after) }), declined: false, approved: true } };
    const lines = plain(toolCardLines(card, ctx));
    expect(lines[0]).toContain("(+80 −80)");
    expect(lines[0]).toContain("aprobado");
    expect(lines).toHaveLength(1 + MAX_CARD_DIFF_ROWS + 1);
    expect(lines.at(-1)).toContain("… 140 más (/diff)");
  });

  it("tool card: a running command shows its last 8 output lines, stripped", () => {
    const ctx = viewContext(80, "es");
    const output = Array.from({ length: 12 }, (_, i) => `line ${i}\u001b[31m`);
    const card: ToolCard = { call: { id: "1", name: "run_command", args: JSON.stringify({ command: "npm test" }) }, state: { kind: "running" }, output };
    const lines = plain(toolCardLines(card, ctx));
    expect(lines).toHaveLength(1 + MAX_OUTPUT_TAIL);
    expect(lines.at(-1)).toContain("│ line 11");
    expect(lines.join("")).not.toContain("\u001b");
  });

  it("model picker: routes first (current marked), tools-tagged models before untagged", () => {
    const ctx = viewContext(80, "es");
    const prompt = modelPickerPrompt(
      {
        current: "groq/openai/gpt-oss-120b",
        models: [
          { provider: "cloudflare", model: "@cf/openai/gpt-oss-120b", tools: false, privacy: "no", keyState: "key" },
          { provider: "groq", model: "openai/gpt-oss-120b", tools: true, privacy: "unknown", keyState: "key", lastLatencyMs: 420 },
        ],
      },
      ctx,
    );
    expect(prompt.options.map((option) => option.value)).toEqual([...AGENT_ROUTES, "groq/openai/gpt-oss-120b", "cloudflare/@cf/openai/gpt-oss-120b"]);
    expect(prompt.initialIndex).toBe(AGENT_ROUTES.length);
    expect(plain([prompt.options[0]?.label ?? ("" as never)])[0]).toBe("automático");
    expect(plain([prompt.options[6]?.detail ?? ("" as never)])[0]).toContain("herramientas sin confirmar");
    expect(plain([prompt.options[5]?.detail ?? ("" as never)])[0]).toContain("última 420 ms");
  });

  it("keys panel: masked values through safeLabel, add and remove keys, details with the signup page", () => {
    const ctx = viewContext(80, "es");
    const rows: KeysPanelRow[] = [
      { provider: "Groq", providerId: "groq", envName: "GROQ_API_KEY", masked: "gsk_…a1b2\u001b[2J", source: "file", optional: false, state: { kind: "ready" } },
      { provider: "Kilo", providerId: "kilo", envName: "KILO_API_KEY", masked: undefined, source: undefined, optional: true },
    ];
    const prompt = keysPanelPrompt(rows, ctx);
    expect(prompt.extraKeys).toEqual({ a: { kind: "add" }, x: { kind: "remove" } });
    expect(prompt.options.map((option) => option.value)).toEqual([{ kind: "details", provider: "groq" }, { kind: "details", provider: "kilo" }]);
    const text = plain(renderPrompt(prompt, ctx)).join("\n");
    expect(text).not.toContain("\u001b[2J");
    expect(text).toContain("sin definir (opcional, funciona sin ella)");
    expect(plain(keysPanelLines(rows, ctx)).join("\n")).toContain("GROQ_API_KEY");
    const detail = keyDetailPrompt(provider("groq"));
    expect(detail.extraKeys).toEqual({ o: "open" });
    expect(plain(detail.body).join("\n")).toContain(provider("groq").urls.signup);
  });

  it("tools panel: groups, then configure or open", () => {
    const ctx = viewContext(80, "en");
    const groups = toolGroupsPrompt([{ group: "agents", items: 4 }, { group: "hosting", items: 9 }]);
    expect(groups.options.map((option) => option.value)).toEqual(["agents", "hosting"]);
    const tools = toolsPrompt("agents", [
      { id: "aider", name: "Aider", url: "https://aider.chat", configurator: "aider", note: { en: "free with your keys", es: "gratis con tus claves" } },
      { id: "other", name: "Other", url: "https://example.com" },
      { id: "bare", name: "Bare" },
    ], ctx);
    expect(tools.options.map((option) => option.value)).toEqual([{ kind: "configure", id: "aider" }, { kind: "open", url: "https://example.com" }]);
    expect(plain(tools.body).join("")).toContain("Bare");
    expect(tools.cancelValue).toEqual({ kind: "back" });
  });

  it("status panel: gateway, benches with absolute times, daemon, folder, mode, shell, session", () => {
    for (const language of LANGS) {
      for (const columns of WIDTHS) {
        const ctx = viewContext(columns, language);
        const lines = statusPanelLines(
          {
            gateway: { port: 51234, routes: ["freevibe/agent", "freevibe/agent-local"], benches: [{ key: "p:gemini", until: NOW + 23 * 60_000, reason: "rate_limited" }] },
            daemon: { port: 4141, running: false },
            folder: "~/proyectos/panaderia",
            mode: "plan",
            shell: "bash",
            sessionId: "2026-12-04-abc",
            instructions: [{ name: "AGENTS.md", bytes: 2_150 }],
          },
          ctx,
        );
        expect(overflowing(lines, ctx.width)).toEqual([]);
        const text = plain(lines).join(" ").replace(/\s+/gu, " ");
        expect(text).toContain("51234");
        expect(text).toContain("11:05");
        expect(text).toContain("4141");
      }
    }
  });

  it("help: grouped commands, keys, modes; /ayuda <cmd> by any alias; unknown commands are named", () => {
    const ctx = viewContext(80, "es");
    const help = plain(helpLines(ctx)).join("\n");
    for (const group of ["Trabajo", "IA gratis", "Uso", "Sesión", "App", "Teclas", "Modos"]) expect(help).toContain(group);
    for (const entry of HELP_COMMANDS) expect(help).toContain(entry.names[0]);
    expect(plain(helpDetailLines("model", ctx)).join("")).toContain("/modelo");
    expect(plain(helpDetailLines("/nada", ctx)).join("")).toContain("No existe el comando /nada");
  });

  it("first run: zero keys and no keyless provider; the $HOME warning; refusals; next-time line", () => {
    for (const language of LANGS) {
      const ctx = viewContext(40, language);
      const prompt = firstRunPrompt({ folder: "~/p" }, ctx);
      expect(prompt.options.map((option) => option.value)).toEqual(["trust", "exit"]);
      expect(prompt.cancelValue).toBe("exit");
      expect(overflowing(renderPrompt(prompt, ctx), ctx.width)).toEqual([]);
      const home = homeFolderPrompt(ctx);
      expect(home.options.map((option) => option.value)).toEqual(["create", "stay", "exit"]);
      const reasons: RefusedFolder[] = ["filesystem-root", "system-folder", "inside-freevibe-home", "inside-work-root", "protected-root"];
      const texts = reasons.map((reason) => plain(refusedFolderLines(reason, ctx)).join(""));
      expect(new Set(texts).size).toBe(reasons.length);
      for (const reason of reasons) expect(overflowing(refusedFolderLines(reason, ctx), ctx.width)).toEqual([]);
    }
    viewContext(80, "es");
    expect(plain([nextTimeLine("~/proyectos/tienda")])[0]).toBe("La próxima vez: cd ~/proyectos/tienda && freevibe");
  });

  it("welcome: no ready provider, no instructions, subfolder hint", () => {
    const ctx = viewContext(80, "en");
    const text = plain(welcomeLines({ version: "0.1.0", folder: "~/p/sub", git: false, mode: "auto-edit", model: "groq/openai/gpt-oss-120b", ready: [], instructions: [], subfolder: true }, ctx)).join("\n");
    expect(text).toContain("freevibe 0.1.0 — every free AI, one program");
    expect(text).toContain("nothing ready in the cloud");
    expect(text).toContain("/init writes AGENTS.md");
    expect(text).toContain("The agent will only see this subfolder.");
    expect(text).toContain("groq/openai/gpt-oss-120b");
  });

  it("/uso as a choice and its detail view", () => {
    for (const language of LANGS) {
      for (const columns of WIDTHS) {
        const ctx = viewContext(columns, language);
        const rows = usageRows();
        const prompt = usagePanelPrompt(rows, ctx);
        expect(prompt.extraKeys).toEqual({ r: { kind: "refresh" } });
        expect(prompt.cancelValue).toEqual({ kind: "close" });
        expect(overflowing(renderPrompt(prompt, ctx), ctx.width)).toEqual([]);
        const groq = rows[1];
        if (!groq) throw new Error("no groq row");
        const detail = usageDetailLines(groq, ctx);
        expect(overflowing(detail, ctx.width)).toEqual([]);
        const text = plain(detail).join(" ");
        expect(text).toContain("openai/gpt-oss-120b");
        expect(text).toContain("https://");
      }
    }
  });
});
