/**
 * The TUI draws any consent or confirm prompt it has no own view for from its CardSpec (web spec §1.6
 * cardPrompt): a Full consent another client asked for shows the Full card with Cancel preselected, and
 * the TUI's answer decides through the broker (S3-R1-01).
 */
import { PassThrough, Writable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startEmbeddedGateway } from "../src/agent/gateway/embedded.js";
import { fullModeCard } from "../src/agent/service/cards.js";
import type { AppState } from "../src/app/app-state.js";
import { AppController } from "../src/app/controller.js";
import { cardPrompt } from "../src/app/views/card-prompt.js";
import { setLang } from "../src/lib/lang.js";
import { stripTerminal } from "../src/lib/sanitize.js";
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

describe("cardPrompt", () => {
  it("draws the card's words, preselects its default and returns its cancel value on Esc", () => {
    const prompt = cardPrompt(fullModeCard());
    expect(stripTerminal(prompt.title)).toBe("¿Activar permisos completos durante esta sesión?");
    expect(prompt.options.map((option) => option.value)).toEqual(["yes", "cancel"]);
    expect(prompt.options[prompt.initialIndex]?.value).toBe("cancel");
    expect(prompt.cancelValue).toBe("cancel");
    expect(prompt.bodyWrap).toBe("words");
    expect(prompt.body.length).toBe(fullModeCard().body.length);
  });
});

describe("a consent another client asked for, in the TUI", () => {
  for (const [answer, expected] of [["yes", "full"], ["cancel", "ask"]] as const) {
    it(`Full on the host: the TUI shows the Full card; "${answer}" leaves the mode ${expected}`, async () => {
      const project = await createTempProject();
      cleanup.push(project.cleanup);
      const gateway = await startEmbeddedGateway({ load: async () => ({ config: testConfig(), catalog: testCatalog({ alpha: "http://127.0.0.1:9/v1", beta: "http://127.0.0.1:9/v1" }), keys: keysFor("ALPHA_API_KEY") }), usagePath: false });
      cleanup.push(gateway.close);
      const shown: ChoicePrompt<unknown>[] = [];
      const line = createLineScreen(new PassThrough(), new Writable({ write(_chunk: Buffer, _encoding, done) { done(); } }));
      const screen: Screen = {
        ...line,
        async choose<T>(prompt: ChoicePrompt<T>): Promise<T> {
          shown.push(prompt as ChoicePrompt<unknown>);
          return answer as T;
        },
      };
      const app = new AppController({ gateway, screen, root: project.root, displayRoot: project.root, chatOnly: false, subfolder: false, state: STATE, model: "alpha/alpha-coder" });
      app.discoverModels = async () => [];
      cleanup.push(async () => { app.session?.close(); await app.writer?.release(); });
      await app.open();
      const result = await app.service.setMode("full", { id: "tab", kind: "web" });
      expect(result.status).toBe("awaiting-consent");
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(shown).toHaveLength(1);
      expect(stripTerminal(shown[0]?.title ?? "")).toBe("¿Activar permisos completos durante esta sesión?");
      expect(app.session.mode()).toBe(expected);
      expect(app.service.pending()).toEqual([]);
    });
  }
});
