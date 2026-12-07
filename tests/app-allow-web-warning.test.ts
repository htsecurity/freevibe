/**
 * `freevibe -p … --allow-web` prints one warning line on stderr before the run; the host-list form and
 * no flag print none. runApp stops right after (the embedded gateway is mocked to throw), so no model,
 * gateway or network is involved.
 */
import type * as AppStateModule from "../src/app/app-state.js";
import type * as Embedded from "../src/agent/gateway/embedded.js";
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
      effort: "medium", autoAdvisor: false, autoSubtasks: false, sandboxNetwork: "online", roleModels: {}, spanishOffered: false,
    }),
  };
});
vi.mock("../src/agent/gateway/embedded.js", async (original) => ({
  ...await original<typeof Embedded>(),
  startEmbeddedGateway: async () => { throw new Error("stop before the gateway"); },
}));

import { runApp } from "../src/app/main.js";

let stderr: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  setLang("en");
  stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
});
afterEach(() => stderr.mockRestore());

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
