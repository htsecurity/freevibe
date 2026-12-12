/**
 * Web spec §11 S2, D7: the TUI's prompts and the shared CardSpec builders (src/agent/service/cards.ts)
 * agree on the option values, their order, the default, the cancel value, the tone, the key guard and
 * the words, in es and en, for the 14 fixtures of §11 (command red, amber, other, invisible,
 * after-changes; file new, change, invisible; repeating; markup-leak; quota ×3; full-mode).
 */
import { APPLIED } from "../src/agent/service/action-result.js";
import { afterAll, describe, expect, it } from "vitest";
import type { CommandClassification, PermissionRequest } from "../src/agent/types.js";
import type { CardSpec } from "../src/agent/service/card-spec.js";
import { fullModeCard, permissionCard, questionCard, quotaCard, type QuotaCardFacts } from "../src/agent/service/cards.js";
import { sessionModeCommand, type ModeApp } from "../src/app/commands/mode.js";
import { permissionPrompt } from "../src/app/views/permission-prompt.js";
import { quotaCardPrompt } from "../src/app/views/quota-card.js";
import { questionPrompt } from "../src/app/views/turn.js";
import type { ViewContext } from "../src/app/views/format.js";
import { getLang, setLang, type Lang } from "../src/lib/lang.js";
import type { SafeText } from "../src/lib/safe-text.js";
import type { ChoicePrompt } from "../src/tui/screen.js";
import { createTheme } from "../src/tui/theme.js";
import { commandRequest, fileRequest, LANGS, NOW, ORIGIN, plain, RED_REQUEST, ZONE } from "./app-views-fixtures.js";

const initialLang = getLang();
afterAll(() => setLang(initialLang));

/** A wide terminal and no colour, so labels do not wrap and plain text compares directly. */
function wideContext(lang: Lang): ViewContext {
  setLang(lang);
  return { theme: createTheme({ color: false, ascii: false }), width: 400, now: NOW, timeZone: ZONE };
}

const text = (line: SafeText, ctx: ViewContext): string =>
  plain([line])[0]?.replaceAll(`${ctx.theme.glyph.fail} `, "").replaceAll(`${ctx.theme.glyph.warn} `, "").replace(/\s+/gu, " ").trim() ?? "";

interface Shape {
  readonly title: string;
  readonly body: string;
  readonly labels: readonly string[];
  readonly values: readonly string[];
  readonly defaultIndex: number;
  readonly cancelIndex: number;
  readonly danger: boolean;
  readonly keyGuardMs: number | undefined;
}

function tuiShape<T>(prompt: ChoicePrompt<T>, ctx: ViewContext, valueOf: (value: T) => string): Shape {
  const values = prompt.options.map((option) => valueOf(option.value));
  return {
    title: text(prompt.title, ctx),
    body: prompt.body.map((line) => text(line, ctx)).join(" "),
    labels: prompt.options.map((option) => text(option.label, ctx)),
    values,
    defaultIndex: prompt.initialIndex,
    cancelIndex: values.indexOf(valueOf(prompt.cancelValue)),
    danger: prompt.tone === "danger",
    keyGuardMs: prompt.keyGuardMs,
  };
}

function expectSame(card: CardSpec, tui: Shape, lang: Lang, values: (cardValue: string) => string = (value) => value): void {
  const values_ = card.options.map((option) => values(option.value));
  expect(values_).toEqual(tui.values);
  expect(card.options.map((option) => option.label[lang])).toEqual(tui.labels);
  expect(card.options.findIndex((option) => option.value === card.defaultValue)).toBe(tui.defaultIndex);
  expect(card.options.findIndex((option) => option.value === card.cancelValue)).toBe(tui.cancelIndex);
  expect(card.title[lang]).toBe(tui.title);
  expect(card.tone === "danger").toBe(tui.danger);
  if (tui.keyGuardMs !== undefined) expect(card.keyGuardMs).toBe(tui.keyGuardMs);
  for (const line of card.body) expect(tui.body, line[lang]).toContain(line[lang]);
}

const amber = commandRequest("curl -s https://example.com/install.txt", {
  level: "amber",
  grantable: false,
  network: true,
  reasons: [{ en: "uses the network", es: "usa la red" }],
});
const other = commandRequest("npm run build", { runsProjectCode: true });
const invisible = commandRequest("ls​ -la");
const afterChanges = { ...commandRequest("npm test", { projectTask: true, runsProjectCode: true }), afterChanges: true } as PermissionRequest;
const fileNew = fileRequest(undefined, "export const x = 1;\n", "src/x.ts");
const fileChange = fileRequest();
const fileInvisible = fileRequest("a\n", "a‮b\n", "notes.txt");

const PERMISSION_FIXTURES: Readonly<Record<string, PermissionRequest>> = {
  "command red": RED_REQUEST,
  "command amber": amber,
  "command other": other,
  "command invisible": invisible,
  "command after-changes": afterChanges,
  "file new": fileNew,
  "file change": fileChange,
  "file invisible": fileInvisible,
};

