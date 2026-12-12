/**
 * Task 9: each warning once. A real AppController on a mock upstream runs two turns that each ask to run a
 * command on the host: the plain sandbox line shows once, before the first command approval, and the data
 * warning of a provider that may keep what it is sent shows on the first turn only. Neither is in the
 * welcome (the footer's own tests, words-first-screens, show it has no privacy token).
 */
import { PassThrough, Writable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startEmbeddedGateway } from "../src/agent/gateway/embedded.js";
import type { AppState } from "../src/app/app-state.js";
import { AppController } from "../src/app/controller.js";
import { catalogSchema } from "../src/catalog/schema.js";
import { setLang } from "../src/lib/lang.js";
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

/** Asks to run `touch n.txt` once per turn, then answers. */
function commandEachTurn(body: Body): Record<string, unknown> {
  const last = body.messages.at(-1);
  if (last?.role === "tool") return chatJson("listo");
  const turn = body.messages.filter(({ role }) => role === "user").length;
  return { ...chatJson(""), choices: [{ index: 0, finish_reason: "tool_calls", message: { role: "assistant", content: null, tool_calls: [{ id: `c${turn}`, type: "function", function: { name: "run_command", arguments: JSON.stringify({ command: `touch ${turn}.txt` }) } }] } }] };
}

const STATE: AppState = {
  trustedFolders: {}, privacyAck: true, projectModels: {}, mode: "ask", ui: "plain", thinking: false, tierPreference: "balanced",
  effort: "medium", autoAdvisor: false, autoSubtasks: false, modelTeam: false, sandboxNetwork: "online", roleModels: {}, spanishOffered: false,
};

const SANDBOX_LINE = /Para aislarlos, usa \/sandbox/u;
const DATA_WARNING = /puede guardar o entrenar con tus mensajes/u;

describe("warnings once per session", () => {
  it("the sandbox line and the data warning each show once in two turns, the sandbox line before the first approval", async () => {
    const project = await createTempProject();
    cleanup.push(project.cleanup);
    const upstream = await startMockUpstream(({ body }, res) => { replyJson(res, 200, commandEachTurn(body as Body)); });
    cleanup.push(upstream.close);
    // alpha keeps what it is sent (as Kilo's free models may), under its catalog name.
    const base = testCatalog({ alpha: upstream.url, beta: "http://127.0.0.1:9/v1" });
    const catalog = catalogSchema.parse({
      ...base,
      providers: base.providers.map((item) => (item.id === "alpha" ? { ...item, name: "Alfa", privacy: { ...item.privacy, trainsOnFreeTier: "yes" } } : item)),
    });
    const gateway = await startEmbeddedGateway({ load: async () => ({ config: testConfig(), catalog, keys: keysFor("ALPHA_API_KEY") }), usagePath: false });
    cleanup.push(gateway.close);
    let written = "";
    const line = createLineScreen(new PassThrough(), new Writable({ write(chunk: Buffer, _encoding, done) { written += chunk.toString(); done(); } }));
    let cards = 0;
    const screen: Screen = {
      ...line,
      async choose<T>(prompt: ChoicePrompt<T>): Promise<T> {
        cards += 1;
        written += `\n<<CARD ${cards}>>\n`;
        return prompt.cancelValue;
      },
    };
    const app = new AppController({ gateway, screen, root: project.root, displayRoot: project.root, chatOnly: false, subfolder: false, state: STATE, model: "alpha/alpha-coder" });
    app.discoverModels = async () => [];
    cleanup.push(async () => { app.session?.close(); await app.writer?.release(); });
    await app.open();
    const welcome = stripTerminal(written);
    expect(welcome).not.toMatch(SANDBOX_LINE);
    expect(welcome).not.toMatch(/Más seguro: \/sandbox/u);
    expect(welcome).not.toMatch(DATA_WARNING);
    await app.turn("crea un archivo");
    await app.turn("crea otro archivo");
    const output = stripTerminal(written);
    expect(cards).toBe(2);
    const lines = output.split("\n");
    expect(lines.filter((l) => SANDBOX_LINE.test(l))).toHaveLength(1);
    expect(output.search(SANDBOX_LINE)).toBeLessThan(output.indexOf("<<CARD 1>>"));
    expect(output.search(SANDBOX_LINE)).toBeGreaterThan(welcome.length - 1);
    expect(lines.filter((l) => DATA_WARNING.test(l))).toHaveLength(1);
    expect(output).toContain("Alfa puede guardar o entrenar con tus mensajes");
  });
});
