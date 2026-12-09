/**
 * T-PEND-4, web half (web spec §3.4 "$5 spend checkpoint"): a web project on a fake-priced upstream (an
 * OpenRouter-shaped provider whose answers report `usage.cost`, on a local mock; no paid call) crosses
 * $5 on its first answer, so the next turn opens `question/spend-checkpoint` before it sends anything;
 * "Parar" sends nothing more and "Seguir" sends. With a saved ceiling (the TUI's /maxcost; the web's
 * budget control is S7's) there is no card. The TUI half is tests/premium-cost-checkpoint.test.ts and the
 * shared card tests/service-cards-web-spend.test.ts. The spec's `checkpoint/spend` is the code's
 * `question/spend-checkpoint` (docs/decisions.md).
 */
import { afterEach, describe, expect, it } from "vitest";
import { startEmbeddedGateway } from "../src/agent/gateway/embedded.js";
import { updateAppState } from "../src/app/app-state.js";
import type { Catalog } from "../src/catalog/schema.js";
import type { ProjectState, PromptWire, WireFrame } from "../src/web/protocol.js";
import { chatJson, keysFor, replyJson, startMockUpstream, testCatalog, testConfig, type MockUpstream } from "./helpers/fixtures.js";
import { jsonOf } from "./helpers/raw-http.js";
import { apiRig, type ApiRig } from "./helpers/web-api.js";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

/** What each fake answer reports it cost: one answer crosses the $5 step. */
const COST_PER_ANSWER_USD = 6;
const PRICED_MODEL = "openrouter/alpha-coder";

interface Rig {
  readonly made: ApiRig;
  readonly upstream: MockUpstream;
  readonly pid: string;
}

/** The test catalog with its first provider named openrouter, the provider whose usage.cost is trusted. */
function pricedCatalog(url: string): Catalog {
  const base = testCatalog({ alpha: url, beta: "http://127.0.0.1:9/v1" });
  return { ...base, providers: base.providers.map((provider) => (provider.id === "alpha" ? { ...provider, id: "openrouter", keyEnv: "OPENROUTER_API_KEY" } : provider)) };
}

async function rig(budgetUsd?: number): Promise<Rig> {
  const upstream = await startMockUpstream((_req, res) => replyJson(res, 200, { ...chatJson("hecho"), usage: { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10, cost: COST_PER_ANSWER_USD } }));
  cleanup.push(() => upstream.close());
  const catalog = pricedCatalog(upstream.url);
  const made = await apiRig({ hub: { gatewayFactory: () => startEmbeddedGateway({ load: async () => ({ config: testConfig(), catalog, keys: keysFor("OPENROUTER_API_KEY") }), usagePath: false }) } });
  cleanup.push(made.close);
  const root = await made.folder("proyectos/caro");
  await made.trust(root);
  await updateAppState((state) => ({ ...state, projectModels: { ...state.projectModels, [root]: PRICED_MODEL }, ...(budgetUsd !== undefined ? { budgetUsd } : {}) }));
  const opened = await made.send("POST", "/app/api/projects/open", { path: root });
  return { made, upstream, pid: (jsonOf(opened).data as { pid: string }).pid };
}

const turnEnd = (frame: WireFrame): boolean => frame.e.type === "activity" && frame.e["kind"] === "turn" && frame.e["state"] === "end";
const promptOpen = (frame: WireFrame): boolean => frame.e.type === "prompt-open";

async function turn(r: Rig, text: string): Promise<ReturnType<ApiRig["stream"]>> {
  const state = jsonOf(await r.made.get(`/app/api/projects/${r.pid}/state`)).data as ProjectState;
  const reader = r.made.stream(`/app/api/projects/${r.pid}/events`, state.lastSeq);
  expect((await r.made.send("POST", `/app/api/projects/${r.pid}/input`, { text, clientMsgId: text })).status).toBe(202);
  return reader;
}

describe("T-PEND-4 in the web (HTTP half of P52): the $5 checkpoint", () => {
  it("asks before the next request once $5 is spent; Parar sends nothing more", async () => {
    const r = await rig();
    await (await turn(r, "uno")).next(turnEnd);
    expect(r.upstream.requests).toHaveLength(1);

    const second = await turn(r, "dos");
    const prompt = (await second.next(promptOpen)).e["prompt"] as PromptWire;
    expect(prompt.kind).toBe("question/spend-checkpoint");
    expect(prompt.card.cancelValue).toBe("stop");
    expect(prompt.card.options[0]?.value).toBe("stop");
    expect(prompt.card.title.es).toContain("$6.00");
    expect(r.upstream.requests).toHaveLength(1);
    expect((await r.made.send("POST", `/app/api/prompts/${prompt.id}/answer`, { value: "stop" })).status).toBe(200);
    await second.next(turnEnd);
    expect(r.upstream.requests).toHaveLength(1);
  });

  it("Seguir sends the request", async () => {
    const r = await rig();
    await (await turn(r, "uno")).next(turnEnd);
    const second = await turn(r, "dos");
    const prompt = (await second.next(promptOpen)).e["prompt"] as PromptWire;
    expect(prompt.card.options.map((option) => option.value)).toContain("continue");
    expect((await r.made.send("POST", `/app/api/prompts/${prompt.id}/answer`, { value: "continue" })).status).toBe(200);
    await second.next(turnEnd);
    expect(r.upstream.requests).toHaveLength(2);
  });

  it("with a saved ceiling there is no card", async () => {
    const r = await rig(100);
    await (await turn(r, "uno")).next(turnEnd);
    const second = await turn(r, "dos");
    await second.next(turnEnd);
    expect(second.frames.some(promptOpen)).toBe(false);
    expect(r.upstream.requests).toHaveLength(2);
  });
});
