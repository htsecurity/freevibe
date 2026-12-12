/**
 * Task 9 (simple models UI): the steady footer `modo · modelo · /ayuda`, each warning once, the short
 * /conectar and /uso, and no jargon on the screens a new user meets (welcome, palette and /ayuda, /modelo,
 * /modo and /ajustes page 1, the footer, /conectar page 1, /uso, the trust card and the first turn).
 */
import { afterAll, describe, expect, it } from "vitest";
import { APPLIED } from "../src/agent/service/action-result.js";
import type { AppState } from "../src/app/app-state.js";
import { connectApi, type ConnectApp } from "../src/app/commands/connect.js";
import { sessionModeCommand, type ModeApp } from "../src/app/commands/mode.js";
import { modelDetail, settingsRows } from "../src/app/commands/settings-rows.js";
import { RECOMMENDED_CONNECT } from "../src/app/views/connect-picker.js";
import { firstRunPrompt } from "../src/app/views/first-run.js";
import { footerLines, LOW_MEMORY_PCT, modeLabel, type FooterModel } from "../src/app/views/footer.js";
import { helpFor } from "../src/app/views/help.js";
import { simplePagePrompt } from "../src/app/views/model-page.js";
import { answerTag, hostCommandsNoticeLines, privacyNoticeLines } from "../src/app/views/turn.js";
import { usagePanelLines, usagePanelPrompt } from "../src/app/views/usage-panel.js";
import { welcomeLines, type WelcomeModel } from "../src/app/views/welcome.js";
import { setLang, type Lang } from "../src/lib/lang.js";
import type { Runtime } from "../src/lib/runtime.js";
import type { SafeText } from "../src/lib/safe-text.js";
import type { LiveModelInfo } from "../src/providers/live-catalog.js";
import type { ChoicePrompt } from "../src/tui/screen.js";
import { catalog, NOW, plain, renderPrompt, usageRows, viewContext } from "./app-views-fixtures.js";
import { testConfig } from "./helpers/fixtures.js";

afterAll(() => setLang("en"));

const FAKE: FooterModel = {
  model: "alpha/fake-coder", facts: { name: "Fake Coder", isFree: true, inputPer1M: 0, outputPer1M: 0, contextLength: 100_000 },
  turnRequests: 0, mode: "ask", chatOnly: false, running: false, meters: [], effort: "medium",
};
const idle: FooterModel = { ...FAKE, context: { estimate: 6_000, limit: 200_000 } };
const running: FooterModel = { ...idle, running: true, turnRequests: 3 };

/** The status line as text, its padding and the mode marker (⏵) taken off. */
function footer(model: FooterModel, lang: Lang = "es", width = 120): string {
  const lines = plain(footerLines(model, viewContext(width, lang)));
  return lines.map((line) => line.trim().replace(/^⏵\s/u, "")).join(" | ");
}

function footerRaw(model: FooterModel, lang: Lang = "es"): string {
  return footerLines(model, viewContext(120, lang)).join("\n");
}

