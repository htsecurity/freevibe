/**
 * Uso y cuotas words (S8-R2-01, P76): the page's formatter says what the TUI's `/uso` says, in both
 * languages. Each case runs the web function and the TUI's own (format.ts, plain theme) on the same facts
 * and compares the text, so the two cannot drift; the rest pins the row, detail and footnote rules.
 */
import { afterEach, describe, expect, it } from "vitest";
import type { Quota } from "../src/catalog/schema.js";
import { meterText as tuiMeter, resetText as tuiReset, stateText as tuiState, tokensText as tuiTokens, type ViewContext } from "../src/app/views/format.js";
import { getLang, setLang } from "../src/lib/lang.js";
import { createTheme } from "../src/tui/theme.js";
import type { Meter, ProviderState } from "../src/usage/types.js";
import { footerLines } from "../src/app/views/footer.js";
import type { StatusMeter } from "../src/agent/service/status.js";
import { meterWire, usageRowWire } from "../src/web/ops/usage.js";
import type { UsageMeterWire, UsageRowWire } from "../src/web/protocol-admin.js";
import { translate, type Lang, type MessageKey } from "../web/i18n-strings.js";
import { detailOf, extraLines, headerText, meterText, resetColumnText, resetText, stateText, statusMeterTexts, todayText, tokensText, trainersText, usageCellText, usageLineText, type UsageContext } from "../web/usage-format.js";

const ZONE = "Europe/Madrid";
const NOW = Date.UTC(2026, 11, 8, 13, 30, 0);
const LANGS: readonly Lang[] = ["es", "en"];
const saved = getLang();
afterEach(() => setLang(saved));

const web = (lang: Lang): UsageContext => ({ t: (key: MessageKey, vars) => translate(lang, key, vars), locale: lang === "es" ? "es-ES" : "en-GB", timeZone: ZONE });
const tui = (lang: Lang): ViewContext => {
  setLang(lang);
  return { theme: createTheme({ color: false, ascii: false }), width: 120, now: NOW, timeZone: ZONE };
};

const QUOTA = {
  id: "q", unit: "requests", limit: 1000, window: "day", reset: { kind: "calendar", timeZone: "UTC" }, scope: "ip", counter: "shared", keyState: "any",
  basis: "official-docs", sources: ["https://example.com/q"], verifiedAt: "2026-12-04", confidence: "high",
} as const satisfies Quota;

const METERS: readonly Meter[] = [
  { quotaId: "q", unit: "requests", window: "day", used: 1353, usedBasis: "freevibe-only", limit: 1000, limitBasis: "catalog", resetsAt: NOW + 3_600_000, resetBasis: "catalog-calendar", sharedScope: true, counted: { from: NOW, to: NOW, kind: "calendar" } },
  { quotaId: "q", unit: "requests", window: "day", used: 412, usedBasis: "live", limit: 1000, limitBasis: "live", remaining: 588, observedAt: NOW, resetsAt: NOW + 60_000, resetBasis: "header", sharedScope: false, counted: { from: NOW, to: NOW, kind: "calendar" } },
  { quotaId: "q", unit: "output-tokens", window: "minute", used: 31_400, usedBasis: "estimate", sharedScope: true, resetsAt: NOW, resetBasis: "body", counted: { from: NOW, to: NOW, kind: "rolling" } },
  { quotaId: "q", unit: "neurons", window: "month", used: 7, usedBasis: "freevibe-only", sharedScope: false, counted: { from: NOW, to: NOW, kind: "rolling" } },
];

const STATES: readonly ProviderState[] = [
  { kind: "ready" }, { kind: "no-key" }, { kind: "not-running" }, { kind: "disabled" }, { kind: "no-local-model" },
  { kind: "attention", reason: "balance" }, { kind: "attention", reason: "verification" }, { kind: "attention", reason: "paid-only" },
  { kind: "resting", until: NOW + 120_000, reason: "rate_limited", scope: "provider" }, { kind: "resting", until: NOW + 60_000, reason: "timeout", scope: "provider" },
  { kind: "exhausted", resetsAt: NOW + 7_200_000 }, { kind: "exhausted" },
];

const wireOf = (meter: Meter): UsageMeterWire => usageRowWire({ provider: "p", name: "P", state: { kind: "ready" }, models: [], meters: [meter], today: { requests: 0, ok: 0, rateLimited: 0, failed: 0, tokensUnknown: 0 }, privacy: "no" }, { quotas: [QUOTA] } as never).meters[0] as UsageMeterWire;

