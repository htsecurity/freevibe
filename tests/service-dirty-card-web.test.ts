/**
 * The dirty card answered through AgentService (web spec §1.4 ChangeTracker, §1.5 decoding, S3 unit
 * "dirty-card allow-session calls acceptRisk"): a real host session in Auto asks through the service's
 * host; a web client answers the `prompt-open` frame. Option 3 ("Sí durante esta sesión, entiendo el
 * riesgo") reaches core's onAllowSession, which calls ChangeTracker.acceptRisk, so the next project task
 * runs unasked. With another agent live on the folder the card has no option 3, and a forged one is
 * refused by the broker (422) without touching the tracker. Commands never spawn: a recording runner.
 */
import { describe, expect, it, vi } from "vitest";
import { createChangeTracker, type ChangeTracker } from "../src/agent/permissions/changes.js";
import { createAgentService } from "../src/agent/service/agent-service.js";
import type { PendingPrompt } from "../src/agent/service/prompt-broker.js";
import type { Redactor } from "../src/agent/types.js";
import { hostSession, recordingRunner, scriptedTransport, textAnswer, toolAnswer } from "./helpers/agent-fixtures.js";
import { createTempProject } from "./helpers/temp-project.js";

const WEB = { id: "tab-1", kind: "web" } as const;
const PASSTHROUGH: Redactor = { redact: (text) => text, redactCommandOutput: (text) => text, longestSecret: 0 };
const WRITE = { name: "write_file", args: { path: "src/b.js", content: "module.exports = 1;\n" } };
const WRITE_AGAIN = { name: "write_file", args: { path: "src/c.js", content: "module.exports = 2;\n" } };
const TEST = { name: "run_command", args: { command: "npm test", why: "check" } };
/** Past every card's keyGuardMs, so a web answer is never 425. */
const AFTER_GUARD_MS = 1_000;

interface Run {
  readonly cards: readonly PendingPrompt[];
  readonly answers: readonly unknown[];
  readonly ran: readonly string[];
  readonly tracker: ChangeTracker;
}

/**
 * Two turns of one run (one tracker) in Auto on the host; every command card is answered by a web tab
 * with `value` (the first answer the broker accepts wins; a refused one leaves the card open, and the
 * test then cancels it).
 */
async function run(value: string, options: { readonly otherAgent?: boolean } = {}): Promise<Run> {
  const project = await createTempProject({ "package.json": JSON.stringify({ scripts: { test: "node src/a.js" } }), "src/a.js": "module.exports = 0;\n" });
  try {
    let now = 10_000;
    const tracker = createChangeTracker();
    if (options.otherAgent === true) {
      vi.spyOn(tracker, "otherAgent").mockReturnValue({ client: "tui", since: 0 });
      vi.spyOn(tracker, "changed").mockReturnValue(true);
    }
    const runner = recordingRunner();
    const cards: PendingPrompt[] = [];
    const answers: unknown[] = [];
    const service = createAgentService({
      scope: { kind: "project", pid: "p1" },
      redactor: () => PASSTHROUGH,
      timeZone: "UTC",
      clock: () => now,
      quotaFacts: () => { throw new Error("no quota card here"); },
      otherAgent: () => tracker.otherAgent(),
    });
    service.subscribe((frame) => {
      if (frame.e.type !== "prompt-open") return;
      const { prompt } = frame.e;
      cards.push(prompt);
      queueMicrotask(() => {
        now += AFTER_GUARD_MS;
        const result = service.answer(prompt.id, { value }, WEB);
        answers.push(result);
        if (!result.ok) service.cancelPrompt(prompt.id);
      });
    });
    for (const calls of [[WRITE, TEST], [WRITE_AGAIN, TEST]]) {
      const session = await hostSession(project.root, scriptedTransport([toolAnswer("alpha", calls), textAnswer("alpha", "done")]), service.host, { runner, mode: "auto", changes: tracker });
      await session.runTurn("go", new AbortController().signal);
      session.close();
    }
    service.close();
    return { cards, answers, ran: runner.calls().map((call) => call.command), tracker };
  } finally {
    vi.restoreAllMocks();
    await project.cleanup();
  }
}

const dirty = (cards: readonly PendingPrompt[]): readonly PendingPrompt[] =>
  cards.filter((card) => card.kind === "permission/command" && card.detail?.request?.kind === "command" && card.detail.request.afterChanges === true);

describe("the dirty card answered by a web client through the service", () => {
  it("option 3 (allow-session) calls acceptRisk: the next write does not make npm test ask again", async () => {
    const { cards, answers, ran, tracker } = await run("allow-session");
    expect(dirty(cards)).toHaveLength(1);
    expect(dirty(cards)[0]?.card.options.map((option) => option.value)).toContain("allow-session");
    expect(answers).toEqual([{ ok: true }]);
    expect(ran).toEqual(["npm test", "npm test"]);
    expect(tracker.state().riskAccepted).toBe(true);
  });

  it("Yes this time (allow) does not accept the risk: the second write asks again", async () => {
    const { cards, ran, tracker } = await run("allow");
    expect(dirty(cards)).toHaveLength(2);
    expect(ran).toEqual(["npm test", "npm test"]);
    expect(tracker.state().riskAccepted).toBe(false);
  });

  it("with another agent live there is no option 3, and a forged one is refused (422) without accepting the risk", async () => {
    const { cards, answers, ran, tracker } = await run("allow-session", { otherAgent: true });
    expect(dirty(cards).length).toBeGreaterThan(0);
    for (const card of dirty(cards)) {
      expect(card.card.options.map((option) => option.value)).not.toContain("allow-session");
      expect(card.detail?.otherAgent).toEqual({ client: "tui", since: 0 });
    }
    expect(answers.every((answer) => JSON.stringify(answer) === JSON.stringify({ ok: false, status: 422, code: "not-offered" }))).toBe(true);
    expect(ran).toEqual([]);
    expect(tracker.state().riskAccepted).toBe(false);
  });
});