describe("the footer: modo · modelo · /ayuda", () => {
  it("the footer is mode · model · /ayuda, and names the chosen model, not the last provider", () => {
    expect(footer(idle)).toBe("Preguntar · Fake Coder · /ayuda");
    expect(footer(idle, "en")).toBe("Ask · Fake Coder · /help");
    expect(footer(idle)).not.toMatch(/kilo|esf\.|pet\.|200k/u);
    // The mode marker the recon counts the footer by stays at the start of the line.
    expect(plain(footerLines(idle, viewContext(120, "es")))[0]?.trimStart().startsWith("⏵ ")).toBe(true);
  });

  it("after an answer from another model (a fallback) the footer still names the chosen model", () => {
    const after: FooterModel = {
      ...idle,
      last: { origin: { provider: "kilo", model: "kilo-auto/free", served: "reflection/beam-contributor" }, privacy: "yes" },
      facts: { name: "Beam Contributor", isFree: true, inputPer1M: 0, outputPer1M: 0 },
    };
    expect(footer(after)).toBe("Preguntar · Fake Coder · /ayuda");
    expect(footer(after)).not.toMatch(/Beam|kilo|entrenar|pedido/u);
  });

  it("after an answer from the chosen model it keeps the model's display name", () => {
    const after: FooterModel = { ...idle, last: { origin: { provider: "alpha", model: "fake-coder" }, privacy: "yes" } };
    expect(footer(after)).toBe("Preguntar · Fake Coder · /ayuda");
  });

  it("a Privado session says Privado after an answer, never the model that answered (R15)", () => {
    const privado: FooterModel = {
      ...idle, model: "freevibe/agent-private",
      last: { origin: { provider: "ollama", model: "qwen3.5:latest" }, privacy: "local" },
      facts: { name: "Qwen 3.5", isFree: true, inputPer1M: 0, outputPer1M: 0 },
    };
    expect(footer(privado)).toBe("Preguntar · Privado · /ayuda");
    expect(footer(privado, "en")).toBe("Ask · Private · /help");
  });

  it("Esc parar shows only during a turn", () => {
    expect(footer(running)).toMatch(/Esc parar/u);
    expect(footer(running)).toBe("Preguntar · Fake Coder · /ayuda · Esc parar");
    expect(footer(running, "en")).toBe("Ask · Fake Coder · /help · Esc stop");
    expect(footer(idle)).not.toMatch(/Esc/u);
    // Narrow: Esc outlasts /ayuda while a turn runs.
    expect(footer(running, "es", 44)).toContain("Esc parar");
  });

  it("Accept all keeps its danger colour in the new footer", () => {
    const ctx = viewContext(120, "es");
    expect(footerRaw({ ...idle, mode: "accept-all" })).toContain(ctx.theme.style.danger(modeLabel("accept-all")));
  });

  it("memory shows only when it runs low", () => {
    expect(LOW_MEMORY_PCT).toBe(80);
    expect(footer({ ...idle, context: { estimate: 50_000, limit: 100_000 } })).not.toMatch(/memoria/u);
    expect(footer({ ...idle, context: { estimate: 79_000, limit: 100_000 } })).not.toMatch(/memoria/u);
    expect(footer({ ...idle, context: { estimate: 85_000, limit: 100_000 } })).toMatch(/memoria casi llena · \/compactar/u);
    expect(footer({ ...idle, context: { estimate: 85_000, limit: 100_000 } }, "en")).toMatch(/memory almost full · \/compact/u);
    // No known window: nothing to say.
    expect(footer({ ...idle, context: { estimate: 900_000 } })).not.toMatch(/memoria/u);
  });

  it("no effort, request count, privacy token, provider meter or shortcut list in the footer", () => {
    const busy: FooterModel = {
      ...running,
      last: { origin: { provider: "kilo", model: "fake-coder" }, privacy: "yes" },
      meters: [{ provider: "kilo", meter: { quotaId: "q", unit: "requests", window: "hour", used: 190, usedBasis: "freevibe-only", limit: 200, counted: { from: 0, to: 1, kind: "rolling" }, sharedScope: false } }],
    };
    for (const lang of ["es", "en"] as const) {
      const text = footer(busy, lang);
      expect(text).not.toMatch(/esf\.|effort|pet\.|req\.|entrenar|train|kilo|190|Ctrl\+C|Tab|cambiar modo|change mode/u);
    }
  });

  it("is the same shape on the line screen (plain mode): no mode-change hint there either", () => {
    const ctx = { ...viewContext(120, "es", false), theme: { ...viewContext(120, "es", false).theme, options: { ...viewContext(120, "es", false).theme.options, plain: true } } };
    const text = plain(footerLines(idle, ctx)).join(" ");
    expect(text).toContain("/ayuda");
    expect(text).not.toMatch(/cambiar modo|Tab/u);
  });
});

describe("/conectar page 1", () => {
  function connectFake(keys: Runtime["keys"] = {}): { app: ConnectApp; prompts: ChoicePrompt<unknown>[]; answers: unknown[] } {
    const prompts: ChoicePrompt<unknown>[] = [];
    const answers: unknown[] = [];
    const runtime: Runtime = { catalog, config: testConfig(), keys };
    const app: ConnectApp = {
      view: () => viewContext(100, "es"),
      commit: () => undefined,
      restartGateway: async () => undefined,
      roleAssignments: () => ({}), state: { modelTeam: false },
      gateway: { runtime: () => runtime },
      screen: {
        readLine: async () => undefined,
        choose: async <T>(prompt: ChoicePrompt<T>): Promise<T> => {
          prompts.push(prompt as ChoicePrompt<unknown>);
          const wanted = answers.shift();
          const option = prompt.options.find((item) => item.value === wanted);
          return option ? option.value : prompt.cancelValue;
        },
      },
    };
    return { app, prompts, answers };
  }

  it("/conectar page 1 shows 3 recommended free providers and Ver todos…", async () => {
    setLang("es");
    expect(RECOMMENDED_CONNECT).toEqual(["openrouter", "gemini", "groq"]);
    const fake = connectFake();
    await connectApi(fake.app, "");
    const values = fake.prompts[0]?.options.map((option) => option.value);
    expect(values).toEqual(["openrouter", "gemini", "groq", "__all__"]);
    const text = plain(renderPrompt(fake.prompts[0] as ChoicePrompt<unknown>, viewContext(100, "es"))).join("\n");
    expect(text).toContain("Ver todos…");
    expect(text).toMatch(/gratis/u);
  });

  it("a provider already connected leaves page 1; Ver todos… opens today's full list, Servidor local included", async () => {
    setLang("es");
    const groq = catalog.providers.find((item) => item.id === "groq");
    const fake = connectFake(groq?.keyEnv ? { [groq.keyEnv]: { value: "gsk_x", source: "file" } } : {});
    fake.answers.push("__all__");
    await connectApi(fake.app, "");
    expect(fake.prompts[0]?.options.map((option) => option.value)).toEqual(["openrouter", "gemini", "__all__"]);
    const all = fake.prompts[1]?.options.map((option) => option.value) ?? [];
    expect(all).toEqual(expect.arrayContaining(["openrouter", "gemini", "groq", "kilo", "ollama", "custom"]));
    expect(all.length).toBeGreaterThan(10);
  });

  it("a typed provider skips page 1 as before", async () => {
    setLang("es");
    const fake = connectFake();
    await connectApi(fake.app, "groq");
    expect(fake.prompts[0]?.options.map((option) => option.value)).not.toContain("__all__");
  });
});

