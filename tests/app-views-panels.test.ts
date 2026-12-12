import { afterAll, describe, expect, it } from "vitest";
import { textWidth } from "../src/tui/width.js";
import { PALETTE } from "../src/tui/theme.js";
import { EMPTY_SAFE } from "../src/lib/safe-text.js";
import { stripSgr } from "./helpers/fake-tty.js";
import { buildFileDiff } from "../src/agent/diff.js";
import type { ToolResult } from "../src/agent/types.js";
import { getLang, setLang } from "../src/lib/lang.js";
import { firstRunPrompt, homeFolderPrompt, nextTimeLine, refusedFolderLines, type RefusedFolder } from "../src/app/views/first-run.js";
import { helpDetailLines, helpLines, HELP_COMMANDS } from "../src/app/views/help.js";
import { roleLabel, roleTitle, usageRoleLabel } from "../src/app/views/role-labels.js";
import { keyDetailPrompt, keysPanelLines, keysPanelPrompt, type KeysPanelRow } from "../src/app/views/keys-panel.js";
import { AGENT_ROUTES, modelPickerPrompt } from "../src/app/views/model-picker.js";
import { statusPanelLines } from "../src/app/views/status-panel.js";
import { MAX_CARD_DIFF_ROWS, MAX_OUTPUT_TAIL, toolCardLines, type ToolCard } from "../src/app/views/tool-card.js";
import { toolGroupsPrompt, toolsPrompt } from "../src/app/views/tools-panel.js";
import { readyUsageRows, usageDetailLines, usagePanelPrompt } from "../src/app/views/usage-panel.js";
import { welcomeLines } from "../src/app/views/welcome.js";
import { LANGS, NOW, overflowing, plain, provider, renderPrompt, usageRows, viewContext, WIDTHS } from "./app-views-fixtures.js";

/** The other views of the §13 S14 row: tool cards, pickers and panels, in es and en at every width. */

const done = (summary: { en: string; es: string }, extra: Partial<ToolResult> = {}): ToolResult => ({ content: "", ok: true, summary, ...extra });

