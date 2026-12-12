/**
 * S7 review round 3 over HTTP: with no live price data (discovery empty or failing), an automatic coder from
 * a paid-tier catalog provider never starts a web session or gets a request without a cap (D15, S7-R3-01).
 * Real embedded gateways on one mock upstream; HOME and FREEVIBE_HOME are a fresh temp folder.
 */
import { afterEach, describe, expect, it } from "vitest";
import { startEmbeddedGateway } from "../src/agent/gateway/embedded.js";
import { updateAppState } from "../src/app/app-state.js";
import type { LiveModelInfo } from "../src/providers/live-catalog.js";
import { chatJson, keysFor, replyJson, startMockUpstream, testCatalog, testConfig } from "./helpers/fixtures.js";
import { readAppState } from "../src/app/app-state.js";
import { answerWhenReady, dataOf, filePermission, s7Rig, sleep, switchToPaid, turnEnded, WRITE_TURN, type Awaiting } from "./helpers/s7-api.js";
import { apiRig } from "./helpers/web-api.js";
import { until } from "./helpers/web-hub.js";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

/** How long a request to the mock upstream may take to show up after the input. */
const UPSTREAM_SETTLE_MS = 800;

type Discover = () => Promise<readonly LiveModelInfo[]>;
const DISCOVERIES: ReadonlyArray<readonly [string, Discover]> = [
  ["discovery empty", async () => []],
  ["discovery failing", async () => { throw new Error("offline"); }],
];

interface Outcome { readonly model: string | undefined; readonly coderRow: string | undefined; readonly upstream: readonly string[] }

/** alpha is a paid-tier provider (as anthropic, openai, deepseek and xai ship); beta is keyed only when asked. */
async function openAndSend(discover: Discover, betaKeyed: boolean): Promise<Outcome> {
  const seen: string[] = [];
  const upstream = await startMockUpstream(async (req, res) => {
    seen.push(String((req.body as { model?: string }).model));
    replyJson(res, 200, chatJson("hola"));
  });
  cleanup.push(async () => upstream.close());
  const base = testCatalog({ alpha: upstream.url, beta: betaKeyed ? upstream.url : "http://127.0.0.1:9/v1" });
  // As in the shipped catalog, the free routes (freevibe/agent's base) never name a paid-tier provider.
  const catalog = {
    ...base,
    providers: base.providers.map((p) => (p.id === "alpha" ? { ...p, tier: "paid" as const, billing: "possible" as const } : p)),
    routes: base.routes.map((route) => ({ ...route, candidates: route.candidates.filter((candidate) => candidate.provider !== "alpha") })),
  };
  const keys = keysFor("ALPHA_API_KEY", ...(betaKeyed ? ["BETA_API_KEY"] : []));
  const made = await apiRig({ hub: { discover: discover as never, gatewayFactory: () => startEmbeddedGateway({ load: async () => ({ config: testConfig(), catalog, keys }), usagePath: false }) } });
  cleanup.push(made.close);
  const root = await made.folder("proyectos/pago");
  // The team's catalog coder rule (with the team off the start model is singleStartModel's free one).
  await updateAppState((s) => ({ ...s, modelTeam: true, privacyAck: true, trustedFolders: { ...s.trustedFolders, [root]: true } }));
  const { pid } = dataOf<{ pid: string }>(await made.send("POST", "/app/api/projects/open", { path: root }));
  await until(async () => ((await made.send("POST", `/app/api/projects/${pid}/input`, { text: "hola", clientMsgId: `m-${Date.now()}` })).status === 202 ? true : undefined));
  await sleep(UPSTREAM_SETTLE_MS);
  const state = dataOf<{ snapshot?: { model?: string } }>(await made.get(`/app/api/projects/${pid}/state`));
  const roles = dataOf<{ roles: { role: string; model?: string }[] }>(await made.get(`/app/api/roles?pid=${pid}`)).roles;
  return { model: state.snapshot?.model, coderRow: roles.find((row) => row.role === "coder")?.model, upstream: seen };
}

