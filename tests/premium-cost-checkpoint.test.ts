/**
 * Premium cost fix, item 5: an interactive session without a /maxcost cap pauses every $5 spent and asks
 * whether to go on, with a cancel-first card (Cancel = stop the turn). A /maxcost cap (0 included) rules
 * instead; headless and unattended runs and free requests are never asked. A subtask child shares the
 * checkpoint and asks through the app's card; «Parar» there ends the parent's turn too (review B-1).
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createHostExecutor } from "../src/agent/exec/host-executor.js";
import { createSpendCheckpoint, createSpendMeter, SPEND_CHECKPOINT_USD, type SpendMeter } from "../src/agent/spend.js";
import { subtaskChildRunner, turnEndingAsk } from "../src/agent/subtask-child.js";
import { createRunSubtaskTool } from "../src/agent/tools/subtask.js";
import type { AgentHost, ChatRequest, LoopAnswer } from "../src/agent/types.js";
import { questionPrompt } from "../src/app/views/turn.js";
import { setLang } from "../src/lib/lang.js";
import { plain, viewContext } from "./app-views-fixtures.js";
import { hostSession, recordingHost, recordingRunner, scriptedTransport, TEST_SHELL, textAnswer, toolAnswer, type ScriptAnswer } from "./helpers/agent-fixtures.js";
import { createTempProject, type TempProject } from "./helpers/temp-project.js";

const signal = (): AbortSignal => new AbortController().signal;
/** Every answer costs $1 (paid model). */
const paid = (): number => 1;

describe("createSpendCheckpoint", () => {
  it("is due once per $5 step; a jump across several steps is due once", () => {
    expect(SPEND_CHECKPOINT_USD).toBe(5);
    const checkpoint = createSpendCheckpoint();
    expect(checkpoint.due(4.99)).toBe(false);
    expect(checkpoint.due(5)).toBe(true);
    checkpoint.acknowledge(5);
    expect(checkpoint.due(9.99)).toBe(false);
    expect(checkpoint.due(17)).toBe(true);
    checkpoint.acknowledge(17);
    expect(checkpoint.due(19.5)).toBe(false);
    expect(checkpoint.due(20)).toBe(true);
  });
});

