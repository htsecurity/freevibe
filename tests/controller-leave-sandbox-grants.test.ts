/**
 * S3-C1-03 / S3-C2-01 in the TUI (web spec §1.4 "ask clears grants", P44, P47; the lead's security-first
 * decision on the S3 amendment): a command grant given inside the sandbox covered a contained run, so
 * leaving the sandbox into Manual clears it, also when the session was already in Manual there. The
 * reviewer's probes (scratchpad S3close/review/probes r2/tui-r2 "TUI-GRANT", tui-head "HEAD T1/T2") as
 * assertions: the real AppController over a line screen, the sandbox open mocked with a fake minted executor.
 */
import { PassThrough, Writable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as Manager from "../src/agent/sandbox/manager.js";
import { startEmbeddedGateway } from "../src/agent/gateway/embedded.js";
import { classifyCommand } from "../src/agent/permissions/classify.js";
import { commandDecision } from "../src/agent/permissions/policy.js";
import type { AppState } from "../src/app/app-state.js";
import { AppController } from "../src/app/controller.js";
import { setLang } from "../src/lib/lang.js";
import { stripTerminal } from "../src/lib/sanitize.js";
import { createLineScreen } from "../src/tui/line-screen.js";
import type { InputResult, Screen } from "../src/tui/screen.js";
import type { FakeSandboxOpener } from "./helpers/fake-sandbox-open.js";
import { chatJson, keysFor, replyJson, startMockUpstream, testCatalog, testConfig } from "./helpers/fixtures.js";
import { createTempProject } from "./helpers/temp-project.js";

const sandbox = vi.hoisted(() => ({ opener: undefined as FakeSandboxOpener | undefined }));

vi.mock("../src/agent/sandbox/manager.js", async (importOriginal) => {
  const original = await importOriginal<typeof Manager>();
  const { fakeSandboxOpener } = await import("./helpers/fake-sandbox-open.js");
  sandbox.opener = fakeSandboxOpener();
  const opener = sandbox.opener;
  return { ...original, openPersistentSandbox: (options: { readonly projectRoot: string }) => opener.open(options) };
});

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
  await sandbox.opener?.cleanup();
  setLang("en");
});

const CLEARED = "Permisos de comandos de la sesión borrados";

function appState(mode: AppState["mode"]): AppState {
  return {
    trustedFolders: {}, privacyAck: true, projectModels: {}, mode, ui: "plain", thinking: false, tierPreference: "balanced",
    effort: "medium", autoAdvisor: false, autoSubtasks: false, modelTeam: true, sandboxNetwork: "offline", roleModels: {}, spanishOffered: false,
  };
}

async function tui(saved: AppState["mode"]) {
  const project = await createTempProject({ "package.json": "{}" });
  cleanup.push(project.cleanup);
  const upstream = await startMockUpstream((_request, res) => { replyJson(res, 200, chatJson("hola")); });
  cleanup.push(upstream.close);
  const gateway = await startEmbeddedGateway({ load: async () => ({ config: testConfig(), catalog: testCatalog({ alpha: upstream.url, beta: "http://127.0.0.1:9/v1" }), keys: keysFor("ALPHA_API_KEY") }), usagePath: false });
  cleanup.push(gateway.close);
  let written = "";
  const line = createLineScreen(new PassThrough(), new Writable({ write(chunk: Buffer, _encoding, done) { written += chunk.toString(); done(); } }));
  let script: readonly string[] = [];
  const screen: Screen = {
    ...line,
    async readInput(): Promise<InputResult> {
      const [step, ...rest] = script;
      script = rest;
      return step === undefined ? { kind: "exit" } : { kind: "submit", text: step };
    },
  };
  const app = new AppController({
    gateway, screen, root: project.root, displayRoot: project.root, chatOnly: false, subfolder: false, state: appState(saved), model: "alpha/alpha-coder", sandbox: true,
  });
  app.discoverModels = async () => [];
  cleanup.push(async () => { await app.close(); });
  const output = (): string => stripTerminal(written).replace(/\s+/gu, " ");
  return { app, cleared: () => output().split(CLEARED).length - 1, run: async (steps: readonly string[]) => { script = steps; await app.run(); } };
}

/** The host's decision for `npm test` with the session's grants and with none. */
function hostDecisions(app: AppController) {
  const session = app.session;
  const executor = session.executor;
  const context = { root: executor.root, signal: new AbortController().signal, mode: session.mode(), outBudgetChars: 1000, redactor: session.redactor, executor } as never;
  const classification = classifyCommand("npm test", { shell: "bash", root: executor.root });
  return {
    withGrants: commandDecision({ context, command: "npm test", classification, grants: session.grants, projectChanged: false }).kind,
    without: commandDecision({ context, command: "npm test", classification, grants: { has: () => false }, projectChanged: false }).kind,
  };
}

describe("leaving the sandbox into Manual clears the command grants given inside it (S3-C1-03)", () => {
  it("Manual chosen in the sandbox, a grant given there, /sandbox exit: no grant reaches the host, and one line says so", async () => {
    const t = await tui("ask");
    await t.run(["/modo manual"]);
    expect(t.app.session.mode()).toBe("ask");
    t.app.session.grants.add("npm test");
    const before = t.cleared();
    await t.app.exitSandbox();
    expect(t.app.session.executor.kind).toBe("host");
    expect(t.app.session.mode()).toBe("ask");
    expect(t.app.session.grants.list()).toEqual([]);
    expect(t.cleared() - before).toBe(1);
    const decisions = hostDecisions(t.app);
    expect(decisions.withGrants).toBe(decisions.without);
    expect(decisions.withGrants).not.toBe("run");
  });

  it("the sandbox's own auto-edit back to a saved Manual clears them too", async () => {
    const t = await tui("ask");
    await t.run([]);
    expect(t.app.session.mode()).toBe("auto-edit");
    t.app.session.grants.add("npm test");
    await t.app.exitSandbox();
    expect(t.app.session.mode()).toBe("ask");
    expect(t.app.session.grants.list()).toEqual([]);
  });

  it("a host mode that is not Manual keeps them (saved Auto-edit chosen in the sandbox)", async () => {
    const t = await tui("ask");
    await t.run(["/modo editar"]);
    t.app.session.grants.add("npm test");
    await t.app.exitSandbox();
    expect(t.app.session.mode()).toBe("auto-edit");
    expect(t.app.session.grants.list()).toEqual(["npm test"]);
  });
});
