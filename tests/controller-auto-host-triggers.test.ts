/**
 * The Auto notice from all five triggers, each through its real entry point (web spec §0.2, P55, §3.4
 * T-PEND-3 for the TUI; S3 unit "Auto outside the sandbox emits the notice from all five triggers"):
 * /modo, /ajustes mode, a saved default or `--mode auto` at startup, and leaving the sandbox into Auto;
 * Shift+Tab in the input box cycles only the three basic modes, so it never reaches Auto (2026-12-11 simple
 * models UI). Inside the sandbox none of them prints it. And the Full consent (S3 unit
 * "setMode full needs consent on the host and not in the sandbox"): /modo completo asks on the host and
 * not in the sandbox, and no other entry point (/ajustes, Shift+Tab, a saved mode, leaving the sandbox)
 * reaches Full at all. These rules still live in AppController and commands/mode.ts (S3 part 3
 * decision); the web's setMode/cycleMode take them in S6. Scripted input screen over a line screen,
 * mock upstream, the sandbox open mocked with a fake minted executor.
 */
import { PassThrough, Writable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as Manager from "../src/agent/sandbox/manager.js";
import { startEmbeddedGateway } from "../src/agent/gateway/embedded.js";
import type { AppState } from "../src/app/app-state.js";
import { runSlash } from "../src/app/commands/index.js";
import { AppController } from "../src/app/controller.js";
import { setLang } from "../src/lib/lang.js";
import { stripTerminal } from "../src/lib/sanitize.js";
import { createLineScreen } from "../src/tui/line-screen.js";
import type { InputOptions, InputResult, Screen } from "../src/tui/screen.js";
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

const NOTICE = "Auto fuera del sandbox: los tests y builds se ejecutan sin preguntar solo si la IA no ha escrito nada";
const FULL_TITLE = "¿Activar permisos completos durante esta sesión?";

function appState(mode: AppState["mode"]): AppState {
  return {
    trustedFolders: {}, privacyAck: true, projectModels: {}, mode, ui: "plain", thinking: false, tierPreference: "balanced",
    effort: "medium", autoAdvisor: false, autoSubtasks: false, modelTeam: true, sandboxNetwork: "offline", roleModels: {}, spanishOffered: false,
  };
}

/** One input-box step: submit a line, press Shift+Tab `n` times then submit nothing, or answer a dialog. */
type Step = { readonly submit: string } | { readonly shiftTab: number };

interface Tui {
  readonly app: AppController;
  readonly output: () => string;
  readonly notices: () => number;
  /** Runs the TUI's loop over `steps`, then exits. */
  readonly run: (steps: readonly Step[]) => Promise<void>;
  /** Lines the line screen reads (dialog answers), fed before the loop. */
  readonly answer: (line: string) => void;
}

async function tui(options: { readonly saved?: AppState["mode"]; readonly flag?: AppState["mode"]; readonly sandbox?: boolean } = {}): Promise<Tui> {
  const project = await createTempProject({ "package.json": "{}" });
  cleanup.push(project.cleanup);
  const upstream = await startMockUpstream((_request, res) => { replyJson(res, 200, chatJson("hola")); });
  cleanup.push(upstream.close);
  const gateway = await startEmbeddedGateway({ load: async () => ({ config: testConfig(), catalog: testCatalog({ alpha: upstream.url, beta: "http://127.0.0.1:9/v1" }), keys: keysFor("ALPHA_API_KEY") }), usagePath: false });
  cleanup.push(gateway.close);
  let written = "";
  const input = new PassThrough();
  const line = createLineScreen(input, new Writable({ write(chunk: Buffer, _encoding, done) { written += chunk.toString(); done(); } }));
  let script: readonly Step[] = [];
  const screen: Screen = {
    ...line,
    async readInput(inputOptions: InputOptions): Promise<InputResult> {
      const [step, ...rest] = script;
      script = rest;
      if (step === undefined) return { kind: "exit" };
      if ("submit" in step) return { kind: "submit", text: step.submit };
      for (let press = 0; press < step.shiftTab; press += 1) inputOptions.onShiftTab?.();
      return { kind: "submit", text: "" };
    },
  };
  const app = new AppController({
    gateway, screen, root: project.root, displayRoot: project.root, chatOnly: false, subfolder: false, state: appState(options.saved ?? "ask"), model: "alpha/alpha-coder",
    ...(options.flag ? { mode: options.flag } : {}), ...(options.sandbox === true ? { sandbox: true } : {}),
  });
  app.discoverModels = async () => [];
  cleanup.push(async () => { await app.close(); });
  const output = (): string => stripTerminal(written).replace(/\s+/gu, " ");
  return {
    app,
    output,
    notices: () => output().split(NOTICE).length - 1,
    run: async (steps) => { script = steps; await app.run(); },
    answer: (text) => { input.write(`${text}\n`); },
  };
}

describe("the Auto notice outside the sandbox, from each of the five triggers", () => {
  it("1. /modo auto", async () => {
    const t = await tui();
    await t.run([{ submit: "/modo auto" }]);
    expect(t.app.session.mode()).toBe("auto");
    expect(t.notices()).toBe(1);
  });

  it("2. /ajustes mode auto", async () => {
    const t = await tui();
    await t.run([{ submit: "/ajustes mode auto" }]);
    expect(t.app.session.mode()).toBe("auto");
    expect(t.notices()).toBe(1);
  });

  it("3. Shift+Tab in the input box no longer reaches Auto (ask → editar sin preguntar → solo planear → preguntar), so it never prints it", async () => {
    const t = await tui();
    await t.run([{ shiftTab: 1 }, { shiftTab: 1 }]);
    expect(t.app.session.mode()).toBe("plan");
    await t.run([{ shiftTab: 1 }]);
    expect(t.app.session.mode()).toBe("ask");
    expect(t.notices()).toBe(0);
  });

  it.each([
    ["a saved default", { saved: "auto" as const }],
    ["--mode auto", { flag: "auto" as const }],
  ])("4. at startup with %s", async (_name, options) => {
    const t = await tui(options);
    await t.run([]);
    expect(t.app.session.mode()).toBe("auto");
    expect(t.notices()).toBe(1);
  });

  it("5. leaving the sandbox into Auto (and none of the triggers prints it inside the sandbox)", async () => {
    const t = await tui({ sandbox: true });
    await t.run([{ shiftTab: 3 }, { submit: "/modo auto" }, { submit: "/ajustes mode auto" }]);
    expect(t.app.sandboxSession).toBeDefined();
    expect(t.app.session.mode()).toBe("auto");
    expect(t.notices()).toBe(0);
    await t.app.exitSandbox();
    expect(t.app.session.mode()).toBe("auto");
    expect(t.notices()).toBe(1);
  });
});

describe("Full needs its consent on the host, not in the sandbox, and only /modo reaches it", () => {
  it("/modo completo on the host asks (Cancelar preselected); Enter keeps the mode", async () => {
    const t = await tui();
    t.answer("");
    await t.run([{ submit: "/modo completo" }]);
    expect(t.output()).toContain(FULL_TITLE);
    expect(t.app.session.mode()).toBe("ask");
  });

  it("/modo completo in the sandbox switches without the consent", async () => {
    const t = await tui({ sandbox: true });
    await t.run([{ submit: "/modo completo" }]);
    expect(t.output()).not.toContain(FULL_TITLE);
    expect(t.app.session.mode()).toBe("full");
  });

  it("/ajustes mode completo, Shift+Tab and leaving the sandbox never reach Full", async () => {
    const t = await tui();
    await t.run([{ submit: "/ajustes mode completo" }, { shiftTab: 1 }, { shiftTab: 1 }, { shiftTab: 1 }]);
    expect(t.app.session.mode()).toBe("ask");
    expect(await t.app.enterSandbox()).toBe(true);
    await runSlash(t.app, "/modo", "completo");
    expect(t.app.session.mode()).toBe("full");
    await t.app.exitSandbox();
    expect(t.app.session.mode()).toBe("ask");
  });
});

describe("Manual clears the session's command grants through the service (S3-R2-03)", () => {
  const CLEARED = "Permisos de comandos de la sesión borrados: cada comando vuelve a preguntar.";

  it("/modo manual: the transcript is unchanged (the Modo line, then the cleared line once)", async () => {
    const t = await tui({ saved: "auto" });
    await t.app.open();
    t.app.session.grants.add("npm test");
    await t.run([{ submit: "/modo manual" }]);
    expect(t.app.session.grants.list()).toEqual([]);
    const out = t.output();
    expect(out.split(CLEARED).length - 1).toBe(1);
    expect(out.indexOf("Modo: Preguntar")).toBeGreaterThan(-1);
    expect(out.indexOf("Modo: Preguntar")).toBeLessThan(out.indexOf(CLEARED));
  });

  it("Shift+Tab into Manual and /ajustes mode manual clear them too and say so (named TUI change)", async () => {
    const t = await tui({ saved: "plan" });
    await t.app.open();
    t.app.session.grants.add("npm test");
    await t.run([{ shiftTab: 1 }]);
    expect(t.app.session.mode()).toBe("ask");
    expect(t.app.session.grants.list()).toEqual([]);
    expect(t.output()).toContain(CLEARED);
    t.app.session.grants.add("make");
    await runSlash(t.app, "/ajustes", "mode manual");
    expect(t.app.session.grants.list()).toEqual([]);
    expect(t.output().split(CLEARED).length - 1).toBe(2);
  });
});

describe("leaving the sandbox goes through the service's mode rules (S3 amendment, R1-01 residual)", () => {
  const CLEARED = "Permisos de comandos de la sesión borrados: cada comando vuelve a preguntar.";

  it("Full in the sandbox → Manual on the host clears the command grants and says so once (named TUI change)", async () => {
    const t = await tui({ sandbox: true });
    await t.run([{ submit: "/modo completo" }]);
    expect(t.app.session.mode()).toBe("full");
    t.app.session.grants.add("npm test");
    await t.app.exitSandbox();
    expect(t.app.session.mode()).toBe("ask");
    expect(t.app.session.grants.list()).toEqual([]);
    expect(t.output().split(CLEARED).length - 1).toBe(1);
  });

  it("the sandbox's own auto-edit (--sandbox) back to the default saved Manual clears the command grants and says so once (named TUI change, S3-C1-03)", async () => {
    const t = await tui({ sandbox: true });
    await t.run([]);
    expect(t.app.session.mode()).toBe("auto-edit");
    t.app.session.grants.add("npm test");
    const before = t.output().split(CLEARED).length - 1;
    await t.app.exitSandbox();
    expect(t.app.session.mode()).toBe("ask");
    expect(t.app.session.grants.list()).toEqual([]);
    expect(t.output().split(CLEARED).length - 1 - before).toBe(1);
  });

  it("Full in the sandbox still drops to Manual when the service is already closed (the TUI closing), and no session is opened (S3-C1-04)", async () => {
    const t = await tui({ sandbox: true });
    await t.run([{ submit: "/modo completo" }]);
    expect(t.app.session.mode()).toBe("full");
    const before = t.app.session;
    await t.app.service.close();
    before.close();
    await t.app.exitSandbox();
    expect(t.app.session).toBe(before);
    expect(t.app.session.mode()).toBe("ask");
  });

  it("the sandbox's own auto-edit back to a saved Auto prints the Auto notice once", async () => {
    const t = await tui({ sandbox: true, saved: "auto" });
    await t.run([]);
    const before = t.notices();
    expect(t.app.session.mode()).toBe("auto-edit");
    await t.app.exitSandbox();
    expect(t.app.session.mode()).toBe("auto");
    expect(t.notices() - before).toBe(1);
  });
});
