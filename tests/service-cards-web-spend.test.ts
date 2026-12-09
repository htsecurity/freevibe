/**
 * The two CardSpecs the integrate merge added (web S3 part 1): `permission/web` (web_fetch to a host
 * outside the docs list, slice D) and `question/spend-checkpoint` (premium cost, slice B). The TUI draws
 * both from the shared builder, so the option values, order, default, cancel, title and words agree in es
 * and en; a dangerous address never gets the session option, and a forged one only counts once.
 */
import { afterAll, describe, expect, it } from "vitest";
import { createChangeTracker } from "../src/agent/permissions/changes.js";
import { createGrantStore } from "../src/agent/permissions/grants.js";
import { applySessionAnswer } from "../src/agent/permissions/session-answer.js";
import { permissionCard, questionCard } from "../src/agent/service/cards.js";
import type { PermissionRequest } from "../src/agent/types.js";
import type { ViewContext } from "../src/app/views/format.js";
import { permissionPrompt } from "../src/app/views/permission-prompt.js";
import { questionPrompt } from "../src/app/views/turn.js";
import { getLang, setLang, type Lang } from "../src/lib/lang.js";
import type { SafeText } from "../src/lib/safe-text.js";
import { createTheme } from "../src/tui/theme.js";
import { LANGS, NOW, ORIGIN, plain, ZONE } from "./app-views-fixtures.js";

const initialLang = getLang();
afterAll(() => setLang(initialLang));

function wideContext(lang: Lang): ViewContext {
  setLang(lang);
  return { theme: createTheme({ color: false, ascii: false }), width: 400, now: NOW, timeZone: ZONE };
}

const text = (line: SafeText, ctx: ViewContext): string =>
  plain([line])[0]?.replaceAll(`${ctx.theme.glyph.fail} `, "").replaceAll(`${ctx.theme.glyph.warn} `, "").replace(/\s+/gu, " ").trim() ?? "";

const web = (url: string, host: string, redirectFrom?: string): PermissionRequest => ({
  kind: "web", tool: "web_fetch", url, host, requestedBy: ORIGIN, ...(redirectFrom !== undefined ? { redirectFrom } : {}),
});

const PLAIN = web("https://example.org/docs?q=1", "example.org");
const REDIRECTED = web("https://cdn.example.net/a", "cdn.example.net", "https://example.org/r");
const DANGEROUS: readonly PermissionRequest[] = [
  web("https://example.org/a​", "example.org"),
  web("https://example.org/a", "exa‮mple.org"),
  web("https://example.org/a", "example.org", "https://x.example/\u0007"),
];

describe("permission/web card matches the TUI prompt", () => {
  for (const lang of LANGS) {
    for (const [name, request] of [["plain", PLAIN], ["redirected", REDIRECTED], ["dangerous", DANGEROUS[0]]] as const) {
      it(`${name} · ${lang}`, () => {
        if (request === undefined) throw new Error("fixture");
        const ctx = wideContext(lang);
        const card = permissionCard(request);
        for (const layout of ["full", "compact"] as const) {
          const prompt = permissionPrompt(request, ctx, { layout });
          expect(card.options.map((option) => option.value)).toEqual(prompt.options.map((option) => option.value));
          expect(card.options.map((option) => option.label[lang])).toEqual(prompt.options.map((option) => text(option.label, ctx)));
          expect(card.options.findIndex((option) => option.value === card.defaultValue)).toBe(prompt.initialIndex);
          expect(card.cancelValue).toBe(prompt.cancelValue);
          expect(card.title[lang]).toBe(text(prompt.title, ctx));
          expect(card.tone === "danger").toBe(prompt.tone === "danger");
          expect(card.keyGuardMs).toBe(prompt.keyGuardMs);
        }
      });
    }
  }

  it("offers No first and on Esc, once, then the host for the session", () => {
    const card = permissionCard(PLAIN);
    expect(card.options.map((option) => option.value)).toEqual(["deny", "allow", "allow-session"]);
    expect(card.defaultValue).toBe("deny");
    expect(card.cancelValue).toBe("deny");
    expect(card.options[2]?.label.es).toBe("Sí para example.org durante esta sesión");
  });
});

describe("a dangerous web address never gets the session option", () => {
  for (const [index, request] of DANGEROUS.entries()) {
    it(`dangerous fixture ${index}`, () => {
      const card = permissionCard(request);
      expect(card.tone).toBe("danger");
      expect(card.options.map((option) => option.value)).toEqual(["deny", "allow"]);
    });
  }

  it("a forged allow-session on a dangerous address counts once; on a plain one it is left to the host grants", () => {
    const deps = { mode: () => "ask" as const, raiseToAutoEdit: () => undefined, changes: createChangeTracker(), grants: createGrantStore() };
    for (const request of DANGEROUS) expect(applySessionAnswer(request, deps)).toBe("once");
    expect(applySessionAnswer(PLAIN, deps)).toBe("web-host");
    expect(deps.grants.list()).toEqual([]);
  });
});

describe("question/spend-checkpoint card matches the TUI prompt", () => {
  const question = { kind: "spend-checkpoint", spentUsd: 5.02, everyUsd: 5 } as const;
  for (const lang of LANGS) {
    it(`spend-checkpoint · ${lang}`, () => {
      const ctx = wideContext(lang);
      const card = questionCard(question);
      const prompt = questionPrompt(question, ctx);
      expect(card.options.map((option) => option.value)).toEqual(prompt.options.map((option) => option.value));
      expect(card.options.map((option) => option.label[lang])).toEqual(prompt.options.map((option) => text(option.label, ctx)));
      expect(card.title[lang]).toBe(text(prompt.title, ctx));
      const body = prompt.body.map((line) => text(line, ctx)).join(" ");
      for (const line of card.body) expect(body).toContain(line[lang]);
      expect(card.options.findIndex((option) => option.value === card.defaultValue)).toBe(prompt.initialIndex);
      expect(card.cancelValue).toBe(prompt.cancelValue);
    });
  }

  it("Stop is first, the default and the cancel value", () => {
    const card = questionCard(question);
    expect(card.options.map((option) => option.value)).toEqual(["stop", "continue"]);
    expect(card.defaultValue).toBe("stop");
    expect(card.cancelValue).toBe("stop");
  });
});