describe("S7-R3-01: a paid-tier catalog coder never starts a web session without live prices and a cap", () => {
  for (const [name, discover] of DISCOVERIES) {
    it(`${name}, a free-tier provider keyed too: the session starts on its free coder, no request to the paid one`, async () => {
      const outcome = await openAndSend(discover, true);
      expect(outcome.model).toBe("beta/beta-coder");
      expect(outcome.coderRow).toBe("beta/beta-coder");
      expect(outcome.upstream).not.toContain("alpha-coder");
      expect(outcome.upstream).toContain("beta-coder");
    });

    it(`${name}, only the paid-tier provider keyed: no request reaches it`, async () => {
      const outcome = await openAndSend(discover, false);
      expect(outcome.model).not.toBe("alpha/alpha-coder");
      expect(outcome.upstream).not.toContain("alpha-coder");
    });
  }
});

/** Past the plan-apply card's key guard, so "yes" is accepted at once. */
const KEY_GUARD_PAST_MS = 1_200;

const outcomeOf = async (made: Awaited<ReturnType<typeof s7Rig>>, pid: string, planId: string): Promise<string> =>
  dataOf<{ outcome: string }>(await made.get(`/app/api/projects/${pid}/plan/${planId}`)).outcome;

describe("S7-R3-03: a plan apply refused because a turn started", () => {
  it("input first, then yes: a not-applied notice, outcome not-applied, and the same plan applies once the turn ends", async () => {
    const made = await s7Rig(cleanup, WRITE_TURN());
    const pid = await made.openTrusted("proyectos/app");
    await switchToPaid(made, pid);
    const { planId } = dataOf<{ planId: string }>(await made.send("POST", `/app/api/projects/${pid}/plan`, { kind: "quick" }));
    const events = made.stream(`/app/api/projects/${pid}/events`);
    cleanup.push(async () => events.close());
    const awaiting = dataOf<Awaiting>(await made.send("POST", `/app/api/projects/${pid}/plan/${planId}/apply`, {}));
    expect(await outcomeOf(made, pid, planId)).toBe("pending");
    await sleep(KEY_GUARD_PAST_MS);
    expect((await made.send("POST", `/app/api/projects/${pid}/input`, { text: "crea hola", clientMsgId: "m1" })).status).toBe(202);
    // The card is cancelled when the turn starts (404/409) or the yes is refused to start (200): neither applies.
    await made.send("POST", `/app/api/prompts/${awaiting.promptId}/answer`, { value: "yes" });
    expect(await until(async () => ((await outcomeOf(made, pid, planId)) === "not-applied" ? true : undefined))).toBe(true);
    const permission = await filePermission(made, pid);
    expect(await answerWhenReady(made, permission.id, "allow")).toBe(200);
    await turnEnded(made, pid);
    expect((await readAppState()).roleModels).toEqual({});
    const notice = await events.next((frame) => frame.e.type === "info" && JSON.stringify(frame.e).includes("El plan no se aplicó: hay una tarea en marcha."));
    expect(notice.e).toMatchObject({ type: "info", tone: "warn" });
    // The ended turn can hold its slot a moment after turn.active clears (as nextRequestRoles allows): a 409
    // "busy" then is expected, so the apply is retried until it opens its card (J33, flaky on CI before).
    const again = await until(async () => {
      const response = await made.send("POST", `/app/api/projects/${pid}/plan/${planId}/apply`, {});
      return response.status === 200 ? dataOf<Awaiting>(response) : undefined;
    });
    expect(again.prompt.kind).toBe("confirm/plan-apply");
    expect(await answerWhenReady(made, again.promptId, "yes")).toBe(200);
    expect(await until(async () => ((await outcomeOf(made, pid, planId)) === "applied" ? true : undefined))).toBe(true);
    expect(Object.keys((await readAppState()).roleModels).length).toBeGreaterThan(0);
  });

  it("an unknown planId: outcome unknown", async () => {
    const made = await s7Rig(cleanup);
    const pid = await made.openTrusted("proyectos/app");
    expect(await outcomeOf(made, pid, "AAAAAAAAAAAAAAAAAAAAAA")).toBe("unknown");
  });
});