describe("the $5 checkpoint in the loop", () => {
  let project: TempProject;
  beforeEach(async () => {
    project = await createTempProject(Object.fromEntries(Array.from({ length: 6 }, (_, n) => [`f${n}.txt`, `${n}\n`])));
  });
  afterEach(async () => {
    await project.cleanup();
  });

  const spentMeter = (usd: number, limit?: number): SpendMeter => {
    const meter = createSpendMeter(limit);
    meter.add(usd);
    return meter;
  };

  it("asks before the next paid request once $5 is spent; Cancel stops the turn before sending", async () => {
    const host = recordingHost({ answer: () => ({ kind: "stop" }) });
    const transport = scriptedTransport([textAnswer("alpha", "never")]);
    const session = await hostSession(project.root, transport, host, { spend: spentMeter(5.2), costOf: paid, spendCheckpoint: createSpendCheckpoint() });
    const summary = await session.runTurn("hi", signal());
    expect(host.questions()).toEqual([{ kind: "spend-checkpoint", spentUsd: 5.2, everyUsd: 5 }]);
    expect(transport.requests()).toHaveLength(0);
    expect(summary.stoppedBy).toBe("user");
  });

  it("Continue sends, and the next $5 asks again (mid-turn, from the request that crosses it)", async () => {
    const answers: LoopAnswer[] = [{ kind: "continue" }, { kind: "stop" }];
    const host = recordingHost({ answer: (q) => (q.kind === "spend-checkpoint" ? answers.shift() ?? { kind: "stop" } : { kind: "continue" }) });
    const calls = Array.from({ length: 6 }, (_, n) => toolAnswer("alpha", [{ name: "read_file", args: { path: `f${n}.txt` }, id: `c${n}` }]));
    const transport = scriptedTransport(calls);
    const session = await hostSession(project.root, transport, host, { spend: spentMeter(4.5), costOf: paid, spendCheckpoint: createSpendCheckpoint(), stepCap: 20 });
    const summary = await session.runTurn("read a lot", signal());
    // $4.50 → first answer $5.50 → asked (continue) → answers to $9.50 → the 6th crosses $10 → asked (stop).
    expect(host.questions().flatMap((q) => (q.kind === "spend-checkpoint" ? [q.spentUsd] : []))).toEqual([5.5, 10.5]);
    expect(transport.requests()).toHaveLength(6);
    expect(summary.stoppedBy).toBe("user");
  });

  it("the checkpoint is shared by the sessions the app reopens", async () => {
    const checkpoint = createSpendCheckpoint();
    const meter = spentMeter(5.1);
    const first = recordingHost({ answer: () => ({ kind: "continue" }) });
    const a = await hostSession(project.root, scriptedTransport([textAnswer("alpha", "ok")]), first, { spend: meter, costOf: () => 0.1, spendCheckpoint: checkpoint });
    await a.runTurn("hi", signal());
    const second = recordingHost({ answer: () => ({ kind: "continue" }) });
    const b = await hostSession(project.root, scriptedTransport([textAnswer("alpha", "ok")]), second, { spend: meter, costOf: () => 0.1, spendCheckpoint: checkpoint, history: a.history() });
    await b.runTurn("more", signal());
    expect(first.questions()).toHaveLength(1);
    expect(second.questions()).toHaveLength(0);
  });

  it("a /maxcost cap (0 included) replaces the checkpoint", async () => {
    for (const limit of [100, 0]) {
      const host = recordingHost({ answer: () => ({ kind: "stop" }) });
      const transport = scriptedTransport([textAnswer("kilo", "ok")]);
      const costOf = limit === 0 ? () => 0 : paid;
      const session = await hostSession(project.root, transport, host, { model: "kilo/free", spend: spentMeter(7, limit), costOf, spendCheckpoint: createSpendCheckpoint() });
      await session.runTurn("hi", signal());
      expect(host.questions()).toEqual([]);
      expect(transport.requests()).toHaveLength(1);
    }
  });

  it("a free request is never paused", async () => {
    const host = recordingHost({ answer: () => ({ kind: "stop" }) });
    const transport = scriptedTransport([textAnswer("kilo", "ok")]);
    const session = await hostSession(project.root, transport, host, { model: "kilo/free", spend: spentMeter(7), costOf: () => 0, spendCheckpoint: createSpendCheckpoint() });
    await session.runTurn("hi", signal());
    expect(host.questions()).toEqual([]);
    expect(transport.requests()).toHaveLength(1);
  });

  it("headless (autonomous) and unattended hosts, and sessions without the option, are never asked", async () => {
    const autonomous: AgentHost = { ...recordingHost(), autonomous: true, ask: () => { throw new Error("asked"); } };
    const unattended = recordingHost({ beforeRequest: () => ({ kind: "allow", landingNote: false }) });
    for (const [host, checkpoint] of [[autonomous, createSpendCheckpoint()], [unattended, createSpendCheckpoint()], [recordingHost(), undefined]] as const) {
      const transport = scriptedTransport([textAnswer("alpha", "ok")]);
      const session = await hostSession(project.root, transport, host, { spend: spentMeter(7), costOf: paid, ...(checkpoint ? { spendCheckpoint: checkpoint } : {}) });
      await session.runTurn("hi", signal());
      expect(transport.requests()).toHaveLength(1);
    }
    expect(unattended.questions()).toEqual([]);
  });
});

