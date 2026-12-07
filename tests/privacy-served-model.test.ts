/**
 * Slice A recheck (R-8, R-6):
 * - R-8: the loop's per-answer privacy class (answer label, provider-switch notice) and the controller's
 *   "runs locally" check read an Ollama target's OWN model id, not config.localModel: a truly local
 *   model with a `:cloud` configured model is local, a `:cloud` model with a local configured one leaves
 *   the machine.
 * - R-6: the provider-switch notice warns when a fallback reaches a provider that trains on the data
 *   ("yes") from one that did not, also when the session was not private (opt-out, unknown). Routing is
 *   unchanged: only the notice.
 * Stub transports and the bundled catalog: no network, no model calls.
 */
import { afterEach, describe, expect, it } from "vitest";
import { startEmbeddedGateway } from "../src/agent/gateway/embedded.js";
import { privacyWorse, switchWarns } from "../src/agent/guards.js";
import { refPrivacy } from "../src/agent/model-privacy.js";
import { sessionSetup } from "../src/agent/session-setup.js";
import { createSpendMeter } from "../src/agent/spend.js";
import type { Notice } from "../src/agent/types.js";
import { bundledCatalogDir, loadCatalogFrom } from "../src/catalog/load.js";
import { userConfigSchema } from "../src/lib/config.js";
import type { Runtime } from "../src/lib/runtime.js";
import { privacyOf } from "../src/usage/view.js";
import type { PrivacyClass } from "../src/usage/types.js";
import { hostSession, recordingHost, scriptedTransport, servedEvent, toolAnswer, textAnswer } from "./helpers/agent-fixtures.js";
import { createTempProject } from "./helpers/temp-project.js";

const catalog = await loadCatalogFrom(bundledCatalogDir());
const runtimeWith = (localModel: string): Runtime => ({ catalog, config: userConfigSchema.parse({ token: "fv-local-test-token-0123456789", localModel }), keys: {} });
const ollama = catalog.providers.find((provider) => provider.id === "ollama");

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

