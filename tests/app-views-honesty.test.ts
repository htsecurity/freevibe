import { afterAll, describe, expect, it } from "vitest";
import { getLang, setLang } from "../src/lib/lang.js";
import { footerLines } from "../src/app/views/footer.js";
import { meterText, quotaOf, resetText, stateText, tokensText } from "../src/app/views/format.js";
import { helpDetailLines, helpLines } from "../src/app/views/help.js";
import { answerTag, noticeLines } from "../src/app/views/turn.js";
import { usageDetailLines, usagePanelLines } from "../src/app/views/usage-panel.js";
import type { Meter, ProviderUsage } from "../src/usage/types.js";
import { HOUR, LANGS, NOW, ORIGIN, plain, provider, usageRows, viewContext, WIDTHS } from "./app-views-fixtures.js";

/**
 * Spec §8.4 at render level, in es-ES and en (S6's tests/usage-view-honesty.test.ts holds the same
 * rules at data level): a usage number is shown only when S6 says it is known, estimates are
 * marked, unknown says unknown, own counts carry `*`, resets name their source.
 */

const base: Meter = {
  quotaId: "free-per-hour",
  unit: "requests",
  window: "hour",
  used: 41,
  usedBasis: "freevibe-only",
  counted: { from: NOW - HOUR, to: NOW, kind: "rolling" },
  sharedScope: false,
};

const text = (value: string): string => plain([value as never])[0] ?? "";