describe("the page says what the TUI's /uso says", () => {
  for (const lang of LANGS) {
    it(`meters and resets (${lang})`, () => {
      for (const meter of METERS) {
        const expected = { meter: String(tuiMeter(meter, tui(lang), QUOTA)), reset: String(tuiReset(meter, tui(lang), QUOTA)) };
        expect({ meter: meterText(wireOf(meter), web(lang)), reset: resetText(wireOf(meter), web(lang)) }).toEqual(expected);
      }
    });

    it(`states (${lang})`, () => {
      for (const state of STATES) {
        const row = usageRowWire({ provider: "p", name: "P", state, models: [], meters: [], today: { requests: 0, ok: 0, rateLimited: 0, failed: 0, tokensUnknown: 0 }, privacy: "no" });
        expect(stateText(row, web(lang))).toBe(String(tuiState(state, tui(lang))));
      }
    });

    it(`tokens (${lang})`, () => {
      tui(lang);
      for (const today of [{ requests: 2, ok: 2, rateLimited: 0, failed: 0, tokens: 3100, tokensUnknown: 0 }, { requests: 3, ok: 3, rateLimited: 0, failed: 0, tokens: 41_000, tokensUnknown: 1 }, { requests: 1, ok: 1, rateLimited: 0, failed: 0, tokensUnknown: 1 }, { requests: 0, ok: 0, rateLimited: 0, failed: 0, tokensUnknown: 0 }]) {
        expect(tokensText(today, web(lang))).toBe(String(tuiTokens(today)));
      }
    });
  }

  it("names the page's control where the terminal names a command", () => {
    expect(stateText({ state: "attention", reason: "auth" }, web("es"))).toBe("revisa la clave en Proveedores");
    expect(resetColumnText({ provider: "p", name: "P", state: "no-key", today: { requests: 0, ok: 0, rateLimited: 0, failed: 0 }, meters: [] }, web("en"))).toBe("connect it in Providers");
  });
});

const idleRow: UsageRowWire = { provider: "groq", name: "Groq", state: "no-key", today: { requests: 0, ok: 0, rateLimited: 0, failed: 0 }, meters: [{ unit: "requests", window: "day", used: 0, limit: 1000, basis: "freevibe-only", shared: false }], published: true };

