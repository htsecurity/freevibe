/**
 * One model for everything unless the model team is on (spec 2026-12-11, Task 1), through the real
 * AppController: two mock upstreams (alpha answers, beta counts what reaches it), a line screen, live
 * discovery stubbed. With the team off a failing model never reaches another provider, no helper tool is
 * offered, every role is the session model, and the start model is a free concrete model.
 */
import { PassThrough, Writable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startEmbeddedGateway } from "../src/agent/gateway/embedded.js";
import { readAppState, updateAppState, type AppState } from "../src/app/app-state.js";
import { runSlash } from "../src/app/commands/index.js";
import { AppController } from "../src/app/controller.js";
import type { Catalog } from "../src/catalog/schema.js";
import { setLang } from "../src/lib/lang.js";
import { stripTerminal } from "../src/lib/sanitize.js";
import type { LiveModelInfo } from "../src/providers/live-catalog.js";
import type { ChoiceOption } from "../src/tui/screen.js";
import { createLineScreen } from "../src/tui/line-screen.js";
import { chatJson, keysFor, replyJson, startMockUpstream, testCatalog, testConfig, type MockUpstream } from "./helpers/fixtures.js";
import { escapeGlyph, lineGlyphs } from "./helpers/line-glyphs.js";
import { createTempProject } from "./helpers/temp-project.js";

const cleanup: Array<() => Promise<void>> = [];
let savedHome: string | undefined;
beforeEach(async () => {
  savedHome = process.env.FREEVIBE_HOME;
  const home = await createTempProject();
  cleanup.push(home.cleanup);
  process.env.FREEVIBE_HOME = home.root;
  setLang("es");
});
afterEach(async () => {
  if (savedHome === undefined) delete process.env.FREEVIBE_HOME;
  else process.env.FREEVIBE_HOME = savedHome;
  for (const close of cleanup.splice(0).reverse()) await close();
  setLang("en");
});

const STATE: AppState = {
  trustedFolders: {}, privacyAck: true, projectModels: {}, mode: "ask", ui: "plain", thinking: false, tierPreference: "balanced",
  effort: "medium", autoAdvisor: true, autoSubtasks: true, sandboxNetwork: "online", roleModels: {}, spanishOffered: false, modelTeam: false,
};

function live(ref: string, free = true): LiveModelInfo {
  const [providerId = "", ...rest] = ref.split("/");
  const modelId = rest.join("/");
  return {
    ref, providerId, providerName: providerId, modelId, displayName: modelId, inputPer1M: free ? 0 : 3, outputPer1M: free ? 0 : 15, isFree: free,
    contextLength: 200_000, supportsTools: true, isChinese: false, quality: 50, speed: 50, keyState: "key", vendor: providerId, general: 50, coding: 50,
    confidence: 1, capabilitySource: "measured", isNew: false, expiresSoon: false, superseded: false, eligible: true, reasoning: true,
  };
}

/** The catalog's one fixed free model with tools (what the keyless Kilo models are in the shipped catalog). */
const CATALOG_FREE = "alpha/alpha-free:free";

function catalogWithFree(base: Catalog): Catalog {
  return { ...base, providers: base.providers.map((p) => (p.id === "alpha" ? { ...p, models: [...p.models, { id: "alpha-free:free", tags: ["coder", "tools"] }] } : p)) };
}

type Behaviour = "answer" | "fail" | "loop" | "key-rejected" | "withdrawn";

interface Rig {
  readonly app: AppController;
  readonly alpha: MockUpstream;
  readonly beta: MockUpstream;
  readonly root: string;
  readonly text: () => string;
  /** Runs the app to its end: the welcome, `firstPrompt` (if any) and nothing more. */
  readonly run: () => Promise<string>;
  readonly choices: ChoiceOption<unknown>[][];
  /** Queues the next picker answers (by option value); an empty queue cancels, as before. */
  readonly answer: (...values: readonly unknown[]) => void;
}

interface RigOptions {
  readonly state?: Partial<AppState>;
  readonly model?: string;
  readonly liveModels?: readonly LiveModelInfo[];
  readonly firstPrompt?: string;
  readonly alpha?: Behaviour;
  /** Add the fixed free catalog model to alpha (the catalog fallback when discovery found nothing). */
  readonly catalogFree?: boolean;
  /** The project's saved model (projectModels[root]). */
  readonly pin?: string;
  /** Lines typed after the first prompt, one message each. */
  readonly then?: readonly string[];
}