describe("/uso", () => {
  it("/uso lists only providers that are ready", () => {
    for (const lang of ["es", "en"] as const) {
      const ctx = viewContext(100, lang);
      const plainUso = plain(usagePanelLines(usageRows(), ctx)).join("\n");
      expect(plainUso).not.toMatch(/sin clave|no key|\/claves|\/keys/u);
      expect(plainUso).toContain("Groq");
      const menu = usagePanelPrompt(usageRows()).options.map((option) => (option.value as { provider: string }).provider);
      expect(menu).not.toContain("openrouter");
      expect(menu).not.toContain("cloudflare");
      expect(menu).toEqual(expect.arrayContaining(["kilo", "groq", "gemini"]));
    }
  });

  it("does not repeat the data warning: that lives on the trust card, the first turn and /privacidad", () => {
    const plainUso = plain(usagePanelLines(usageRows(), viewContext(100, "es"))).join("\n");
    expect(plainUso).not.toMatch(/entrenar/u);
  });
});

const MUSE = "kilo/meta/muse-ember-1.1:free";
const newUser: WelcomeModel = {
  version: "0.6.0", folder: "~/proyectos/app", git: false, mode: "ask", model: MUSE,
  facts: { name: "Meta: Muse Ember 1.1 (free)", isFree: true, inputPer1M: 0, outputPer1M: 0 },
  ready: [{ name: "Kilo", keyless: true }], instructions: [], effort: "medium", isolated: false,
};

function live(id: string, over: Partial<LiveModelInfo> = {}): LiveModelInfo {
  return {
    ref: `kilo/${id}`, providerId: "kilo", providerName: "Kilo", modelId: id, displayName: id, inputPer1M: 0, outputPer1M: 0, isFree: true,
    contextLength: 128_000, supportsTools: true, isChinese: false, quality: 0.5, speed: 0.5, keyState: "keyless", vendor: "meta", createdMs: NOW,
    general: 40, coding: 40, confidence: 1, capabilitySource: "measured", isNew: false, expiresSoon: false, superseded: false, eligible: true, reasoning: false,
    ...over,
  };
}

const STATE: AppState = {
  trustedFolders: {}, privacyAck: true, projectModels: {}, mode: "ask", ui: "auto", thinking: false, tierPreference: "balanced",
  effort: "medium", autoAdvisor: false, autoSubtasks: false, modelTeam: false, sandboxNetwork: "online", spanishOffered: false, roleModels: {},
};

async function modePage(lang: Lang): Promise<string> {
  const prompts: ChoicePrompt<unknown>[] = [];
  const app: ModeApp = {
    chatOnly: false, sandboxSession: undefined, view: () => viewContext(100, lang), commit: () => undefined,
    setSessionMode: () => Promise.resolve(APPLIED),
    screen: { choose: async <T>(prompt: ChoicePrompt<T>): Promise<T> => { prompts.push(prompt as ChoicePrompt<unknown>); return prompt.cancelValue; } },
  };
  await sessionModeCommand(app, "");
  return plain(renderPrompt(prompts[0] as ChoicePrompt<unknown>, viewContext(100, lang))).join("\n");
}

async function connectPage(lang: Lang): Promise<string> {
  const prompts: ChoicePrompt<unknown>[] = [];
  const runtime: Runtime = { catalog, config: testConfig(), keys: {} };
  const app: ConnectApp = {
    view: () => viewContext(100, lang), commit: () => undefined, restartGateway: async () => undefined, roleAssignments: () => ({}),
    state: { modelTeam: false }, gateway: { runtime: () => runtime },
    screen: { readLine: async () => undefined, choose: async <T>(prompt: ChoicePrompt<T>): Promise<T> => { prompts.push(prompt as ChoicePrompt<unknown>); return prompt.cancelValue; } },
  };
  await connectApi(app, "");
  return plain(renderPrompt(prompts[0] as ChoicePrompt<unknown>, viewContext(100, lang))).join("\n");
}

