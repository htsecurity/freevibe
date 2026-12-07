/**
 * Shared data and rendering for the S14 view tests (tests/app-views-*.test.ts). Not a test file.
 * Deterministic: a fixed clock and zone, the bundled catalog, no real home path.
 */
import { bundledCatalogDir, loadCatalogFrom } from "../src/catalog/load.js";
import type { Provider } from "../src/catalog/schema.js";
import type { CommandClassification, PermissionRequest } from "../src/agent/types.js";
import { buildFileDiff } from "../src/agent/diff.js";
import { setLang, type Lang } from "../src/lib/lang.js";
import type { SafeText } from "../src/lib/safe-text.js";
import type { ChoicePrompt } from "../src/tui/screen.js";
import { openSelect, renderSelect } from "../src/tui/select-list.js";
import { createTheme } from "../src/tui/theme.js";
import { textWidth } from "../src/tui/width.js";
import type { UsageEvent } from "../src/usage/types.js";
import { buildProviderUsage, seenLimits, type ProviderUsageInput } from "../src/usage/view.js";
import type { ViewContext } from "../src/app/views/format.js";
import type { UsageRow } from "../src/app/views/usage-panel.js";
import { createHeadlessScreen, stripSgr } from "./helpers/fake-tty.js";

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
/** Thursday 4 December 2026, 10:42 in Madrid. */
export const NOW = Date.UTC(2026, 11, 4, 9, 42);
export const ZONE = "Europe/Madrid";
/** The three widths of §12.3 (terminal columns). */
export const WIDTHS = [40, 80, 120] as const;
export const LANGS: readonly Lang[] = ["es", "en"];

export const catalog = await loadCatalogFrom(bundledCatalogDir());

export function provider(id: string): Provider {
  const found = catalog.providers.find((item) => item.id === id);
  if (!found) throw new Error(`no provider ${id}`);
  return found;
}

/** A view context for a terminal of `columns` (views get `columns − 1`, as the live region wraps). */
export function viewContext(columns: number, lang: Lang, color = true): ViewContext {
  setLang(lang);
  return { theme: createTheme({ color, ascii: false }), width: columns - 1, now: NOW, timeZone: ZONE };
}

/** Plain text of styled lines (no SGR). */
export function plain(lines: readonly SafeText[]): string[] {
  return lines.map((line) => stripSgr(line));
}

/** Every row fits the width the view was given. Checked before the emulator, whose own wrapping would hide overflow. */
export function overflowing(lines: readonly SafeText[], width: number): string[] {
  return lines.filter((line) => textWidth(line) > width).map((line) => `${textWidth(line)}: ${stripSgr(line)}`);
}

/** The lines as a real terminal of `columns` shows them (@xterm/headless). */
export async function frame(lines: readonly SafeText[], columns: number): Promise<string[]> {
  const screen = createHeadlessScreen(columns, Math.max(10, lines.length + 2), 2_000);
  screen.write(lines.join("\r\n"));
  await screen.flush();
  const rows = screen.allLines();
  const last = rows.findLastIndex((row) => row !== "");
  screen.dispose();
  return rows.slice(0, last + 1);
}

export function renderPrompt<T>(prompt: ChoicePrompt<T>, ctx: ViewContext): SafeText[] {
  return renderSelect(prompt, openSelect(prompt, 0), { width: ctx.width, theme: ctx.theme });
}

export const ORIGIN = { provider: "kilo", model: "kilo-auto/free", served: "reflection/beam-contributor" } as const;

export function classification(overrides: Partial<CommandClassification> = {}): CommandClassification {
  return { level: "other", compound: false, reasons: [], runsProjectCode: false, invisible: false, grantable: true, network: false, runsHiddenCommand: false, projectTask: false, ...overrides };
}

export function commandRequest(command: string, overrides: Partial<CommandClassification> = {}, why?: string): PermissionRequest {
  return {
    kind: "command",
    command,
    cwd: "~/proyectos/panaderia",
    shell: "bash",
    timeoutSeconds: 120,
    ...(why !== undefined ? { why } : {}),
    classification: classification(overrides),
    requestedBy: ORIGIN,
  };
}

export const CSS_BEFORE = "body {\n  margin: 0;\n}\n\n.hero {\n  color: #333;\n}\n\nfooter {\n  color: gray;\n}\n";
export const CSS_AFTER = "body {\n  margin: 0;\n}\n\n.hero {\n  color: var(--texto);\n  padding: 2rem;\n  text-align: center;\n}\n\nfooter {\n  color: gray;\n}\n";