/** A↔B: list the folder, read a.txt, list again… (an oscillation the loop detector catches; no call repeats 4 times in a row). */
let oscillation = 0;
function toolCallReply(): Record<string, unknown> {
  oscillation += 1;
  const call = oscillation % 2 === 0 ? { name: "read_file", arguments: JSON.stringify({ path: "a.txt" }) } : { name: "list_files", arguments: JSON.stringify({ path: "." }) };
  return { ...chatJson(""), choices: [{ index: 0, message: { role: "assistant", tool_calls: [{ id: `r${oscillation}`, type: "function", function: call }] }, finish_reason: "tool_calls" }] };
}

async function rig(options: RigOptions = {}): Promise<Rig> {
  const project = await createTempProject({ "a.txt": "hola\n" });
  cleanup.push(project.cleanup);
  const behaviour = options.alpha ?? "answer";
  const alpha = await startMockUpstream((_request, res) => {
    if (behaviour === "fail") replyJson(res, 502, { error: { message: "upstream down" } });
    else if (behaviour === "key-rejected") replyJson(res, 401, { error: { message: "invalid api key" } });
    else if (behaviour === "withdrawn") replyJson(res, 404, { error: { message: "model not found" } });
    else if (behaviour === "loop") replyJson(res, 200, toolCallReply());
    else replyJson(res, 200, chatJson("hola"));
  });
  cleanup.push(alpha.close);
  const beta = await startMockUpstream((_request, res) => { replyJson(res, 200, chatJson("desde beta")); });
  cleanup.push(beta.close);
  const base = testCatalog({ alpha: alpha.url, beta: beta.url });
  const catalog = options.catalogFree === true ? catalogWithFree(base) : base;
  const gateway = await startEmbeddedGateway({ load: async () => ({ config: testConfig(), catalog, keys: keysFor("ALPHA_API_KEY", "BETA_API_KEY") }), usagePath: false });
  cleanup.push(gateway.close);
  const given = { ...STATE, ...options.state };
  const state = options.pin === undefined ? given : { ...given, projectModels: { ...given.projectModels, [project.root]: options.pin } };
  // The saved state the app reads back (pins, the notice) starts as the one the controller gets.
  await updateAppState(() => state);
  let written = "";
  const input = new PassThrough();
  const screen = createLineScreen(input, new Writable({ write(chunk: Buffer, _encoding, done) { written += chunk.toString(); done(); } }));
  const choices: ChoiceOption<unknown>[][] = [];
  const answers: unknown[] = [];
  screen.choose = async (request) => {
    choices.push([...request.options] as ChoiceOption<unknown>[]);
    // What the dialog shows, as text: its title, body and option labels.
    written += `${[request.title, ...(request.body ?? []), ...request.options.map((option) => option.label)].join("\n")}\n`;
    if (answers.length === 0) return request.cancelValue;
    const next = answers.shift();
    return request.options.find((option) => option.value === next)?.value ?? request.cancelValue;
  };
  const app = new AppController({
    gateway, screen, root: project.root, displayRoot: project.root, chatOnly: false, subfolder: false, state,
    ...(options.model !== undefined ? { model: options.model } : {}),
    ...(options.firstPrompt !== undefined ? { firstPrompt: options.firstPrompt } : {}),
  });
  const liveModels = options.liveModels ?? [];
  app.discoverModels = async () => { app.liveModels = liveModels; return liveModels; };
  // The role choice the live optimizer would make: a team of beta models.
  app.roleAssignments = () => ({ architect: "beta/beta-architect", coder: "beta/beta-coder", advisor: "beta/beta-advisor", worker: "beta/beta-worker" });
  cleanup.push(async () => { app.session?.close(); });
  const run = async (): Promise<string> => {
    const running = app.run();
    for (const line of options.then ?? []) input.write(`${line}\n`);
    input.end();
    await running;
    return stripTerminal(written);
  };
  return { app, alpha, beta, root: project.root, text: () => stripTerminal(written), run, choices, answer: (...values) => { answers.push(...values); } };
}

/** The text with every run of blanks and line breaks as one space (the line screen wraps long lines). */
const flat = (text: string): string => text.replace(/\s+/gu, " ");

const toolNames = (body: Record<string, unknown> | undefined): string[] =>
  ((body?.tools ?? []) as Array<{ function?: { name?: string } }>).map((tool) => tool.function?.name ?? "");