/** Every screen a new user meets, as plain text, in one language. */
async function firstScreens(lang: Lang): Promise<string> {
  setLang(lang);
  const ctx = viewContext(100, lang);
  const text = (lines: readonly SafeText[]): string => plain(lines).join("\n");
  const kilo = catalog.providers.find((item) => item.id === "kilo");
  const trust = firstRunPrompt({ folder: "~/p", keyless: { name: kilo?.name ?? "kilo", hourlyLimit: 200, sharedNetwork: true, mayTrain: true } }, ctx);
  const models = [live("meta/muse-ember-1.1:free", { displayName: "Muse Ember 1.1" }), live("acme/coder:free", { displayName: "Acme Coder", coding: 30 })];
  const modelPage = simplePagePrompt({ current: MUSE, team: false, routes: [], live: models, ready: () => true, recent: [], local: { kind: "hidden" }, ctx });
  const settings = settingsRows(STATE, "basic").map((row) => `${String(row.label)} ${String(row.value === "model" ? modelDetail(MUSE, false) : row.detail ?? "")}`);
  const after: FooterModel = { ...idle, model: MUSE, facts: newUser.facts, last: { origin: { provider: "kilo", model: "meta/muse-ember-1.1:free" }, privacy: "yes" } };
  const origin = { provider: "kilo", model: "meta/muse-ember-1.1:free" };
  return [
    text(trust.body ?? []),
    text(welcomeLines(newUser, ctx)),
    text(helpFor("", ctx)),
    text(renderPrompt(modelPage, ctx)),
    await modePage(lang),
    settings.join("\n"),
    text(footerLines(idle, ctx)), text(footerLines(running, ctx)), text(footerLines(after, ctx)),
    await connectPage(lang),
    text(usagePanelLines(usageRows(), ctx)),
    text(answerTag(origin, "yes", ctx, newUser.facts, kilo?.name)),
    text(privacyNoticeLines("kilo", "yes", ctx, kilo?.name)),
    text(hostCommandsNoticeLines(ctx)),
  ].join("\n");
}

const JARGON = /\btokens?\b|\bctx\b|\$\/M|\bruta\b|\bgateway\b|\bprompts\b|extended thinking|\btrial\b|\bpet\.|\besf\.|Kilo AI Gateway/u;
/** The same terms in any case, plus the ones the recon also counts for these screens. */
const JARGON_ANY_CASE = /\btokens?\b|\bctx\b|\$\/M|\bruta\b|\bgateway\b|\bprompts?\b|extended thinking|\btrial\b|\bpet\.|\besf\.|\breq\.|⇧Tab|\b200k\b/iu;

describe("plain words on the first screens", () => {
  it("no jargon on the screens a new user meets", async () => {
    for (const lang of ["es", "en"] as const) {
      const screens = await firstScreens(lang);
      expect(screens.split("\n").filter((row) => JARGON.test(row) || JARGON_ANY_CASE.test(row))).toEqual([]);
      expect(screens).not.toMatch(JARGON);
      expect(screens).not.toMatch(JARGON_ANY_CASE);
      // No provider id on the screens rendered here: the catalog's name, «Kilo», stands for it. (The waiting
      // status, the permission card's «lo pide:» and the turn summary still print the id; ledger T9-l.)
      expect(screens).not.toMatch(/(^|[^\p{L}/])kilo\b/mu);
    }
  });

  it("the first turn names Kilo and says «mensajes»", () => {
    const ctx = viewContext(100, "es");
    setLang("es");
    expect(plain(privacyNoticeLines("kilo", "yes", ctx, "Kilo")).join(" ")).toContain("Kilo puede guardar o entrenar con tus mensajes");
    setLang("en");
    expect(plain(privacyNoticeLines("kilo", "yes", viewContext(100, "en"), "Kilo")).join(" ")).toContain("Kilo may store or train on your messages");
  });

  it("the sandbox line is in plain words (es and en)", () => {
    setLang("es");
    expect(plain(hostCommandsNoticeLines(viewContext(100, "es"))).join(" ").trim()).toBe("Los comandos se ejecutan en tu ordenador. Para aislarlos, usa /sandbox.");
    setLang("en");
    expect(plain(hostCommandsNoticeLines(viewContext(100, "en"))).join(" ").trim()).toBe("Commands run on your computer. To isolate them, use /sandbox.");
  });

  it("the welcome no longer carries the sandbox line: it shows before the first command approval", () => {
    for (const lang of ["es", "en"] as const) {
      setLang(lang);
      expect(plain(welcomeLines(newUser, viewContext(100, lang))).join("\n")).not.toMatch(/sandbox/u);
    }
  });
});