export function fileRequest(before: string | undefined = CSS_BEFORE, after: string = CSS_AFTER, path = "styles.css"): PermissionRequest {
  return { kind: "file", tool: before === undefined ? "write_file" : "edit_file", diff: buildFileDiff(path, before, after), requestedBy: ORIGIN };
}

export const RED_REQUEST = commandRequest("rm -rf dist && git reset --hard", {
  level: "red",
  grantable: false,
  reasons: [
    { en: "deletes files without a recycle bin", es: "borra archivos sin papelera" },
    { en: "discards or publishes your work", es: "descarta o publica tu trabajo" },
  ],
});

function req(p: string, m: string, t: number, o: "ok" | "rate_limited" | "failed" = "ok", tokens?: { pt: number; ct: number }): UsageEvent {
  return { v: 1, k: "req", t, src: "app", p, m, o, ...(tokens ?? {}) };
}

/** A morning of traffic: Kilo own counts, Groq with live headers, Gemini benched, Ollama tokens. */
export function usageEvents(): UsageEvent[] {
  const kilo = Array.from({ length: 41 }, (_, i) => req("kilo", "kilo-auto/free", NOW - (i + 1) * MINUTE, i % 10 === 0 ? "rate_limited" : "ok"));
  const kiloTap: UsageEvent = { v: 1, k: "tok", t: NOW - MINUTE, p: "kilo", m: "kilo-auto/free", served: "reflection/beam-contributor", pt: 3100, ct: 200 };
  const groq = Array.from({ length: 12 }, (_, i) => req("groq", "openai/gpt-oss-120b", NOW - (i + 3) * MINUTE, "ok", { pt: 1000, ct: 100 }));
  const groqLive: UsageEvent = { v: 1, k: "live", t: NOW - 2 * MINUTE, p: "groq", m: "openai/gpt-oss-120b", parser: "groq-ratelimit", unit: "requests", window: "day", limit: 1000, remaining: 588, resetsAt: NOW + 3 * HOUR };
  const gemini = Array.from({ length: 6 }, (_, i) => req("gemini", "gemini-3.8-flash", NOW - (i + 5) * MINUTE, i === 0 ? "rate_limited" : "ok"));
  const geminiSeen: UsageEvent = { v: 1, k: "live", t: NOW - 30 * MINUTE, p: "gemini", m: "gemini-3.8-flash", parser: "google-rpc", unit: "requests", window: "day", limit: 250 };
  const ollama = Array.from({ length: 3 }, (_, i) => req("ollama", "qwen3.5:latest", NOW - (i + 10) * MINUTE, "ok", { pt: 12_000, ct: 1_500 }));
  return [...kilo, kiloTap, ...groq, groqLive, ...gemini, geminiSeen, ...ollama];
}

function usageInput(id: string, overrides: Partial<ProviderUsageInput> = {}): ProviderUsageInput {
  return {
    provider: provider(id),
    availability: { available: true, baseUrl: "https://example.com", apiKey: undefined },
    hasKey: id !== "kilo",
    cooldowns: [],
    events: usageEvents(),
    daily: [],
    now: NOW,
    timeZone: ZONE,
    ...overrides,
  };
}

/** The /uso rows of §7.7, built by S6 from the events above. */
export function usageRows(): UsageRow[] {
  const events = usageEvents();
  const row = (id: string, overrides: Partial<ProviderUsageInput> = {}): UsageRow => ({
    usage: buildProviderUsage(usageInput(id, overrides)),
    provider: provider(id),
    seen: seenLimits(events, id, NOW),
  });
  return [
    row("kilo"),
    row("groq"),
    row("gemini", { cooldowns: [{ key: "p:gemini", until: NOW + 23 * MINUTE, reason: "rate_limited" }] }),
    row("openrouter", { availability: { available: false, reason: "missing_key", missing: "OPENROUTER_API_KEY" }, hasKey: false }),
    row("cloudflare", { availability: { available: false, reason: "missing_setting", missing: "CLOUDFLARE_ACCOUNT_ID" }, hasKey: false }),
    row("ollama", { local: { running: true, model: "qwen3.5:latest" } }),
  ];
}
