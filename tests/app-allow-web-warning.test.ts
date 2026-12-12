/**
 * `freevibe -p … --allow-web` prints one warning line on stderr before the run; the host-list form and
 * no flag print none. runApp stops right after (the embedded gateway is mocked to throw), so no model,
 * gateway or network is involved. Each test has its own FREEVIBE_HOME: the app marks the (mocked) project
 * folder as open there before it stops, and that marker must not land in the shared test home.
 */
import type * as AppStateModule from "../src/app/app-state.js";
import type * as Embedded from "../src/agent/gateway/embedded.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLang } from "../src/lib/lang.js";

const ROOT = "/tmp/fv-allow-web-project";

vi.mock("../src/app/trust.js", async (original) => ({
  ...await original<object>(),
  inspectFolder: async () => ({ root: ROOT, kind: "normal", subfolder: false }),
}));
vi.mock("../src/app/app-state.js", async (original) => {
  const real = await original<typeof AppStateModule>();
  return {
    ...real,
    readAppState: async () => ({
      trustedFolders: { [ROOT]: true }, privacyAck: true, projectModels: {}, mode: "ask", ui: "plain", thinking: false, tierPreference: "balanced",
      effort: "medium", autoAdvisor: false, autoSubtasks: false, modelTeam: true, sandboxNetwork: "online", roleModels: {}, spanishOffered: false,
    }),
  };
});
vi.mock("../src/agent/gateway/embedded.js", async (original) => ({
  ...await original<typeof Embedded>(),
  startEmbeddedGateway: async () => { throw new Error("stop before the gateway"); },
}));

import { runApp } from "../src/app/main.js";

let stderr: ReturnType<typeof vi.spyOn>;
let home: string;
const outerHome = process.env.FREEVIBE_HOME;
beforeEach(() => {
  setLang("en");
  home = mkdtempSync(join(tmpdir(), "fv-allow-web-home-"));
  process.env.FREEVIBE_HOME = home;
  stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
});
afterEach(() => {
  stderr.mockRestore();
  if (outerHome === undefined) delete process.env.FREEVIBE_HOME;
  else process.env.FREEVIBE_HOME = outerHome;
  rmSync(home, { recursive: true, force: true });
});

const written = (): string => stderr.mock.calls.map((call: readonly unknown[]) => String(call[0])).join("");
const WARNING = "--allow-web: web_fetch may open any public address";

describe("the --allow-web stderr warning", () => {
  it("bare --allow-web: one warning line, before anything starts", async () => {
    await expect(runApp({ args: [], flags: { prompt: "hola", "allow-web": true } })).rejects.toThrow("stop before the gateway");
    expect(written().split(WARNING)).toHaveLength(2);
  });

  it("the host-list form and no flag: no warning", async () => {
    await expect(runApp({ args: [], flags: { prompt: "hola", "allow-web": "api.example.com" } })).rejects.toThrow("stop before the gateway");
    await expect(runApp({ args: [], flags: { prompt: "hola" } })).rejects.toThrow("stop before the gateway");
    expect(written()).not.toContain(WARNING);
  });

  // Review D-R3-2: the app reads every occurrence (context.allowWeb), not only the last flag value.
  it("a repeated flag: bare in any position warns; a bad earlier value fails the run with exit 2", async () => {
    await expect(runApp({ args: [], flags: { prompt: "hola", "allow-web": "a.com" }, allowWeb: [true, "a.com"] })).rejects.toThrow("stop before the gateway");
    expect(written().split(WARNING)).toHaveLength(2);
    await expect(runApp({ args: [], flags: { prompt: "hola", "allow-web": "a.com" }, allowWeb: ["false", "a.com"] })).resolves.toBe(2);
    expect(written()).toContain("leave it out");
  });
});