describe("rows, detail and footnote", () => {
  it("an idle provider is listed with a dash, its published limit and where to connect it", () => {
    expect(todayText(idleRow, web("es"))).toBe("—");
    expect(usageCellText(idleRow, web("es"))).toBe("1.000 peticiones/día");
    expect(resetColumnText(idleRow, web("es"))).toBe("conéctalo en Proveedores");
    expect(usageLineText(idleRow, web("es"))).toBe("1.000 peticiones/día · conéctalo en Proveedores");
    expect(usageLineText({ ...idleRow, meters: [] }, web("es"))).toBe("conéctalo en Proveedores");
    expect(extraLines(idleRow, web("es"))).toEqual([]);
  });

  it("a used row shows its own count with *, the headline meter, its reset and scope, and the served model", () => {
    const row: UsageRowWire = {
      provider: "kilo", name: "Kilo", state: "ready", today: { requests: 1, ok: 1, rateLimited: 0, failed: 0, tokensUnknown: 1 }, servedModel: "m-1",
      meters: [{ unit: "requests", window: "hour", used: 1, limit: 200, basis: "freevibe-only", shared: true, scope: "ip" }, { unit: "tokens", window: "day", used: 5, basis: "freevibe-only", shared: false }, { unit: "calls", window: "day", used: 0, basis: "freevibe-only", shared: false }],
    };
    expect(todayText(row, web("es"))).toBe("1 petición hoy*");
    expect(usageCellText(row, web("es"))).toBe("1*/200 peticiones/hora");
    expect(resetColumnText(row, web("es"))).toBe("no publicado · compartido con tu red");
    expect(extraLines(row, web("es"))).toEqual(["respondió: m-1", "5* de texto/día · no publicado", "1 límite más en el detalle"]);
  });

  it("a local row shows its tokens and whether it leaves the computer", () => {
    const row: UsageRowWire = { provider: "local", name: "Ollama", state: "ready", today: { requests: 2, ok: 2, rateLimited: 0, failed: 0, tokens: 3100, tokensUnknown: 0 }, meters: [], local: { staysLocal: true } };
    expect(usageCellText(row, web("es"))).toBe("3,1k* tokens");
    expect(resetColumnText(row, web("en"))).toBe("no limit · doesn't leave your computer");
    expect(resetColumnText({ ...row, local: { staysLocal: false } }, web("es"))).toBe("Ollama Cloud: sale de tu ordenador");
  });

  it("a provider with no meter says whether the catalog publishes one", () => {
    const row: UsageRowWire = { provider: "x", name: "X", state: "ready", today: { requests: 0, ok: 0, rateLimited: 0, failed: 0 }, meters: [] };
    expect(usageCellText(row, web("es"))).toBe("sin cifra publicada");
    expect(usageCellText({ ...row, published: true }, web("es"))).toBe("sin cifra que podamos mostrar");
  });

  it("the detail has today's outcomes, each model, every meter, the last live reading and the sources", () => {
    const row: UsageRowWire = {
      provider: "groq", name: "Groq", state: "ready", today: { requests: 3, ok: 2, rateLimited: 1, failed: 0, tokens: 900, tokensUnknown: 0 },
      models: [{ model: "llama", state: "resting", until: NOW + 60_000, reason: "rate_limited" }],
      meters: [{ unit: "requests", window: "day", used: 2, limit: 1000, basis: "live", shared: false, observedAt: NOW, limitBasis: "live" }],
      sources: [{ quota: "free-day", url: "https://example.com/limits" }],
    };
    const detail = detailOf(row, web("es"));
    expect(detail.lines).toEqual([
      "Hoy*: 2* bien · 1* con límite (429) · 0* fallidas · texto 900*",
      "llama · en pausa hasta 14:31 (límite, 429)",
      "2/1.000 peticiones/día (en vivo 14:30) · no publicado",
      "Última lectura en vivo: 14:30",
    ]);
    expect(detail.sources).toEqual([{ label: "free-day", url: "https://example.com/limits" }]);
  });

  it("the header names the local time and the footnote names who may train", () => {
    expect(headerText(NOW, web("es"))).toBe("Uso · martes, 8 dic · 14:30 (hora de tu ordenador)");
    expect(trainersText([{ ...idleRow, privacy: "yes" }, { ...idleRow, name: "B", privacy: "no" }], web("en"))).toBe("May train on what you send: Groq (per the catalog).");
    expect(trainersText([idleRow], web("en"))).toBeUndefined();
  });
});

describe("the status line's meters follow the TUI footer (P76)", () => {
  const near = (used: number, limit?: number): Meter => ({ quotaId: "q", unit: "requests", window: "day", used, usedBasis: "freevibe-only", ...(limit !== undefined ? { limit, limitBasis: "catalog" as const } : {}), sharedScope: true, counted: { from: NOW, to: NOW, kind: "calendar" } });
  const items: readonly StatusMeter[] = [
    { provider: "groq", meter: near(69, 100), quota: QUOTA },
    { provider: "cerebras", meter: near(70, 100), quota: QUOTA },
    { provider: "mistral", meter: near(5000) },
    { provider: "alpha", meter: near(2, 2), quota: QUOTA },
    { provider: "beta", meter: near(99, 100), quota: QUOTA },
  ];

  for (const lang of LANGS) {
    it(`shows the first two at 70 % or more, worded as /uso words a meter (${lang})`, () => {
      const ctx = { ...tui(lang), width: 400 };
      const shown = statusMeterTexts(items.map((item) => ({ provider: item.provider, meter: meterWire(item.meter, item.quota) })), web(lang));
      expect(shown).toHaveLength(2);
      expect(shown[0]).toMatch(/^cerebras 70\*\/100 /u);
      expect(shown[1]).toMatch(/^alpha 2\*\/2 /u);
      const words = (index: number): string => `${items[index]?.provider ?? ""} ${String(tuiMeter(items[index]?.meter as Meter, ctx, items[index]?.quota, false))}`;
      expect(shown).toEqual([words(1), words(3)]);
      // The terminal's footer no longer carries provider meters (Task 9): /uso has them.
      const footer = footerLines({ model: "alpha/alpha-coder", turnRequests: 0, meters: items, mode: "ask", chatOnly: false, running: false }, ctx).map(String).join("\n");
      expect(footer).not.toMatch(/cerebras|groq|beta 99/u);
    });
  }

  it("shows nothing without a meter near its limit", () => {
    expect(statusMeterTexts(undefined, web("es"))).toEqual([]);
    expect(statusMeterTexts([{ provider: "groq", meter: meterWire(near(1, 100), QUOTA) }], web("es"))).toEqual([]);
  });
});
