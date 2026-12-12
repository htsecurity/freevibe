/**
 * The TUI as the service's client #1 (web spec §1.6, S3 part 1): a real AppController on a mock upstream.
 * A command with a zero-width or bidi character reaches the TUI's own view raw: the card says DANGEROUS
 * and offers no session option, and the redacted `prompt-open` frame a remote client would get says the
 * same. While the TUI card is open, a forged session answer from another client is refused by the
 * broker; the TUI's own answer decides, and nothing runs.
 */
import { PassThrough, Writable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startEmbeddedGateway } from "../src/agent/gateway/embedded.js";
import type { SeqEvent } from "../src/agent/service/service-event.js";
import type { AppState } from "../src/app/app-state.js";
import { AppController } from "../src/app/controller.js";
import { setLang } from "../src/lib/lang.js";
import { markProject } from "../src/lib/project-presence.js";
import { sharedWrites } from "../src/lib/write-epoch.js";
import { stripTerminal } from "../src/lib/sanitize.js";
import { createLineScreen } from "../src/tui/line-screen.js";
import type { ChoicePrompt, Screen } from "../src/tui/screen.js";
import { chatJson, keysFor, replyJson, startMockUpstream, testCatalog, testConfig } from "./helpers/fixtures.js";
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
});

type Body = { readonly messages: readonly { readonly role: string }[] };

function runCommand(command: string): (body: Body) => Record<string, unknown> {
  return (body) => body.messages.some(({ role }) => role === "tool")
    ? chatJson("listo")
    : { ...chatJson(""), choices: [{ index: 0, finish_reason: "tool_calls", message: { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "run_command", arguments: JSON.stringify({ command }) } }] } }] };
}

const STATE: AppState = {
  trustedFolders: {}, privacyAck: true, projectModels: {}, mode: "ask", ui: "plain", thinking: false, tierPreference: "balanced",
  effort: "medium", autoAdvisor: false, autoSubtasks: false, modelTeam: true, sandboxNetwork: "online", roleModels: {}, spanishOffered: false,
};

describe("a dangerous command through the service path", () => {
  for (const command of ["touch made​.txt", "touch ‮made.txt"]) {
    it(`shows PELIGROSO with no session option in the TUI and on the wire: ${JSON.stringify(command)}`, async () => {
      const project = await createTempProject();
      cleanup.push(project.cleanup);
      const upstream = await startMockUpstream(({ body }, res) => { replyJson(res, 200, runCommand(command)(body as Body)); });
      cleanup.push(upstream.close);
      const gateway = await startEmbeddedGateway({ load: async () => ({ config: testConfig(), catalog: testCatalog({ alpha: upstream.url, beta: "http://127.0.0.1:9/v1" }), keys: keysFor("ALPHA_API_KEY") }), usagePath: false });
      cleanup.push(gateway.close);
      const shown: { title: string; values: readonly unknown[]; forged: unknown }[] = [];
      const line = createLineScreen(new PassThrough(), new Writable({ write(_chunk: Buffer, _encoding, done) { done(); } }));
      const screen: Screen = {
        ...line,
        async choose<T>(prompt: ChoicePrompt<T>): Promise<T> {
          const open = app.service.pending()[0];
          const forged = open === undefined ? undefined : app.service.answer(open.id, { value: "allow-session" }, { id: "tab", kind: "web" });
          shown.push({ title: stripTerminal(prompt.title), values: prompt.options.map((option) => option.value), forged });
          return prompt.cancelValue;
        },
      };
      const app = new AppController({ gateway, screen, root: project.root, displayRoot: project.root, chatOnly: false, subfolder: false, state: STATE, model: "alpha/alpha-coder" });
      app.discoverModels = async () => [];
      cleanup.push(async () => { app.session?.close(); await app.writer?.release(); });
      const frames: SeqEvent[] = [];
      app.service.subscribe((frame) => frames.push(frame));
      await app.open();
      await app.turn("crea el archivo");
      expect(shown).toHaveLength(1);
      expect(shown[0]?.title).toContain("PELIGROSO");
      expect(shown[0]?.values).not.toContain("allow-session");
      expect(shown[0]?.forged).toEqual({ ok: false, status: 422, code: "not-offered" });
      const wire = frames.flatMap((frame) => (frame.e.type === "prompt-open" ? [frame.e.prompt] : []));
      expect(wire).toHaveLength(1);
      expect(wire[0]?.card.tone).toBe("danger");
      expect(wire[0]?.card.title.es).toContain("PELIGROSO");
      expect(wire[0]?.card.options.map((option) => option.value)).not.toContain("allow-session");
      expect(frames.some((frame) => frame.e.type === "prompt-closed" && frame.e.value === "deny")).toBe(true);
      expect(app.service.pending()).toEqual([]);
    });
  }
});

describe("Auto on the host while another agent works on the folder (F4, named TUI change)", () => {
  it("npm test asks with the dirty card, names the other agent, and offers no option 3", async () => {
    const project = await createTempProject({ "package.json": JSON.stringify({ scripts: { test: "vitest run" } }) });
    cleanup.push(project.cleanup);
    const other = await markProject(project.root, "web");
    cleanup.push(other.release);
    const upstream = await startMockUpstream(({ body }, res) => { replyJson(res, 200, runCommand("npm test")(body as Body)); });
    cleanup.push(upstream.close);
    const gateway = await startEmbeddedGateway({ load: async () => ({ config: testConfig(), catalog: testCatalog({ alpha: upstream.url, beta: "http://127.0.0.1:9/v1" }), keys: keysFor("ALPHA_API_KEY") }), usagePath: false });
    cleanup.push(gateway.close);
    let written = "";
    const shown: { values: readonly unknown[] }[] = [];
    const line = createLineScreen(new PassThrough(), new Writable({ write(_chunk: Buffer, _encoding, done) { done(); } }));
    const screen: Screen = {
      ...line,
      async choose<T>(prompt: ChoicePrompt<T>): Promise<T> {
        shown.push({ values: prompt.options.map((option) => option.value) });
        written += JSON.stringify(prompt);
        return prompt.cancelValue;
      },
    };
    const mine = await markProject(project.root, "tui");
    cleanup.push(mine.release);
    const app = new AppController({
      gateway, screen, root: project.root, displayRoot: project.root, chatOnly: false, subfolder: false, state: { ...STATE, mode: "auto" }, model: "alpha/alpha-coder",
      sharedWrites: sharedWrites(project.root, mine.agentId, "tui"),
    });
    app.discoverModels = async () => [];
    cleanup.push(async () => { app.session?.close(); await app.writer?.release(); });
    await app.open();
    await app.turn("pasa los tests");
    expect(shown).toEqual([{ values: ["deny", "allow"] }]);
    expect(stripTerminal(written)).toContain("Otro agente de freevibe (web) está trabajando ahora en esta carpeta");
  });
});