const chatBodies = (upstream: MockUpstream): Array<Record<string, unknown>> =>
  upstream.requests.filter((request) => request.path.includes("chat/completions")).map((request) => request.body);

describe("with the team off (one model for everything)", () => {
  it("a failing model never reaches another provider", async () => {
    // The same live list with which the team on falls back to beta (the case below).
    const liveModels = [live("alpha/alpha-coder"), live("beta/beta-coder")];
    const { alpha, beta, run, choices, answer } = await rig({ model: "alpha/alpha-coder", alpha: "fail", firstPrompt: "hola", liveModels });
    // Task 2: the failure opens the model-failed card on this interactive host; «Parar aquí» ends the turn.
    answer("stop");
    await run();
    expect(choices.map((options) => options.map((option) => option.value))).toContainEqual(["retry", "pick-model", "stop"]);
    expect(chatBodies(alpha).length).toBeGreaterThan(0);
    expect(chatBodies(beta)).toHaveLength(0);
  });

  it.each([
    ["key-rejected", "clave rechazada", /Revisa tu cuenta o tu clave \(\/claves\)/gu],
    ["withdrawn", "modelo no encontrado", /Prueba otro modelo con \/modelo/gu],
  ] as const)("after an upstream %s the next message ends with the same setup error, never the quota card (FR-b)", async (alphaFails, why, next) => {
    const { alpha, run, choices } = await rig({ model: "alpha/alpha-coder", alpha: alphaFails, firstPrompt: "hola", then: ["otra vez"] });
    const text = flat(await run());
    // The gateway benched alpha after the first answer: the second message reaches no upstream.
    expect(chatBodies(alpha)).toHaveLength(1);
    expect(text.match(/Ningún proveedor pudo responder/gu)).toHaveLength(2);
    expect(text.match(new RegExp(`alpha-coder: ${why}`, "gu"))).toHaveLength(2);
    expect(text.match(next)).toHaveLength(2);
    expect(text).not.toMatch(/Se acabó la IA gratis|vuelve a las|Esperar hasta/u);
    expect(choices).toEqual([]);
  });

  it("the turn summary says «1 petición» with no per-provider breakdown (v0.6.0)", async () => {
    const { run } = await rig({ model: "alpha/alpha-coder", firstPrompt: "hola" });
    const text = flat(await run());
    // The line screen's own mark: ASCII `+` in line mode on win32 (CI), `✓` elsewhere.
    expect(text).toMatch(new RegExp(`${escapeGlyph(lineGlyphs().ok)} Hecho · 1 petición · `, "u"));
    expect(text).not.toMatch(/alpha ×1|ALPHA ×1/u);
  });

  it("with the team on, the breakdown names the provider by its catalog name, not its id (v0.6.0)", async () => {
    const { run } = await rig({ model: "alpha/alpha-coder", firstPrompt: "hola", state: { modelTeam: true } });
    const text = flat(await run());
    expect(text).toMatch(/1 petición \(ALPHA ×1\)/u);
  });

  it("the model is offered neither ask_advisor nor run_subtask", async () => {
    const { alpha, run } = await rig({ model: "alpha/alpha-coder", firstPrompt: "hola" });
    await run();
    expect(toolNames(chatBodies(alpha)[0])).toContain("read_file");
    expect(toolNames(chatBodies(alpha)[0])).not.toEqual(expect.arrayContaining(["ask_advisor"]));
    expect(toolNames(chatBodies(alpha)[0])).not.toContain("run_subtask");
  });

  it("every role and the welcome box name the one model", async () => {
    const { app, run } = await rig({ model: "alpha/alpha-coder", state: { budgetUsd: 5 } });
    const text = await run();
    expect((["architect", "advisor", "worker", "coder"] as const).map((r) => app.resolveRole(r))).toEqual(["alpha/alpha-coder", "alpha/alpha-coder", "alpha/alpha-coder", "alpha/alpha-coder"]);
    expect(text).not.toMatch(/Equipo:/u);
    expect(text).not.toMatch(/Beta/u);
  });

  it("the /plan-uso planner is the session model, whatever the plan's candidate", async () => {
    const { app, run } = await rig({ model: "alpha/alpha-coder" });
    await run();
    expect(app.plannerModel("beta/beta-advisor")).toBe("alpha/alpha-coder");
  });

  it("the first launch in a folder saves the start model and says so", async () => {
    const startRef = "alpha/alpha-coder";
    const { app, root, run } = await rig({ liveModels: [live(startRef), live("beta/beta-coder", false)] });
    const text = await run();
    expect(app.session.model()).toBe(startRef);
    expect(text).toMatch(/Usando .+ · cámbialo con \/modelo/u);
    expect((await readAppState()).projectModels[root]).toBe(startRef);
  });

  it("a start model from the catalog fallback (discovery failed) is used but not saved, so the next launch ranks again", async () => {
    const { app, root, run } = await rig({ catalogFree: true });
    const text = await run();
    expect(app.session.model()).toBe(CATALOG_FREE);
    expect(text).toMatch(/Usando .+ · cámbialo con \/modelo/u);
    expect((await readAppState()).projectModels[root]).toBeUndefined();
  });

  it("a repeating tool loop never changes the model", async () => {
    const liveModels = [live("alpha/alpha-coder"), live("beta/beta-coder")];
    const { alpha, beta, run, text } = await rig({ model: "alpha/alpha-coder", alpha: "loop", firstPrompt: "lista los archivos", state: { stepCap: 14, budgetUsd: 5 }, liveModels });
    await run();
    expect(flat(text())).toMatch(/Bucle detectado/u);
    const bodies = chatBodies(alpha);
    expect(bodies.length).toBeGreaterThan(3);
    expect(new Set(bodies.map((b) => b.model))).toEqual(new Set(["alpha-coder"]));
    expect(chatBodies(beta)).toHaveLength(0);
  });

  it("turning the team off on a route reopens on a concrete model, not the route", async () => {
    const { app, run, text } = await rig({ model: "freevibe/agent", state: { modelTeam: true }, liveModels: [live("alpha/alpha-coder")] });
    await run();
    expect(app.session.model()).toBe("freevibe/agent");
    await app.setModelTeam(false);
    expect(app.session.model()).not.toMatch(/^freevibe\/agent/u);
    expect(app.session.model()).toBe("alpha/alpha-coder");
    expect((await readAppState()).modelTeam).toBe(false);
    expect(text()).toMatch(/Equipo de modelos desactivado: un solo modelo para todo; si falla, te preguntamos\./u);
  });

  it("--model freevibe/agent with the team off says it needs Equipo de modelos and starts on the start model", async () => {
    const startRef = "alpha/alpha-coder";
    const { app, run, text } = await rig({ model: "freevibe/agent", liveModels: [live(startRef)] });
    expect(flat(await run())).toMatch(/Automático y las otras rutas solo existen con Equipo de modelos \(\/ajustes → Avanzado\)/u);
    expect(app.session.model()).toBe(startRef);
    await app.open(app.session.history(), app.writer, true);
    expect(text().match(/solo existen con Equipo de modelos/gu)).toHaveLength(1);
  });

  it("/advisor on with the team off saves it and says it applies with Equipo de modelos", async () => {
    const { app, run, text } = await rig({ model: "alpha/alpha-coder", state: { autoAdvisor: false } });
    await run();
    const before = text().length;
    await runSlash(app, "/advisor", "on");
    const committed = text().slice(before);
    expect(committed).toMatch(/Se aplica cuando actives Equipo de modelos \(\/ajustes → Avanzado\)/u);
    expect((await readAppState()).autoAdvisor).toBe(true);
  });

  it("/subtareas off with the team off saves it and says it applies with Equipo de modelos", async () => {
    const { app, run, text } = await rig({ model: "alpha/alpha-coder" });
    await run();
    const before = text().length;
    await runSlash(app, "/subtareas", "off");
    expect(text().slice(before)).toMatch(/Se aplica cuando actives Equipo de modelos/u);
    expect((await readAppState()).autoSubtasks).toBe(false);
  });

  it("/roles with the team off names the one model and offers to turn the team on", async () => {
    const { app, choices, run, text } = await rig({ model: "alpha/alpha-coder" });
    await run();
    const before = text().length;
    await runSlash(app, "/roles", "");
    const shown = text().slice(before);
    const optionValues = (choices.at(-1) ?? []).map((option) => option.value);
    expect(shown).toMatch(/Un solo modelo para todo/u);
    expect(optionValues).toContain("team-on");
    expect(optionValues).toContain("keep");
  });

  it("/roles <role> <model> with the team off saves the role, keeps the session model and says when it applies", async () => {
    const { app, run, text } = await rig({ model: "alpha/alpha-coder", liveModels: [live("alpha/alpha-coder"), live("beta/beta-coder")] });
    await run();
    const before = text().length;
    await runSlash(app, "/roles", "coder beta/beta-coder");
    expect((await readAppState()).roleModels.coder).toBe("beta/beta-coder");
    expect(app.session.model()).toBe("alpha/alpha-coder");
    expect(text().slice(before)).toMatch(/Se aplica cuando actives Equipo de modelos/u);
  });

  it("/roles coder <paid model> with the team off shows the price card first; Cancel saves nothing (D15)", async () => {
    const { app, choices, run, text } = await rig({ model: "alpha/alpha-coder", liveModels: [live("alpha/alpha-coder"), live("beta/beta-coder", false)] });
    await run();
    const before = text().length;
    const cards = choices.length;
    await runSlash(app, "/roles", "coder beta/beta-coder");
    expect(choices.length).toBe(cards + 1);
    expect((await readAppState()).roleModels.coder).toBeUndefined();
    expect(text().slice(before)).toMatch(/Programador sin cambios/u);
    expect(text().slice(before)).not.toMatch(/Se aplica cuando actives/u);
  });

  it("/roles coder <paid model> with the team off saves the role once the price card is accepted, and the session stays", async () => {
    const { app, answer, run, text } = await rig({ model: "alpha/alpha-coder", liveModels: [live("alpha/alpha-coder"), live("beta/beta-coder", false)] });
    await run();
    const before = text().length;
    answer("activate");
    await runSlash(app, "/roles", "coder beta/beta-coder");
    expect((await readAppState()).roleModels.coder).toBe("beta/beta-coder");
    expect(app.session.model()).toBe("alpha/alpha-coder");
    expect(text().slice(before)).toMatch(/Se aplica cuando actives Equipo de modelos/u);
  });

  it("/roles <role> <model> with the team off warns when the model is not in its provider's list", async () => {
    const { app, run, text } = await rig({ model: "alpha/alpha-coder", liveModels: [live("alpha/alpha-coder"), live("beta/beta-coder")] });
    await run();
    const before = text().length;
    await runSlash(app, "/roles", "worker beta/beta-unlisted-x");
    expect(flat(text().slice(before))).toMatch(/Ojo: beta\/beta-unlisted-x no aparece en la lista de modelos/u);
  });

  it("a project pinned to the local-only route keeps it at launch: never a free cloud start model in its place", async () => {
    const { app, root, run } = await rig({ pin: "freevibe/agent-local", liveModels: [live("alpha/alpha-coder")] });
    const text = await run();
    expect(app.session.model()).toBe("freevibe/agent-local");
    expect((await readAppState()).projectModels[root]).toBe("freevibe/agent-local");
    expect(text).not.toMatch(/Usando /u);
  });

  it("/local's pin survives a reopen (/advisor on, /subtareas, the sandbox): the session stays on the local route", async () => {
    const { app, root, run, text } = await rig({ model: "alpha/alpha-coder", liveModels: [live("alpha/alpha-coder")] });
    await run();
    await app.chooseModel("freevibe/agent-local");
    expect((await readAppState()).projectModels[root]).toBe("freevibe/agent-local");
    const before = text().length;
    await app.open(app.session.history(), app.writer, true);
    expect(app.session.model()).toBe("freevibe/agent-local");
    expect((await readAppState()).projectModels[root]).toBe("freevibe/agent-local");
    expect(text().slice(before)).not.toMatch(/Usando /u);
  });

  it("with no free model anywhere nothing runs on a route: the welcome says so and a typed message opens /modelo", async () => {
    const { app, alpha, beta, choices, run } = await rig({ firstPrompt: "hola" });
    const text = await run();
    expect(text).toMatch(/No hay ningún modelo gratis listo/u);
    expect(chatBodies(alpha)).toHaveLength(0);
    expect(chatBodies(beta)).toHaveLength(0);
    expect(choices.length).toBeGreaterThan(0);
    // A command's own prompt (a custom command, /goal, /init) goes through turn() and is held the same way.
    await app.turn("hola otra vez");
    expect(chatBodies(alpha)).toHaveLength(0);
    expect(chatBodies(beta)).toHaveLength(0);
  });

  it("a route the user picks by hand is still sent to (only the no-model case is held)", async () => {
    const { app, alpha, run, text } = await rig({ model: "alpha/alpha-coder" });
    await run();
    await app.chooseModel("freevibe/agent");
    await app.turn("hola");
    expect(flat(text())).not.toMatch(/No hay ningún modelo gratis listo/u);
    expect(chatBodies(alpha).length).toBeGreaterThan(0);
  });

  it("a model the user picks becomes a recent model (newest first, at most 3, never a route), saved with the pin", async () => {
    const { app, root, run } = await rig({ model: "alpha/alpha-coder" });
    await run();
    for (const ref of ["alpha/alpha-coder", "beta/beta-coder", "freevibe/agent-private", "alpha/alpha-free:free", "beta/beta-architect"]) await app.chooseModel(ref);
    const saved = await readAppState();
    expect(saved.recentModels).toEqual(["beta/beta-architect", "alpha/alpha-free:free", "beta/beta-coder"]);
    expect(app.state.recentModels).toEqual(saved.recentModels);
    expect(saved.projectModels[root]).toBe("beta/beta-architect");
  });

  it("/modelo lists an installed local model and picking it switches the real session to it", async () => {
    const { app, root, run, text, choices, answer } = await rig({ model: "alpha/alpha-coder", liveModels: [live("alpha/alpha-coder")] });
    await run();
    // The listing Task 3 makes (stubbed: the rig's local provider is a closed port, never 11434).
    app.localModels = async () => ({ running: true, models: [
      { id: "fake-coder:7b", provider: "local", ref: "local/fake-coder:7b", sizeBytes: 4_000_000_000, tools: true, fits: true, eligible: true, recommended: false },
      { id: "fake-chat:3b", provider: "local", ref: "local/fake-chat:3b", tools: false, fits: true, eligible: false, recommended: false, unusable: { kind: "no-tools" } },
    ] });
    answer("local/fake-coder:7b");
    await runSlash(app, "/modelo", "");
    expect(choices.at(-1)?.map((option) => option.value)).toContain("local/fake-coder:7b");
    expect(choices.at(-1)?.map((option) => option.value)).not.toContain("local/fake-chat:3b");
    expect(app.session.model()).toBe("local/fake-coder:7b");
    expect((await readAppState()).projectModels[root]).toBe("local/fake-coder:7b");
    expect(flat(text())).toMatch(/✓ Modelo → fake-coder:7b \(en tu ordenador, gratis\)/u);
  });
});

