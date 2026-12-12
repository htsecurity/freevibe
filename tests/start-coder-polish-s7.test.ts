/**
 * S7-R4-01: when the automatic coder would bill and no ceiling is saved, the session starts on a free coder
 * chosen per model (free-first scoring over the whole catalog, each candidate checked with billsPerRequest),
 * so a key for a hybrid provider (Mistral) no longer leaves the keyless free Kilo coder untried. When no free
 * coder exists at all, both clients' coder rows name what the session runs (the session default), never the
 * held-back paid coder and never "sin modelo", and both say it is the free start. Every provider points at a
 * mock upstream or a closed port; nothing reaches a provider.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startEmbeddedGateway } from "../src/agent/gateway/embedded.js";
import { appStartCoder, headlessRoles, type RoleState } from "../src/agent/orchestrator/session-roles.js";
import { readAppState, updateAppState } from "../src/app/app-state.js";
import { rolesCommand } from "../src/app/commands/roles.js";
import { AppController } from "../src/app/controller.js";
import { loadCatalog } from "../src/catalog/load.js";
import type { Catalog } from "../src/catalog/schema.js";
import { setLang } from "../src/lib/lang.js";
import type { Runtime } from "../src/lib/runtime.js";
import type { ChoicePrompt, Screen } from "../src/tui/screen.js";
import { plain } from "./app-views-fixtures.js";
import { chatJson, keysFor, replyJson, startMockUpstream, testCatalog, testConfig } from "./helpers/fixtures.js";
import { dataOf } from "./helpers/s7-api.js";
import { createTempProject } from "./helpers/temp-project.js";
import { apiRig } from "./helpers/web-api.js";
import { until } from "./helpers/web-hub.js";

const CLOSED = "http://127.0.0.1:9/v1";
const STATE: RoleState = { roleModels: {}, tierPreference: "balanced", effort: "medium" };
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

/** The shipped catalog with every cloud provider at `url` (a mock upstream or a closed port). */
async function shippedAt(url: string): Promise<Catalog> {
  const catalog = await loadCatalog();
  return { ...catalog, providers: catalog.providers.map((provider) => (provider.kind === "local" ? provider : { ...provider, baseUrl: url })) };
}

/** The test catalog where alpha bills (catalog tier "paid") and is the only provider keyed: no free coder anywhere. */
function paidOnlyCatalog(): Catalog {
  const base = testCatalog({ alpha: CLOSED, beta: CLOSED });
  return { ...base, providers: base.providers.map((p) => (p.id === "alpha" ? { ...p, tier: "paid" as const, billing: "possible" as const } : p)) };
}

function recordingScreen(prompts: ChoicePrompt<unknown>[]): Screen {
  const never = <T>(): Promise<T> => new Promise<T>(() => undefined);
  return {
    kind: "line", columns: () => 100, start: () => undefined, stop: () => undefined, commit: () => undefined, setLive: () => undefined,
    readInput: never, readLine: () => Promise.resolve(undefined), suspend: () => Promise.resolve(), resume: () => undefined,
    onInterrupt: () => () => undefined, onResize: () => () => undefined,
    choose: async <T>(prompt: ChoicePrompt<T>): Promise<T> => {
      prompts.push(prompt as ChoicePrompt<unknown>);
      return prompt.cancelValue;
    },
  } as unknown as Screen;
}