describe("usage honesty at render level", () => {
  const lang = getLang();
  afterAll(() => setLang(lang));

  for (const language of LANGS) {
    describe(language, () => {
      const ctx = (): ReturnType<typeof viewContext> => viewContext(120, language);

      it("rule 1: a fraction only when the meter has a limit", () => {
        const c = ctx();
        expect(text(meterText({ ...base, limit: 200, limitBasis: "catalog" }, c))).toMatch(/^41\*\/200 /u);
        const own = text(meterText(base, c));
        expect(own).toMatch(/^41\* /u);
        expect(own).not.toMatch(/\d\/\d/u);
      });

      it("rule 2: «quedan N» / «N left» only from a live remaining", () => {
        const c = ctx();
        const left = language === "es" ? "quedan" : "left";
        expect(text(meterText({ ...base, used: 412, usedBasis: "live", limit: 1000, limitBasis: "live", remaining: 588, observedAt: NOW - 120_000 }, c))).toContain(language === "es" ? "quedan 588" : "588 left");
        expect(text(meterText({ ...base, limit: 200, limitBasis: "catalog" }, c))).not.toContain(left);
      });

      it("rule 3: own counts carry `*`, live values carry their time and no `*`", () => {
        const c = ctx();
        expect(text(meterText(base, c))).toContain("41*");
        const live = text(meterText({ ...base, used: 412, usedBasis: "live", limit: 1000, limitBasis: "live", observedAt: NOW - 120_000 }, c));
        expect(live).toContain(language === "es" ? "(en vivo 10:40)" : "(live 10:40)");
        expect(live).not.toContain("*");
      });

      it("rule 3: the footnote is always in /uso, /ayuda and /ayuda uso", () => {
        const c = ctx();
        const footnote = language === "es" ? "* Solo cuenta lo que pasa por freevibe" : "* Counts only what goes through freevibe";
        expect(plain(usagePanelLines(usageRows(), c)).join("\n")).toContain(footnote);
        expect(plain(helpLines(c)).join("\n")).toContain(footnote);
        expect(plain(helpDetailLines(language === "es" ? "uso" : "usage", c)).join("\n")).toContain(footnote);
      });

      it("rule 3: a shared scope is named", () => {
        const c = ctx();
        const kilo = provider("kilo");
        const meter = { ...base, sharedScope: true };
        expect(text(meterText(meter, c, quotaOf(kilo, meter)))).toContain(language === "es" ? "compartido con tu red" : "shared with your network");
      });

      it("rule 4: estimates carry `~`; unknown is `?`, never 0", () => {
        const c = ctx();
        expect(text(meterText({ ...base, usedBasis: "estimate", unit: "neurons", window: "day" }, c))).toMatch(/^~41\*/u);
        const today: ProviderUsage["today"] = { requests: 3, ok: 3, rateLimited: 0, failed: 0, tokensUnknown: 3 };
        expect(text(tokensText(today))).toBe("?");
        expect(text(tokensText({ ...today, tokens: 900, tokensUnknown: 1 }))).toMatch(/^≥900\* \(1 /u);
        const footer = plain(footerLines({ model: "freevibe/agent", context: { estimate: 9_000 }, turnRequests: 0, meters: [], mode: "ask", chatOnly: false, running: false }, c)).join("\n");
        // An unknown context limit is left out (never 0); the estimate keeps its `~`.
        expect(footer).toContain(language === "es" ? "memoria ~9" : "memory ~9");
        expect(footer).not.toMatch(/(?:memoria|memory) 0/u);
      });

      it("rule 5: every reset names its source", () => {
        const c = ctx();
        const openrouter = provider("openrouter");
        const daily = { ...base, quotaId: "free-per-day", window: "day" as const };
        expect(text(resetText({ resetsAt: NOW + HOUR, resetBasis: "header" }, c))).toBe(language === "es" ? "11:42 (cabecera)" : "11:42 (header)");
        expect(text(resetText({ resetsAt: Date.UTC(2026, 11, 5), resetBasis: "catalog-calendar" }, c, quotaOf(openrouter, daily)))).toBe(language === "es" ? "01:00 (medianoche UTC, documentación)" : "01:00 (midnight UTC, docs)");
        expect(text(resetText({}, c))).toBe(language === "es" ? "no publicado" : "not published");
      });

      it("rule 6: our pause and the provider's reset never share wording", () => {
        const c = ctx();
        const resting = text(stateText({ kind: "resting", until: NOW + HOUR, reason: "rate_limited", scope: "provider" }, c));
        const exhausted = text(stateText({ kind: "exhausted", resetsAt: NOW + HOUR }, c));
        expect(resting).toContain(language === "es" ? "en pausa hasta" : "paused until");
        expect(exhausted).toContain(language === "es" ? "agotado, vuelve" : "used up, back");
        expect(text(stateText({ kind: "exhausted" }, c))).not.toMatch(/\d/u);
      });

      it("rule 7: failed and rate-limited attempts are in today's count", () => {
        const c = ctx();
        const kilo = usageRows()[0];
        expect(kilo?.usage.today.rateLimited).toBeGreaterThan(0);
        const detail = plain(kilo ? usageDetailLines(kilo, c) : []).join("\n");
        expect(detail).toContain(`${kilo?.usage.today.rateLimited}*`);
        expect(plain(usagePanelLines(usageRows(), c)).join("\n")).toContain(`${kilo?.usage.today.requests}*`);
      });

      it("rule 8: the served model is shown; an unknown served model is marked as only requested", () => {
        const c = ctx();
        // The served model's name (not the requested alias) is what the tag shows.
        expect(text(answerTag(ORIGIN, "yes", c)[0] ?? ("" as never))).toContain("Beam Contributor");
        expect(text(answerTag(ORIGIN, "yes", c, { name: "Beam: Contributor 2", isFree: true, inputPer1M: 0, outputPer1M: 0 })[0] ?? ("" as never))).toContain("Contributor 2");
        const requested = text(answerTag({ provider: "kilo", model: "kilo-auto/free" }, "yes", c)[0] ?? ("" as never));
        expect(requested).toContain(language === "es" ? "Kilo Auto (pedido)" : "Kilo Auto (requested)");
        const direct = text(answerTag({ provider: "openrouter", model: "nvidia/nemotron-3-ultra-550b-a55b:free" }, "yes", c)[0] ?? ("" as never));
        expect(direct).not.toMatch(/pedido|requested/u);
      });

      it("rule 9: a limit from an error body is «límite visto», never the Y of a fraction", () => {
        const c = ctx();
        const panel = plain(usagePanelLines(usageRows(), c)).join("\n");
        expect(panel).toContain(language === "es" ? "límite visto: 250" : "limit seen: 250");
        expect(panel).not.toMatch(/\/250\b/u);
      });

      it("the near-quota notice marks the own count", () => {
        const c = ctx();
        const line = plain(noticeLines({ kind: "near-quota", provider: "kilo", used: 160, limit: 200, window: "last hour", shared: true }, c)).join("");
        expect(line).toContain("160*/200");
      });
    });
  }

  it("at every width and language, every own count in the /uso panel keeps its `*` and no fraction lacks a limit", () => {
    for (const language of LANGS) {
      for (const columns of WIDTHS) {
        const c = viewContext(columns, language);
        // Rows of a narrow panel wrap, so read it as one text: a fraction whose X has no `*` must be a live value.
        const panel = plain(usagePanelLines(usageRows(), c)).map((row) => row.trim()).join(" ");
        const fractions = [...panel.matchAll(/(\d[\d.,]*)(\*?)\/(\d[\d.,]*)([^·]*)/gu)];
        expect(fractions.length).toBeGreaterThan(0);
        for (const [whole, , star, , rest] of fractions) {
          if (star === "*") continue;
          expect(rest, whole).toMatch(language === "es" ? /en vivo/u : /live/u);
        }
      }
    }
  });

  it("the footer keeps the privacy warning at 40 columns, and drops a meter whole, never cutting its mark", () => {
    for (const language of LANGS) {
      const c = viewContext(40, language);
      const kilo = usageRows()[0];
      const meter = kilo?.usage.meters[0];
      const footer = plain(
        footerLines(
          {
            last: { origin: { provider: "ollama", model: "qwen3.5:cloud", served: "qwen3.5:cloud" }, privacy: "leaves-machine" },
            model: "freevibe/agent",
            context: { estimate: 3_100, limit: 16_384 },
            turnRequests: 5,
            meters: meter ? [{ provider: "kilo", meter }, { provider: "groq", meter }, { provider: "gemini", meter }] : [],
            mode: "auto-edit",
            chatOnly: true,
            running: true,
          },
          c,
        ),
      );
      const all = footer.join("\n");
      // The provider is named by the answer tag and the one-time notice; the status line keeps the warning.
      expect(all).toContain(language === "es" ? "Ollama Cloud: sale de tu ordenador" : "Ollama Cloud: leaves your computer");
      for (const row of footer) expect(row.length).toBeLessThanOrEqual(39);
      // A meter is shown whole (with its `*`) or not at all.
      if (all.includes("41")) expect(all).toContain("41*/200");
    }
  });
});
