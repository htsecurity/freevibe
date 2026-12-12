/**
 * The permission card's «lo pide:» line names the model that asked by its live display name, as the
 * status line does, not by its raw provider id. Drives AppController.permission on a line screen with a
 * mock upstream; no live discovery, no network.
 */
import { PassThrough, Writable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startEmbeddedGateway } from "../src/agent/gateway/embedded.js";
import type { PermissionRequest } from "../src/agent/types.js";
import type { AppState } from "../src/app/app-state.js";
import { AppController } from "../src/app/controller.js";
import { setLang } from "../src/lib/lang.js";
import { stripTerminal } from "../src/lib/sanitize.js";
import type { LiveModelInfo } from "../src/providers/live-catalog.js";
import { createLineScreen } from "../src/tui/line-screen.js";
import { commandRequest } from "./app-views-fixtures.js";
import { chatJson, keysFor, replyJson, startMockUpstream, testCatalog, testConfig } from "./helpers/fixtures.js";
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
  effort: "medium", autoAdvisor: false, autoSubtasks: false, modelTeam: true, sandboxNetwork: "online", roleModels: {}, spanishOffered: false,
};

const LIVE: LiveModelInfo = {
  ref: "alpha/alpha-coder", providerId: "alpha", providerName: "ALPHA", modelId: "alpha-coder", displayName: "Acme: Coder Supreme", inputPer1M: 0, outputPer1M: 0, isFree: true,
  contextLength: 200_000, supportsTools: true, isChinese: false, quality: 50, speed: 50, keyState: "key", vendor: "alpha", general: 50, coding: 50,
  confidence: 1, capabilitySource: "measured", isNew: false, expiresSoon: false, superseded: false, eligible: true, reasoning: true,
};

describe("the permission card's «lo pide:» line", () => {
  it("names the asking model by its live display name, not its raw id", async () => {
    const project = await createTempProject();
    cleanup.push(project.cleanup);
    const upstream = await startMockUpstream((_request, res) => { replyJson(res, 200, chatJson("hola")); });
    cleanup.push(upstream.close);
    const gateway = await startEmbeddedGateway({ load: async () => ({ config: testConfig(), catalog: testCatalog({ alpha: upstream.url, beta: "http://127.0.0.1:9/v1" }), keys: keysFor("ALPHA_API_KEY") }), usagePath: false });
    cleanup.push(gateway.close);
    let written = "";
    const input = new PassThrough();
    const screen = createLineScreen(input, new Writable({ write(chunk: Buffer, _encoding, done) { written += chunk.toString(); done(); } }));
    const app = new AppController({ gateway, screen, root: project.root, displayRoot: project.root, chatOnly: false, subfolder: false, state: STATE, model: "alpha/alpha-coder" });
    app.discoverModels = async () => [LIVE];
    cleanup.push(async () => { app.session?.close(); });
    await app.open();
    const request: PermissionRequest = { ...commandRequest("npm test"), requestedBy: { provider: "alpha", model: "alpha-coder", served: "alpha-coder" } } as PermissionRequest;
    const answer = app.permission(request);
    input.end();
    await answer;
    const text = stripTerminal(written);
    // The glyph the controller picks here: `›`, or `>` in line mode on win32 (CI).
    const prompt = escapeGlyph(lineGlyphs().prompt);
    // v0.6.0: the provider by its catalog name (ALPHA here, Kilo for kilo), never its id.
    expect(text).toMatch(new RegExp(`lo pide: ALPHA ${prompt} Coder Supreme`, "u"));
    expect(text).not.toMatch(new RegExp(`lo pide: alpha ${prompt}`, "u"));
  });
});