describe("free start coder per model (S7-R4-01)", () => {
  for (const tierPreference of ["balanced", "best-quality"] as const) {
    it(`a Mistral key alone, ${tierPreference}, no live data: the keyless free Kilo coder, not the session default`, async () => {
      const runtime = { catalog: await loadCatalog(), config: testConfig(), keys: keysFor("MISTRAL_API_KEY") } as unknown as Runtime;
      const state = { ...STATE, tierPreference };
      const coder = headlessRoles({ runtime, liveModels: [], state }).coder;
      expect(coder?.startsWith("mistral/")).toBe(true);
      expect(appStartCoder({ runtime, liveModels: [], state, coder })).toBe("kilo/kilo-auto/free");
    });
  }

  it("web: a Mistral key alone sends the first request to free Kilo with no key, and the Roles row names that coder", async () => {
    const seen: { model: string; auth: string }[] = [];
    const upstream = await startMockUpstream(async (req, res) => {
      seen.push({ model: String((req.body as { model?: string }).model), auth: String(req.headers.authorization ?? "") });
      replyJson(res, 200, chatJson("hola"));
    });
    cleanup.push(async () => upstream.close());
    const catalog = await shippedAt(upstream.url);
    const made = await apiRig({ hub: { discover: async () => [], gatewayFactory: () => startEmbeddedGateway({ load: async () => ({ config: testConfig(), catalog, keys: keysFor("MISTRAL_API_KEY") }), usagePath: false }) } });
    cleanup.push(made.close);
    const root = await made.folder("proyectos/mistral");
    // The team's start coder (with the team off the session starts on a fixed free model: web-single-model.test.ts).
    await updateAppState((s) => ({ ...s, modelTeam: true, privacyAck: true, trustedFolders: { ...s.trustedFolders, [root]: true } }));
    const { pid } = dataOf<{ pid: string }>(await made.send("POST", "/app/api/projects/open", { path: root }));
    const state = dataOf<{ snapshot?: { model?: string } }>(await made.get(`/app/api/projects/${pid}/state`));
    expect(state.snapshot?.model).toBe("kilo/kilo-auto/free");
    const coderRow = dataOf<{ roles: { role: string; model?: string }[] }>(await made.get(`/app/api/roles?pid=${pid}`)).roles.find((row) => row.role === "coder");
    expect(coderRow?.model).toBe("kilo/kilo-auto/free");
    expect((await made.send("POST", `/app/api/projects/${pid}/input`, { text: "hola", clientMsgId: "m1" })).status).toBe(202);
    await until(async () => (seen.length > 0 ? true : undefined), 8_000);
    expect(seen[0]?.model).toBe("kilo-auto/free");
    expect(seen[0]?.auth).toBe("");
    expect(seen.some((request) => request.auth.includes("mistral"))).toBe(false);
  });

  it("TUI: no free coder at all, the /roles coder row names the session default it runs, not the held-back paid coder", async () => {
    const project = await createTempProject({ "a.ts": "x\n" });
    cleanup.push(project.cleanup);
    const gateway = await startEmbeddedGateway({ load: async () => ({ config: testConfig(), catalog: paidOnlyCatalog(), keys: keysFor("ALPHA_API_KEY") }), usagePath: false });
    cleanup.push(gateway.close);
    const prompts: ChoicePrompt<unknown>[] = [];
    const controller = new AppController({ gateway, screen: recordingScreen(prompts), root: project.root, displayRoot: "~/p", chatOnly: false, subfolder: false, state: { ...(await readAppState()), modelTeam: true } });
    controller.discoverModels = async () => {
      controller.liveModels = [];
      return controller.liveModels;
    };
    await controller.open();
    cleanup.push(async () => { controller.session.close(); });
    expect(controller.startCoder()).toBeUndefined();
    expect(controller.session.model()).toBe("freevibe/agent");
    await rolesCommand(controller, "");
    const row = prompts.at(-1)?.options.find((option) => option.value === "coder");
    const text = row?.detail === undefined ? "" : plain([row.detail]).join("");
    expect(text).not.toMatch(/alpha/iu);
    // freevibe's own route is named, never priced (polish F3): no invented $1/$3 next to «gratis».
    expect(text).toBe("automático · auto (gratis sin tope)");
  });

  it("web: no free coder at all, the Roles coder row names the session default and says it is the free start", async () => {
    const made = await apiRig({ hub: { discover: async () => [], gatewayFactory: () => startEmbeddedGateway({ load: async () => ({ config: testConfig(), catalog: paidOnlyCatalog(), keys: keysFor("ALPHA_API_KEY") }), usagePath: false }) } });
    cleanup.push(made.close);
    const root = await made.folder("proyectos/sinfree");
    // The team's start coder (with the team off the session starts on a fixed free model: web-single-model.test.ts).
    await updateAppState((s) => ({ ...s, modelTeam: true, privacyAck: true, trustedFolders: { ...s.trustedFolders, [root]: true } }));
    const { pid } = dataOf<{ pid: string }>(await made.send("POST", "/app/api/projects/open", { path: root }));
    const state = dataOf<{ snapshot?: { model?: string } }>(await made.get(`/app/api/projects/${pid}/state`));
    const coderRow = dataOf<{ roles: { role: string; model?: string; freeStart?: boolean }[] }>(await made.get(`/app/api/roles?pid=${pid}`)).roles.find((row) => row.role === "coder");
    expect(coderRow?.model).toBe(state.snapshot?.model);
    expect(coderRow?.model).toBe("freevibe/agent");
    expect(coderRow?.freeStart).toBe(true);
  });
});
