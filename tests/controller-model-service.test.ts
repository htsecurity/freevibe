/**
 * S3-R1-01 (web spec §1.4 setModel, §1.6 the TUI delegates): the TUI's model switch goes through
 * service.setModel as TUI_CLIENT (its /modelo drew the price card already), and a web client's switch on
 * the same controller reaches the session through the same port: a free model applies and is pinned to
 * the project; a paid one waits for the `consent/paid-model` card, which the TUI draws (cardPrompt) and
 * whose "Activar" switches the model.
 */
import { PassThrough, Writable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startEmbeddedGateway } from "../src/agent/gateway/embedded.js";
import { TUI_CLIENT } from "../src/agent/service/prompt-broker.js";
import type { AppState } from "../src/app/app-state.js";
import { AppController } from "../src/app/controller.js";
import { setLang } from "../src/lib/lang.js";
import type { LiveModelInfo } from "../src/providers/live-catalog.js";
import { createLineScreen } from "../src/tui/line-screen.js";
import type { ChoicePrompt, Screen } from "../src/tui/screen.js";
import { keysFor, testCatalog, testConfig } from "./helpers/fixtures.js";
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
  effort: "medium", autoAdvisor: false, autoSubtasks: false, modelTeam: true, sandboxNetwork: "online", roleModels: {}, spanishOffered: false,
};
const WEB = { id: "tab-1", kind: "web" } as const;

function live(ref: string, isFree: boolean): LiveModelInfo {
  const [providerId = "beta", modelId = ""] = ref.split("/");
  return {
    ref, providerId, providerName: providerId.toUpperCase(), modelId, displayName: modelId, inputPer1M: isFree ? 0 : 2, outputPer1M: isFree ? 0 : 8, isFree,
    contextLength: 128_000, supportsTools: true, isChinese: false, quality: 0.5, speed: 0.5, keyState: "key", vendor: "acme", general: 40, coding: 40, confidence: 1,
    capabilitySource: "measured", isNew: false, expiresSoon: false, superseded: false, eligible: true, reasoning: false,
  };
}

interface Rig {
  readonly app: AppController;
  readonly open: ChoicePrompt<unknown>[];
  readonly pick: (value: unknown) => void;
}

async function rig(): Promise<Rig> {
  const project = await createTempProject();
  cleanup.push(project.cleanup);
  const gateway = await startEmbeddedGateway({ load: async () => ({ config: testConfig(), catalog: testCatalog({ alpha: "http://127.0.0.1:9/v1", beta: "http://127.0.0.1:9/v1" }), keys: keysFor("ALPHA_API_KEY", "BETA_API_KEY") }), usagePath: false });
  cleanup.push(gateway.close);
  const line = createLineScreen(new PassThrough(), new Writable({ write(_chunk: Buffer, _encoding, done) { done(); } }));
  const open: ChoicePrompt<unknown>[] = [];
  const waiting: Array<(value?: unknown) => void> = [];
  const screen: Screen = {
    ...line,
    choose<T>(prompt: ChoicePrompt<T>): Promise<T> {
      open.push(prompt as ChoicePrompt<unknown>);
      return new Promise<T>((resolve) => { waiting.push((value) => resolve(value === undefined ? prompt.cancelValue : value as T)); });
    },
    cancelPrompt() { waiting.pop()?.(); },
  };
  const app = new AppController({ gateway, screen, root: project.root, displayRoot: project.root, chatOnly: false, subfolder: false, state: STATE, model: "alpha/alpha-coder" });
  const models = [live("beta/beta-free", true), live("beta/beta-paid", false)];
  app.discoverModels = async () => models;
  cleanup.push(async () => { app.session?.close(); await app.writer?.release(); });
  await app.open();
  return { app, open, pick: (value) => waiting.pop()?.(value) };
}

const until = async (check: () => boolean): Promise<void> => {
  for (let i = 0; i < 400 && !check(); i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
  expect(check()).toBe(true);
};

describe("the TUI's model switch is service.setModel", () => {
  it("chooseModel calls service.setModel as TUI_CLIENT and pins the model to the project", async () => {
    const { app } = await rig();
    const setModel = vi.spyOn(app.service, "setModel");
    await app.chooseModel("beta/beta-paid");
    expect(setModel).toHaveBeenCalledWith("beta/beta-paid", TUI_CLIENT, {});
    expect(app.session.model()).toBe("beta/beta-paid");
    expect(app.state.projectModels[app.root]).toBe("beta/beta-paid");
    await app.chooseModel("beta/beta-free", { pin: false });
    expect(app.state.projectModels[app.root]).toBeUndefined();
  });
});

describe("a web client's switch on the same controller", () => {
  it("a free model applies at once", async () => {
    const { app } = await rig();
    await expect(app.service.setModel("beta/beta-free", WEB)).resolves.toEqual({ status: "applied" });
    expect(app.session.model()).toBe("beta/beta-free");
  });

  it("a paid model waits for consent/paid-model, which the TUI draws; Activar switches", async () => {
    const { app, open, pick } = await rig();
    const result = await app.service.setModel("beta/beta-paid", WEB);
    expect(result).toMatchObject({ status: "awaiting-consent" });
    expect(app.session.model()).toBe("alpha/alpha-coder");
    await until(() => open.length === 1);
    expect(JSON.stringify(open[0]?.title)).toContain("beta-paid");
    pick("activate");
    // The session switches first, then the pin is written: wait for both, or cleanup races the state write.
    await until(() => app.session.model() === "beta/beta-paid" && app.state.projectModels[app.root] === "beta/beta-paid");
    expect(app.service.pending()).toEqual([]);
  });
});