const QUOTA_FIXTURES: Readonly<Record<string, QuotaCardFacts>> = {
  "quota with a local model and keys to add": { model: "kilo/kilo-auto/free", waitUntil: { at: NOW + 3_600_000, basis: "provider" }, localModel: "qwen3.5:latest", addKeySuggestions: ["Groq", "Gemini", "Mistral"] },
  "quota with nothing to add": { model: "groq/openai/gpt-oss-120b", waitUntil: { at: NOW + 600_000, basis: "freevibe" }, addKeySuggestions: [] },
  "quota with one key to add": { model: "gemini/gemini-3.8-flash", waitUntil: { at: NOW + 120_000, basis: "provider" }, addKeySuggestions: ["Groq"] },
};

const answerKind = (answer: { readonly kind: string }): string => answer.kind;

describe("CardSpec builders match today's TUI prompts (§11 S2, D7)", () => {
  for (const lang of LANGS) {
    for (const [name, request] of Object.entries(PERMISSION_FIXTURES)) {
      it(`${name} · ${lang}`, () => {
        const ctx = wideContext(lang);
        const card = permissionCard(request, { firstCommand: true });
        // The compact layout names the command in words (the web shows the command above the options).
        expectSame(card, tuiShape(permissionPrompt(request, ctx, { layout: "compact", firstCommand: true }), ctx, String), lang);
        const full = tuiShape(permissionPrompt(request, ctx, { layout: "full", firstCommand: true }), ctx, String);
        expect(card.options.map((option) => option.value)).toEqual(full.values);
      });
    }

    it(`repeating · ${lang}`, () => {
      const ctx = wideContext(lang);
      const question = { kind: "repeating", tool: "read_file", times: 3 } as const;
      expectSame(questionCard(question), tuiShape(questionPrompt(question, ctx), ctx, String), lang);
    });

    it(`markup-leak · ${lang}`, () => {
      const ctx = wideContext(lang);
      const question = { kind: "markup-leak", origin: ORIGIN } as const;
      const card = questionCard(question);
      const tui = tuiShape(questionPrompt(question, ctx), ctx, String);
      expectSame(card, { ...tui, body: tui.body }, lang);
    });

    for (const [name, facts] of Object.entries(QUOTA_FIXTURES)) {
      it(`${name} · ${lang}`, () => {
        const ctx = wideContext(lang);
        expectSame(quotaCard(facts, ZONE), tuiShape(quotaCardPrompt({ ...facts, rows: [] }, ctx), ctx, answerKind), lang);
      });
    }

    it(`full-mode · ${lang}`, async () => {
      const ctx = wideContext(lang);
      const prompts: ChoicePrompt<unknown>[] = [];
      const app: ModeApp = {
        chatOnly: false,
        sandboxSession: undefined,
        view: () => ctx,
        commit: () => undefined,
        setSessionMode: () => Promise.resolve(APPLIED),
        screen: {
          choose: async <T,>(prompt: ChoicePrompt<T>): Promise<T> => {
            prompts.push(prompt as ChoicePrompt<unknown>);
            return prompt.cancelValue;
          },
        },
      };
      await sessionModeCommand(app, "completo");
      const [prompt] = prompts;
      expect(prompt).toBeDefined();
      if (!prompt) return;
      const card = fullModeCard();
      expectSame(card, tuiShape(prompt, ctx, (value) => (value === true ? "yes" : "cancel")), lang);
    });
  }
});

describe("after-changes card with another agent (F4)", () => {
  it("adds the other-agent line and offers no option 3", () => {
    const card = permissionCard({ ...afterChanges, otherAgent: true } as PermissionRequest);
    expect(card.options.map((option) => option.value)).toEqual(["deny", "allow"]);
    expect(card.defaultValue).toBe("deny");
    expect(card.cancelValue).toBe("deny");
    expect(card.body.map((line) => line.es).join(" ")).toContain("Otro agente de freevibe");
    expect(card.body.map((line) => line.en).join(" ")).toContain("Another freevibe agent");
    expect(card.title.es).toBe("¿Ejecutar el código que acaba de escribir la IA?");
  });

  it("without another agent offers option 3 and no other-agent line", () => {
    const card = permissionCard(afterChanges);
    expect(card.options.map((option) => option.value)).toEqual(["deny", "allow", "allow-session"]);
    expect(card.body.map((line) => line.es).join(" ")).not.toContain("Otro agente");
  });
});

describe("a dangerous request never gets a session option from any builder", () => {
  const red = (overrides: Partial<CommandClassification>, extra: Partial<PermissionRequest> = {}): PermissionRequest =>
    ({ ...commandRequest("npm test", { projectTask: true, ...overrides }), ...extra }) as PermissionRequest;
  const dangerous: readonly PermissionRequest[] = [
    RED_REQUEST,
    invisible,
    fileInvisible,
    red({ level: "red" }, { afterChanges: true }),
    red({ invisible: true }, { afterChanges: true }),
    red({ level: "red" }, { afterChanges: true, otherAgent: true }),
    { ...commandRequest("npm test", { projectTask: true }), afterChanges: true, why: "run it" } as PermissionRequest,
    { ...commandRequest("npm test"), cwd: "~/a​b" } as PermissionRequest,
  ];
  for (const [index, request] of dangerous.entries()) {
    it(`dangerous fixture ${index}`, () => {
      for (const firstCommand of [false, true]) {
        const card = permissionCard(request, { firstCommand });
        expect(card.tone).toBe("danger");
        expect(card.options.map((option) => option.value)).not.toContain("allow-session");
      }
    });
  }
});