describe("panels and cards", () => {
  const lang = getLang();
  afterAll(() => setLang(lang));

  it("the advisor is «Asesor» in Spanish on every screen: tool card, role titles and labels, stats", () => {
    const ctx = viewContext(80, "es");
    const ask: ToolCard = { call: { id: "1", name: "ask_advisor", args: "{}" }, state: { kind: "awaiting" } };
    expect(plain(toolCardLines(ask, ctx))[0]).toMatch(/^● Asesor\b/u);
    expect(plain([roleTitle("advisor"), roleLabel("advisor"), usageRoleLabel("advisor")])).toEqual(["Asesor", "asesor", "Asesor"]);
    expect(plain((["architect", "coder", "worker", "reviewer"] as const).map(roleTitle))).toEqual(["Arquitecto", "Programador", "Subtareas", "Revisor"]);
    setLang("en");
    expect(plain([roleTitle("advisor"), roleTitle("worker")])).toEqual(["Advisor", "Worker"]);
    setLang("es");
  });

  it("tool card: Claude Code head «● Verbo(target)», result under ⎿, glyph by state", () => {
    const ctx = viewContext(80, "es");
    const read: ToolCard = { call: { id: "1", name: "read_file", args: JSON.stringify({ path: "slugify.js" }) }, state: { kind: "finished", result: done({ en: "18 lines", es: "18 líneas" }), declined: false } };
    expect(plain(toolCardLines(read, ctx))).toEqual(["● Leer(slugify.js)", "  ⎿  18 líneas"]);
    const declined: ToolCard = { ...read, state: { kind: "finished", result: done({ en: "x", es: "x" }), declined: true } };
    expect(plain(toolCardLines(declined, ctx))).toEqual(["! Leer(slugify.js)", "  ⎿  rechazado"]);
    const failed: ToolCard = { ...read, state: { kind: "finished", result: { content: "no such file", ok: false, summary: { en: "failed", es: "falló" } }, declined: false } };
    expect(plain(toolCardLines(failed, ctx))[0]).toBe("✗ Leer(slugify.js)");
    const awaiting: ToolCard = { call: { id: "2", name: "run_command", args: JSON.stringify({ command: "npm test" }) }, state: { kind: "awaiting" } };
    expect(plain(toolCardLines(awaiting, ctx))).toEqual(["● Ejecutar(npm test)", "  ⎿  esperando tu permiso"]);
    const running: ToolCard = { ...awaiting, state: { kind: "running" } };
    const [head] = plain(toolCardLines(running, ctx));
    expect(ctx.theme.spinner.map((frame) => `${frame} Ejecutar(npm test)`)).toContain(head);
  });

  it("tool card: diff counts appear once, under ⎿, never in the head", () => {
    const ctx = viewContext(120, "en");
    const diff = buildFileDiff("src/math.js", "a\nb\n", "a\nb\nc\nd\ne\nf\n");
    const card: ToolCard = { call: { id: "1", name: "edit_file", args: JSON.stringify({ path: "src/math.js" }) }, state: { kind: "finished", result: done({ en: "+4 −0", es: "+4 −0" }, { diff }), declined: false } };
    const lines = plain(toolCardLines(card, ctx));
    expect(lines[0]).toBe("● Edit(src/math.js)");
    expect(lines[1]).toBe("  ⎿  +4 −0");
    expect(lines.join("\n").match(/\+4 −0/gu)).toHaveLength(1);
    expect(lines.slice(2).some((row) => /^ {5}\s*3 \+ c\s*$/u.test(row))).toBe(true);
  });

  it("tool card: diff rows have faint numbers, a coloured sign, default-colour text and the add/remove background to the width", () => {
    const ctx = viewContext(80, "en");
    const diff = buildFileDiff("x.js", "keep\nold\n", "keep\nnew\n");
    const card: ToolCard = { call: { id: "1", name: "edit_file", args: JSON.stringify({ path: "x.js" }) }, state: { kind: "finished", result: done({ en: "ok", es: "ok" }, { diff }), declined: false } };
    const lines = toolCardLines(card, ctx);
    const added = lines.find((row) => stripSgr(row).includes("+ new"));
    const removed = lines.find((row) => stripSgr(row).includes("− old"));
    expect(added).toBeDefined();
    expect(removed).toBeDefined();
    expect(textWidth(added ?? EMPTY_SAFE)).toBe(ctx.width);
    expect(added).toContain(`\u001b[${PALETTE.diffAddBg}m`);
    expect(removed).toContain(`\u001b[${PALETTE.diffDelBg}m`);
    expect(added).toContain(`\u001b[${PALETTE.success}m+`);
    expect(removed).toContain(`\u001b[${PALETTE.danger}m−`);
    expect(added).toContain(`\u001b[${PALETTE.textFaint}m`);
    // The changed text itself keeps the terminal's own colour.
    expect(added).toMatch(/ new {2,}/u);
    expect(added).not.toContain(`\u001b[${PALETTE.success}m+ new`);
    expect(overflowing(lines, ctx.width)).toEqual([]);
    const mono = toolCardLines(card, viewContext(80, "en", false));
    expect(plain(mono).every((row) => row === row.trimEnd())).toBe(true);
  });

  it("tool card: an edit shows at most 20 diff rows, then «… N más (/diff)»", () => {
    const ctx = viewContext(80, "es");
    const before = Array.from({ length: 80 }, (_, i) => `a${i}`).join("\n");
    const after = Array.from({ length: 80 }, (_, i) => `b${i}`).join("\n");
    const card: ToolCard = { call: { id: "1", name: "edit_file", args: JSON.stringify({ path: "x.txt" }) }, state: { kind: "finished", result: done({ en: "ok", es: "ok" }, { diff: buildFileDiff("x.txt", before, after) }), declined: false } };
    const lines = plain(toolCardLines(card, ctx));
    expect(lines[1]).toBe("  ⎿  +80 −80");
    expect(lines).toHaveLength(2 + MAX_CARD_DIFF_ROWS + 1);
    expect(lines.at(-1)?.trim()).toBe("… 140 más (/diff)");
  });

  it("tool card: an approved change whose diff is already in the scrollback collapses to «⎿ +4 −0 · aprobado»", () => {
    const ctx = viewContext(80, "es");
    const diff = buildFileDiff("src/math.js", "a\n", "a\nb\nc\nd\ne\n");
    const call = { id: "1", name: "edit_file", args: JSON.stringify({ path: "src/math.js" }) };
    const result = done({ en: "ok", es: "ok" }, { diff });
    const shown: ToolCard = { call, state: { kind: "finished", result, declined: false, approved: true, diffShown: true } };
    expect(plain(toolCardLines(shown, ctx))).toEqual(["● Editar(src/math.js)", "  ⎿  +4 −0 · aprobado"]);
    // The prompt fitted and left the screen: the card keeps the only on-screen record of the change.
    const vanished: ToolCard = { call, state: { kind: "finished", result, declined: false, approved: true, diffShown: false } };
    const kept = plain(toolCardLines(vanished, ctx));
    expect(kept[1]).toBe("  ⎿  +4 −0 · aprobado");
    expect(kept.length).toBeGreaterThan(2);
    // No prompt at all (auto-edit): counts and rows, no "aprobado".
    const auto: ToolCard = { call, state: { kind: "finished", result, declined: false } };
    const autoLines = plain(toolCardLines(auto, ctx));
    expect(autoLines[1]).toBe("  ⎿  +4 −0");
    expect(autoLines.length).toBe(kept.length);
  });

  it("tool card: a running command shows its last 5 output lines, muted and stripped, under ⎿", () => {
    const ctx = viewContext(80, "es");
    const output = Array.from({ length: 12 }, (_, i) => `line ${i}\u001b[31m`);
    const card: ToolCard = { call: { id: "1", name: "run_command", args: JSON.stringify({ command: "npm test" }) }, state: { kind: "running" }, output };
    const lines = plain(toolCardLines(card, ctx));
    expect(MAX_OUTPUT_TAIL).toBe(5);
    expect(lines).toHaveLength(1 + MAX_OUTPUT_TAIL);
    expect(lines[1]).toBe("  ⎿  line 7");
    expect(lines.at(-1)).toBe("     line 11");
    expect(lines.join("")).not.toContain("\u001b");
  });

  it("tool card: a finished command collapses to its summary, line count and /salida", () => {
    const ctx = viewContext(80, "es");
    const fullOutput = Array.from({ length: 12 }, (_, i) => `out ${i}`).join("\n");
    const call = { id: "1", name: "run_command", args: JSON.stringify({ command: "npm test" }) };
    const ok: ToolCard = { call, state: { kind: "finished", result: done({ en: "exit 0 · 1.2 s", es: "salida 0 · 1,2 s" }, { fullOutput }), declined: false } };
    expect(plain(toolCardLines(ok, ctx))).toEqual(["● Ejecutar(npm test)", "  ⎿  salida 0 · 1,2 s · 12 líneas (/salida)"]);
    const failed: ToolCard = { call, state: { kind: "finished", result: { content: "exit 1", ok: false, summary: { en: "exit 1 · 0.4 s", es: "salida 1 · 0,4 s" }, fullOutput: `${fullOutput}\nError: boom` }, declined: false } };
    const lines = plain(toolCardLines(failed, ctx));
    expect(lines[0]).toBe("✗ Ejecutar(npm test)");
    expect(lines[1]).toBe("  ⎿  salida 1 · 0,4 s · 13 líneas (/salida)");
    expect(lines.slice(2)).toHaveLength(MAX_OUTPUT_TAIL);
    expect(lines.at(-1)).toBe("     Error: boom");
  });

  it("tool card: no row overflows at any width, long targets wrap under the verb", () => {
    for (const language of LANGS) {
      for (const columns of WIDTHS) {
        const ctx = viewContext(columns, language);
        const long: ToolCard = { call: { id: "1", name: "run_command", args: JSON.stringify({ command: `npm run build -- ${"--flag ".repeat(20)}` }) }, state: { kind: "running" }, output: ["x".repeat(300)] };
        const diff = buildFileDiff("a.js", "x\n", `x\n${"y".repeat(400)}\n`);
        const edit: ToolCard = { call: { id: "2", name: "edit_file", args: JSON.stringify({ path: "a.js" }) }, state: { kind: "finished", result: done({ en: "ok", es: "ok" }, { diff }), declined: false } };
        expect(overflowing([...toolCardLines(long, ctx), ...toolCardLines(edit, ctx)], ctx.width)).toEqual([]);
      }
    }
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

  it("help (all): grouped commands, keys, modes; /ayuda <cmd> by any alias; unknown commands are named", () => {
    const ctx = viewContext(80, "es");
    const help = plain(helpLines(ctx, "all")).join("\n");
    for (const group of ["Trabajo y Sandbox", "Modelos, Roles y APIs", "Uso y Cuotas", "Sesión", "App y Sistema", "Atajos"]) expect(help).toContain(group);
    for (const entry of HELP_COMMANDS) expect(help).toContain(entry.names.es[0]);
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
    expect(text).toContain("freevibe 0.1.0");
    expect(text).toContain("no AI service (/connect)");
    expect(text).toContain("Working only inside this subfolder.");
    expect(text).toContain("GPT-OSS 120B");
  });

  it("welcome: compact card ≤ 76 wide; one warning when paid models run without /maxcost", () => {
    const base = { version: "0.1.0", folder: "~/p", git: true, branch: "main", mode: "ask" as const, model: "openrouter/a/b", ready: [{ name: "OpenRouter", keyless: false }], instructions: [] };
    const paid = { name: "Org: Paid Model", isFree: false, inputPer1M: 1, outputPer1M: 4 };
    const ctx = viewContext(120, "es");
    const lines = welcomeLines({ ...base, facts: paid }, ctx);
    for (const row of lines.slice(0, 4)) expect(textWidth(row)).toBeLessThanOrEqual(76);
    const text = plain(lines).join("\n");
    expect(text).toContain("git main");
    expect(text).toContain("Paid Model $1/$4");
    expect(text).toContain("Usas modelos de pago sin tope: /presupuesto 20");
    expect(text).toContain("Escribe lo que quieres, por ejemplo: haz una página con una lista de tareas");
    expect(plain(welcomeLines({ ...base, facts: paid, budgetUsd: 20 }, ctx)).join("\n")).not.toContain("sin tope");
    expect(plain(welcomeLines({ ...base, facts: { ...paid, isFree: true, inputPer1M: 0, outputPer1M: 0 } }, ctx)).join("\n")).not.toContain("sin tope");
  });

  it("/uso as a choice and its detail view", () => {
    for (const language of LANGS) {
      for (const columns of WIDTHS) {
        const ctx = viewContext(columns, language);
        const rows = usageRows();
        const prompt = usagePanelPrompt(rows);
        expect(prompt.body).toEqual([]);
        // Only the providers that are set up (readyUsageRows): no «sin clave» rows (Task 9).
        expect(prompt.options).toHaveLength(readyUsageRows(rows).length);
        expect(prompt.options.map((option) => option.value)).not.toContainEqual({ kind: "detail", provider: "openrouter" });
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

describe("failed tool cards", () => {
  it("shows the refusal reason instead of hiding it", () => {
    const ctx = viewContext(80, "es");
    const card: ToolCard = {
      call: { id: "1", name: "edit_file", args: JSON.stringify({ path: "src/index.ts" }) },
      state: { kind: "finished", declined: false, result: { content: "Read the file first (read_file), then change it.", ok: false, summary: { en: "not run", es: "no se ejecutó" } } },
    };
    const lines = plain(toolCardLines(card, ctx));
    expect(lines.join("\n")).toContain("Read the file first");
  });
});