describe("R-8: the loop's privacy class comes from the served model id", () => {
  it.each([
    ["glm-4.6:cloud", "qwen3-coder:30b", "local"],
    ["qwen3-coder:30b", "glm-4.6:cloud", "leaves-machine"],
    ["qwen3-coder:30b", "gpt-oss:120b-cloud", "leaves-machine"],
  ] as const)("configured %s, served ollama/%s: %s", async (localModel, served, expected) => {
    const gateway = await startEmbeddedGateway({ load: async () => runtimeWith(localModel), usagePath: false });
    cleanup.push(() => gateway.close());
    const setup = sessionSetup({ gateway, windowModels: () => [], spend: createSpendMeter(undefined) });
    expect(setup.privacyOf?.("ollama", served)).toBe(expected);
  });

  it("without a served model id the configured model still decides (before the first answer)", async () => {
    const gateway = await startEmbeddedGateway({ load: async () => runtimeWith("glm-4.6:cloud"), usagePath: false });
    cleanup.push(() => gateway.close());
    const setup = sessionSetup({ gateway, windowModels: () => [], spend: createSpendMeter(undefined) });
    expect(setup.privacyOf?.("ollama")).toBe("leaves-machine");
    expect(setup.privacyOf?.("ollama", "")).toBe("leaves-machine");
    expect(setup.privacyOf?.("gemini", "gemini-3.8-flash")).toBe("yes");
  });

  it("a session alias as the 'before' of a first fallback is its targets' worst class, not unknown", async () => {
    const gateway = await startEmbeddedGateway({ load: async () => runtimeWith("qwen3-coder:30b"), usagePath: false });
    cleanup.push(() => gateway.close());
    const setup = sessionSetup({ gateway, windowModels: () => [], spend: createSpendMeter(undefined) });
    // freevibe/agent may answer from Gemini (trains): a fallback to Gemini is no new warning.
    expect(setup.privacyOf?.("freevibe", "agent")).toBe("yes");
    expect(setup.privacyOf?.("freevibe", "agent-private")).toBe("no");
    expect(setup.privacyOf?.("nowhere", "x")).toBe("unknown");
  });

  it("the loop passes the served model, so local -> :cloud on the same provider is a privacy switch", async () => {
    const project = await createTempProject({ "a.ts": "x\n" });
    cleanup.push(project.cleanup);
    const local = toolAnswer("ollama", [{ name: "read_file", args: { path: "a.ts" } }]);
    const cloud = { events: [servedEvent("ollama", "glm-4.6:cloud"), ...textAnswer("ollama", "done").events.slice(1)] };
    const transport = scriptedTransport([{ events: [servedEvent("ollama", "qwen3-coder:30b"), ...local.events.slice(1)] }, cloud]);
    const host = recordingHost();
    const classOf = (_provider: string, model?: string): PrivacyClass => (model?.endsWith(":cloud") === true ? "leaves-machine" : "local");
    await (await hostSession(project.root, transport, host, { model: "ollama/qwen3-coder:30b", privacyOf: classOf })).runTurn("go", new AbortController().signal);
    const switches = host.notices().filter((notice): notice is Extract<Notice, { kind: "provider-switch" }> => notice.kind === "provider-switch");
    expect(switches).toEqual([expect.objectContaining({ privacyWorse: true })]);
  });

  it("controller #runsLocally's class of a session model: the model's own id", () => {
    expect(refPrivacy("ollama/qwen3-coder:30b", runtimeWith("glm-4.6:cloud"))).toBe("local");
    expect(refPrivacy("ollama/glm-4.6:cloud", runtimeWith("qwen3-coder:30b"))).toBe("leaves-machine");
    expect(refPrivacy("anthropic/claude-sonnet-4-6", runtimeWith("qwen3-coder:30b"))).toBe("no");
    expect(refPrivacy("freevibe/agent", runtimeWith("qwen3-coder:30b"))).toBeUndefined();
  });

  it("the usage view classes Ollama with the same rule as the routes (:latest, any case)", () => {
    if (ollama === undefined) throw new Error("bundled catalog has no ollama provider");
    expect(privacyOf(ollama, "glm-4.6:cloud:latest")).toBe("leaves-machine");
    expect(privacyOf(ollama, "GLM-4.6:CLOUD")).toBe("leaves-machine");
    expect(privacyOf(ollama, "qwen3-coder:30b")).toBe("local");
  });
});

describe("R-6: the provider-switch notice says when a fallback reaches a provider that trains", () => {
  it.each([
    ["opt-out", "yes", true],
    ["unknown", "yes", true],
    ["no", "yes", true],
    ["no", "opt-out", true],
    ["yes", "yes", false],
    ["yes", "opt-out", false],
    ["opt-out", "unknown", false],
    ["unknown", "no", false],
  ] as const)("%s -> %s warns: %s", (from, to, warns) => {
    expect(switchWarns(from, to)).toBe(warns);
  });

  it("the routing rule itself is unchanged (binary private vs not)", () => {
    expect(privacyWorse("opt-out", "yes")).toBe(false);
    expect(privacyWorse("no", "yes")).toBe(true);
  });

  it("an OpenRouter (opt-out) session falling back to a training provider gets the warning", async () => {
    const project = await createTempProject({ "a.ts": "x\n" });
    cleanup.push(project.cleanup);
    const transport = scriptedTransport([toolAnswer("openrouter", [{ name: "read_file", args: { path: "a.ts" } }]), textAnswer("gemini", "done")]);
    const host = recordingHost();
    const classOf = (provider: string): PrivacyClass => (provider === "openrouter" ? "opt-out" : "yes");
    await (await hostSession(project.root, transport, host, { privacyOf: classOf })).runTurn("go", new AbortController().signal);
    expect(host.notices().filter((notice) => notice.kind === "provider-switch")).toEqual([expect.objectContaining({ privacyWorse: true })]);
  });
});