describe("the $5 checkpoint and subtask children (review B-1)", () => {
  let project: TempProject;
  beforeEach(async () => {
    project = await createTempProject({ "a.txt": "a\n" });
  });
  afterEach(async () => {
    await project.cleanup();
  });

  const SUBTASK_MARK = "SUBTASK";
  const isChild = (request: ChatRequest): boolean =>
    request.messages.some((message) => message.role === "user" && typeof message.content === "string" && message.content.includes(SUBTASK_MARK));
  const threeSubtasks = (provider: string, round: number): ScriptAnswer =>
    toolAnswer(provider, [1, 2, 3].map((n) => ({ name: "run_subtask", args: { role: "explore", task: `${SUBTASK_MARK} ${round}.${n}: map the repo` }, id: `s${round}${n}` })));

  /**
   * Each child request costs $0.50 (provider alpha); the parent's cost too unless `freeParent` (provider kilo, $0).
   * A child keeps listing files; the parent asks for 3 subtasks `rounds` times, then answers. The child's
   * question goes to the parent's host, and «Parar» ends the parent's turn, as the app wires it.
   */
  async function run(answers: readonly LoopAnswer[], rounds: number, freeParent = false) {
    const queue = [...answers];
    const host = recordingHost({ answer: (q) => (q.kind === "spend-checkpoint" ? queue.shift() ?? { kind: "stop" } : { kind: "continue" }) });
    const parentProvider = freeParent ? "kilo" : "alpha";
    let parentRequests = 0;
    const transport = scriptedTransport([], (request): ScriptAnswer => {
      if (isChild(request)) return toolAnswer("alpha", [{ name: "list_files", args: { path: "." } }]);
      parentRequests += 1;
      return parentRequests <= rounds ? threeSubtasks(parentProvider, parentRequests) : textAnswer(parentProvider, "done");
    });
    const meter = createSpendMeter();
    const checkpoint = createSpendCheckpoint();
    const costOf = (usage: { readonly provider: string }): number => (usage.provider === "kilo" ? 0 : 0.5);
    const turn = new AbortController();
    const executor = await createHostExecutor({ root: project.root, shell: TEST_SHELL, providerEnvNames: [], secretValues: [], runner: recordingRunner().run });
    const runChild = subtaskChildRunner({
      executor, transport, upstream: transport.feed, globalSecrets: [], lang: "en", shell: TEST_SHELL,
      askPermission: async () => ({ kind: "allow" }), spend: meter, costOf,
      spendCheckpoint: { checkpoint, ask: turnEndingAsk((question) => host.ask(question), () => turn.abort()) },
    });
    const tool = createRunSubtaskTool({ resolveModel: () => "alpha/paid", runChild, emit: () => undefined });
    const model = freeParent ? "kilo/free" : "alpha/paid";
    const parent = await hostSession(project.root, transport, host, { model, spend: meter, costOf, spendCheckpoint: checkpoint, extraTools: [tool], stepCap: 20 });
    const summary = await parent.runTurn("do three things", turn.signal);
    const asked = host.questions().flatMap((q) => (q.kind === "spend-checkpoint" ? [q.spentUsd] : []));
    return { summary, asked, meter, transport };
  }

  it("three subtasks in one parent answer: asked at $5, and Parar sends nothing more", async () => {
    const { summary, asked, meter, transport } = await run([{ kind: "stop" }], 1);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toBeGreaterThanOrEqual(SPEND_CHECKPOINT_USD);
    expect(asked[0]).toBeLessThanOrEqual(SPEND_CHECKPOINT_USD + 0.5);
    expect(meter.spent()).toBe(asked[0]);
    expect(transport.requests().length).toBe((asked[0] ?? 0) / 0.5);
    expect(summary.stoppedBy).toBe("user");
  });

  it("Seguir lets the subtask go on, and the next $5 asks again", async () => {
    const { summary, asked, meter } = await run([{ kind: "continue" }, { kind: "stop" }], 1);
    expect(asked).toHaveLength(2);
    expect(asked[0]).toBeLessThanOrEqual(5.5);
    expect(asked[1]).toBeGreaterThanOrEqual(10);
    expect(asked[1]).toBeLessThanOrEqual(10.5);
    expect(meter.spent()).toBe(asked[1]);
    expect(summary.stoppedBy).toBe("user");
  });

  it("a free parent with paid subtasks is still asked (the parent itself never pauses a free request)", async () => {
    const { summary, asked, meter } = await run([{ kind: "stop" }], 1, true);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toBeLessThanOrEqual(SPEND_CHECKPOINT_USD + 0.5);
    expect(meter.spent()).toBe(asked[0]);
    expect(summary.stoppedBy).toBe("user");
  });
});

describe("the checkpoint card", () => {
  afterEach(() => setLang("en"));

  it("is cancel-first: Stop is the first option, the default and the cancel value", () => {
    const prompt = questionPrompt({ kind: "spend-checkpoint", spentUsd: 5.2, everyUsd: 5 }, viewContext(80, "es"));
    expect(prompt.options.map((option) => option.value)).toEqual(["stop", "continue"]);
    expect(prompt.initialIndex).toBe(0);
    expect(prompt.cancelValue).toBe("stop");
  });

  it("says what was spent, the step, and how to set a cap, in es and en", () => {
    const text = (lang: "es" | "en"): string => {
      setLang(lang);
      const prompt = questionPrompt({ kind: "spend-checkpoint", spentUsd: 5.2, everyUsd: 5 }, viewContext(80, lang));
      return plain([prompt.title, ...(prompt.body ?? []), ...prompt.options.map((option) => option.label)]).join(" | ");
    };
    const es = text("es");
    expect(es).toContain("$5.20");
    expect(es).toContain("/presupuesto");
    expect(es).toMatch(/Parar/u);
    expect(es).toMatch(/Seguir/u);
    const en = text("en");
    expect(en).toContain("$5.20");
    expect(en).toContain("/maxcost");
    expect(en).toMatch(/Stop/u);
  });
});
