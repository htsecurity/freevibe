/**
 * The TUI's session start coder (S7-R3-01, S7-R3-04): with no live price, a paid-tier catalog coder never
 * starts a TUI session without a cap, and /roles names the coder the session actually starts on, so the
 * status bar and the roles list agree (as the web Roles page does). Closed ports, no network.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startEmbeddedGateway } from "../src/agent/gateway/embedded.js";
import { readAppState } from "../src/app/app-state.js";
import { rolesCommand } from "../src/app/commands/roles.js";
import { AppController } from "../src/app/controller.js";
import type { Catalog } from "../src/catalog/schema.js";
import { setLang } from "../src/lib/lang.js";
import type { LiveModelInfo } from "../src/providers/live-catalog.js";
import type { ChoicePrompt, Screen } from "../src/tui/screen.js";
import { plain } from "./app-views-fixtures.js";
import { keysFor, testCatalog, testConfig } from "./helpers/fixtures.js";
import { FREE, PAID } from "./helpers/s7-api.js";
import { createTempProject } from "./helpers/temp-project.js";

const CLOSED = "http://127.0.0.1:9/v1";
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

/** A screen whose pickers record what they offer and answer "back". */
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

function paidAlphaCatalog(): Catalog {
  const base = testCatalog({ alpha: CLOSED, beta: CLOSED });
  return { ...base, providers: base.providers.map((p) => (p.id === "alpha" ? { ...p, tier: "paid" as const, billing: "possible" as const } : p)) };
}

async function openController(catalog: Catalog, keys: readonly string[], live: readonly LiveModelInfo[]): Promise<{ controller: AppController; prompts: ChoicePrompt<unknown>[] }> {
  const project = await createTempProject({ "a.ts": "x\n" });
  cleanup.push(project.cleanup);
  const gateway = await startEmbeddedGateway({ load: async () => ({ config: testConfig(), catalog, keys: keysFor(...keys) }), usagePath: false });
  cleanup.push(gateway.close);
  const prompts: ChoicePrompt<unknown>[] = [];
  const controller = new AppController({ gateway, screen: recordingScreen(prompts), root: project.root, displayRoot: "~/p", chatOnly: false, subfolder: false, state: { ...(await readAppState()), modelTeam: true } });
  controller.discoverModels = async () => {
    controller.liveModels = live;
    return controller.liveModels;
  };
  await controller.open();
  cleanup.push(async () => { controller.session.close(); });
  return { controller, prompts };
}

/** The /roles list's coder row, as the TUI shows it (the model's short display name first). */
async function coderRow(controller: AppController, prompts: ChoicePrompt<unknown>[]): Promise<string> {
  await rolesCommand(controller, "");
  const row = prompts.at(-1)?.options.find((option) => option.value === "coder");
  return row?.detail === undefined ? "" : plain([row.detail]).join("");
}

describe("TUI start coder (S7-R3-01, S7-R3-04)", () => {
  it("no live data, a paid-tier catalog coder and a free-tier one keyed: the session starts on the free one, and /roles names it", async () => {
    const { controller, prompts } = await openController(paidAlphaCatalog(), ["ALPHA_API_KEY", "BETA_API_KEY"], []);
    expect(controller.roleAssignments().coder).toBe("alpha/alpha-coder");
    expect(controller.session.model()).toBe("beta/beta-coder");
    expect(controller.startCoder()).toBe(controller.session.model());
    const row = await coderRow(controller, prompts);
    expect(row).toMatch(/^Beta Coder · /u);
    expect(row).toContain("auto (gratis sin tope)");
  });

  it("a paid live coder without a cap: the session and the /roles coder row agree on the free coder", async () => {
    const { controller, prompts } = await openController(testCatalog({ alpha: CLOSED, beta: CLOSED }), ["ALPHA_API_KEY"], [FREE, PAID]);
    expect(controller.roleAssignments().coder).toBe(PAID.ref);
    expect(controller.session.model()).toBe(FREE.ref);
    const row = await coderRow(controller, prompts);
    expect(row).toMatch(/^Alpha Coder · gratis · auto \(gratis sin tope\)$/u);
  });
});