describe("the model team switch", () => {
  it("with the team on a tool loop asks an advisor of another provider (unchanged)", async () => {
    const liveModels = [live("alpha/alpha-coder"), live("beta/beta-coder")];
    const { beta, run } = await rig({ model: "alpha/alpha-coder", alpha: "loop", firstPrompt: "lista los archivos", state: { stepCap: 14, modelTeam: true, budgetUsd: 5 }, liveModels });
    await run();
    expect(chatBodies(beta).length).toBeGreaterThan(0);
  });
  it("with the team on a failing model still falls back (unchanged)", async () => {
    // The fallback chain takes a coder of another family from the live list.
    const liveModels = [live("alpha/alpha-coder"), live("beta/beta-coder")];
    const { alpha, beta, run } = await rig({ model: "alpha/alpha-coder", alpha: "fail", firstPrompt: "hola", state: { modelTeam: true }, liveModels });
    await run();
    expect(chatBodies(alpha).length).toBeGreaterThan(0);
    expect(chatBodies(beta).length).toBeGreaterThan(0);
  });

  it("with the team on the helpers are offered and the roles are the team's", async () => {
    const { app, alpha, run } = await rig({ model: "alpha/alpha-coder", firstPrompt: "hola", state: { modelTeam: true } });
    await run();
    expect(toolNames(chatBodies(alpha)[0])).toContain("run_subtask");
    expect(app.resolveRole("architect")).toBe("beta/beta-architect");
  });

  it("setModelTeam(true) saves, reopens with the team and says so in one line", async () => {
    const { app, run, text } = await rig({ model: "alpha/alpha-coder" });
    await run();
    await app.setModelTeam(true);
    expect((await readAppState()).modelTeam).toBe(true);
    expect(app.resolveRole("architect")).toBe("beta/beta-architect");
    expect(text()).toMatch(/Equipo de modelos activado: cada rol puede usar otro modelo y, si uno falla, responde otro\./u);
  });

  it("/ajustes: page 1 has the five basics and Avanzado…, with no file path line, and Modelo names the session model", async () => {
    const { app, choices, run, text } = await rig({ model: "alpha/alpha-coder" });
    await run();
    const before = text().length;
    await runSlash(app, "/ajustes", "");
    const plainCard = text().slice(before);
    // No Cancelar row: Esc closes it, as on /modelo and /modo.
    expect(choices.at(-1)?.map((option) => option.value)).toEqual(["model", "mode", "lang", "theme", "budget", "advanced"]);
    // The tidy name the footer shows, never the raw `provider/model` id.
    expect(choices.at(-1)?.[0]?.detail).toBe("Alpha Coder");
    expect(plainCard).not.toMatch(/app\.json|\.freevibe/u);
  });

  it("turning the team on reopens the session with roles from the team", async () => {
    const { app, answer, run, text } = await rig({ model: "alpha/alpha-coder" });
    await run();
    expect(app.resolveRole("architect")).toBe(app.session.model());
    // /ajustes → Avanzado… → Equipo de modelos → Activado.
    answer("advanced", "team", "on");
    await runSlash(app, "/ajustes", "");
    expect((await readAppState()).modelTeam).toBe(true);
    expect(app.resolveRole("architect")).not.toBe(app.session.model());
    expect(text().match(/Equipo de modelos activado: cada rol puede usar otro modelo y, si uno falla, responde otro\./gu)).toHaveLength(1);
  });

  it("/ajustes equipo on and /settings team off work typed", async () => {
    const { app, run, text } = await rig({ model: "alpha/alpha-coder" });
    await run();
    const states: boolean[] = [];
    await runSlash(app, "/ajustes", "equipo on");
    states.push((await readAppState()).modelTeam);
    setLang("en");
    // /settings is /ajustes under its English name (the alias resolves before runSlash).
    await runSlash(app, "/ajustes", "team off");
    states.push((await readAppState()).modelTeam);
    expect(states).toEqual([true, false]);
    expect(text()).toMatch(/Model team off: one model for everything; when it fails, you are asked\./u);
    const before = text().length;
    await runSlash(app, "/ajustes", "team maybe");
    expect(text().slice(before)).toMatch(/on\|off/u);
    expect((await readAppState()).modelTeam).toBe(false);
  });

  it("/ajustes avanzado and /settings advanced open page 2; /ajustes modelo opens /modelo", async () => {
    const { app, choices, run } = await rig({ model: "alpha/alpha-coder" });
    await run();
    await runSlash(app, "/ajustes", "avanzado");
    expect(choices.at(-1)?.[0]?.value).toBe("team");
    await runSlash(app, "/ajustes", "advanced");
    expect(choices.at(-1)?.[0]?.value).toBe("team");
    const opened = choices.length;
    await runSlash(app, "/ajustes", "modelo");
    // /modelo's page 1: its rows are models, not settings.
    expect(choices.length).toBe(opened + 1);
    expect(choices.at(-1)?.map((option) => option.value)).not.toContain("team");
    expect(choices.at(-1)?.some((option) => option.value === "alpha/alpha-coder")).toBe(true);
  });

  it("Ajustes · Avanzado has no Cancelar row either", async () => {
    const { app, choices, run } = await rig({ model: "alpha/alpha-coder" });
    await run();
    await runSlash(app, "/ajustes", "avanzado");
    expect(choices.at(-1)?.map((option) => option.value)).not.toContain(undefined);
    expect(choices.at(-1)?.at(-1)?.value).toBe("shell");
  });

  it("`/ajustes avanzado equipo on`: the word after «avanzado» is the setting and the next its value", async () => {
    const { app, run } = await rig({ model: "alpha/alpha-coder" });
    await run();
    await runSlash(app, "/ajustes", "avanzado equipo on");
    expect((await readAppState()).modelTeam).toBe(true);
  });

  it("`/ajustes avanzado ` with a trailing space still opens page 2", async () => {
    const { app, choices, run } = await rig({ model: "alpha/alpha-coder" });
    await run();
    await runSlash(app, "/ajustes", "avanzado ");
    expect(choices.at(-1)?.[0]?.value).toBe("team");
  });

  it("`/ajustes avanzado equipo` opens the on/off picker, with no «Usa:» line", async () => {
    const { app, answer, choices, run, text } = await rig({ model: "alpha/alpha-coder" });
    await run();
    const before = text().length;
    answer("on");
    await runSlash(app, "/ajustes", "avanzado equipo");
    expect(choices.at(-1)?.map((option) => option.value)).toEqual(["on", "off", undefined]);
    expect((await readAppState()).modelTeam).toBe(true);
    expect(text().slice(before)).not.toMatch(/Usa: \/ajustes equipo/u);
  });

  it("`/ajustes avanzado asesor` + the Asesor row sends no question to any model", async () => {
    const { app, alpha, beta, answer, run } = await rig({ model: "alpha/alpha-coder" });
    await run();
    const sent = chatBodies(alpha).length + chatBodies(beta).length;
    answer("advisor");
    await runSlash(app, "/ajustes", "avanzado asesor");
    expect(chatBodies(alpha).length + chatBodies(beta).length).toBe(sent);
  });

  it("`/settings advanced shell` + the Shell row never saves «shell» as the shell", async () => {
    const { app, answer, run } = await rig({ model: "alpha/alpha-coder" });
    await run();
    answer("shell");
    await runSlash(app, "/ajustes", "advanced shell");
    expect((await readAppState()).shell).toBeUndefined();
  });

  it("/ajustes → Modo offers the three basics and Más modos… (Auto only), never Full or Accept all", async () => {
    const { app, choices, answer, run } = await rig({ model: "alpha/alpha-coder" });
    await run();
    answer("mode", "more", "auto");
    await runSlash(app, "/ajustes", "");
    const [, first, more] = choices.slice(-3).map((options) => options.map((option) => option.value));
    expect(first).toEqual(["ask", "auto-edit", "plan", "more"]);
    expect(more).toEqual(["auto"]);
    expect((await readAppState()).mode).toBe("auto");
    await runSlash(app, "/ajustes", "mode plan");
    expect((await readAppState()).mode).toBe("plan");
  });

  it("applying a /plan-uso plan turns the team on and reopens the session with it", async () => {
    const { app, run, text } = await rig({ model: "alpha/alpha-coder", liveModels: [live("alpha/alpha-coder"), live("beta/beta-coder")] });
    await run();
    const planned = await app.plan({ kind: "quick" });
    expect(planned.status).toBe("planned");
    if (planned.status !== "planned") return;
    expect((await app.applyPlan(planned.planId)).status).toBe("applied");
    expect((await readAppState()).modelTeam).toBe(true);
    expect(text()).toMatch(/Equipo de modelos activado: el plan usa un modelo por rol/u);
    expect(text()).not.toMatch(/cada rol puede usar otro modelo/u);
    // The reopened session has its team: the planner takes the plan's own candidate again.
    expect(app.plannerModel("beta/beta-advisor")).toBe("beta/beta-advisor");
  });

  it("turning the team off keeps a local-only pin: the local route is never replaced by a cloud model", async () => {
    const { app, root, run } = await rig({ pin: "freevibe/agent-local", state: { modelTeam: true }, liveModels: [live("alpha/alpha-coder")] });
    await run();
    expect(app.session.model()).toBe("freevibe/agent-local");
    await app.setModelTeam(false);
    expect(app.session.model()).toBe("freevibe/agent-local");
    expect((await readAppState()).projectModels[root]).toBe("freevibe/agent-local");
  });

  it("typed /plan-uso with the team off turns the team on, reopens the session with its helpers and says so once", async () => {
    const { app, alpha, beta, answer, run, text } = await rig({ model: "alpha/alpha-coder", liveModels: [live("alpha/alpha-coder"), live("beta/beta-coder")] });
    await run();
    const before = text().length;
    // The quick plan, then Yes on the apply card.
    answer("quick", true);
    await runSlash(app, "/plan-uso", "");
    const shown = text().slice(before);
    const saved = await readAppState();
    expect(saved.modelTeam).toBe(true);
    // The plan names a coder: the path where choosing it alone never reopened.
    expect(saved.roleModels.coder).toBeDefined();
    expect(shown.match(/Equipo de modelos activado: el plan usa un modelo por rol/gu)).toHaveLength(1);
    expect(shown).toMatch(/Plan aplicado/u);
    // Only a reopen brings the helpers back: the next request offers run_subtask.
    await app.turn("hola");
    const sent = [...chatBodies(alpha), ...chatBodies(beta)];
    expect(toolNames(sent.at(-1))).toContain("run_subtask");
  });

  it("the team-kept notice shows once and clears its flag", async () => {
    const first = await (await rig({ model: "alpha/alpha-coder", state: { modelTeam: true, modelTeamNotice: true } })).run();
    expect(first).toMatch(/Tu equipo de modelos sigue activado; desactívalo en \/ajustes → Avanzado/u);
    expect((await readAppState()).modelTeamNotice).toBeUndefined();
    const saved = await readAppState();
    const second = await (await rig({ model: "alpha/alpha-coder", state: saved })).run();
    expect(second).not.toMatch(/sigue activado/u);
  });
});
