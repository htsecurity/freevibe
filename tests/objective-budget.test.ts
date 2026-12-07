/**
 * `/goal … /maxcost N`: objective parsing, the hard USD ceiling in the loop, cache-aware pricing
 * and the `project_map` index.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseBudgetOnly, parseObjective } from "../src/lib/objective.js";
import { buildRepoMap } from "../src/agent/tools/repo-map.js";
import { estimateCacheSavingsUsd, estimateCallCostUsd, estimateCallCostUsdCached } from "../src/agent/orchestrator/pricing.js";
import { createToolRegistry, createSessionToolContext } from "../src/agent/tools/index.js";
import { createDenyContext } from "../src/agent/fs/deny.js";
import { createFileLedger } from "../src/agent/tools/file-ledger.js";
import { createGrantStore } from "../src/agent/permissions/grants.js";
import { hostSession, recordingHost, scriptedTransport, toolAnswer, textAnswer } from "./helpers/agent-fixtures.js";
import { createTempProject, type TempProject } from "./helpers/temp-project.js";
import type { AgentEvent } from "../src/agent/types.js";

const signal = (): AbortSignal => new AbortController().signal;

describe("/goal and /maxcost parsing", () => {
  it("reads a goal and a budget from one line", () => {
    expect(parseObjective("refactor the auth flow /maxcost 20")).toEqual({ objective: { goal: "refactor the auth flow", budgetUsd: 20 } });
    expect(parseObjective("hacer X cosas /maxcost 20")).toEqual({ objective: { goal: "hacer X cosas", budgetUsd: 20 } });
  });

  it("accepts budget-only forms and Spanish spellings", () => {
    expect(parseObjective("/maxcost 20").objective).toEqual({ budgetUsd: 20 });
    expect(parseObjective("maxcost=12,50").objective).toEqual({ budgetUsd: 12.5 });
    expect(parseObjective("/presupuesto 20€").objective).toEqual({ budgetUsd: 20 });
    expect(parseObjective("/maxcost 0.000001").objective).toEqual({ budgetUsd: 0.000001 });
    expect(parseBudgetOnly("0.000001")).toBe(0.000001);
    expect(parseBudgetOnly("20$")).toBe(20);
    expect(parseBudgetOnly("no soy un numero")).toBeUndefined();
    expect(parseObjective("20$").objective).toEqual({ budgetUsd: 20 });
    expect(parseObjective("tope: 5 usd").objective).toEqual({ budgetUsd: 5 });
  });

  it("keeps the goal untouched and rejects a nonsensical budget", () => {
    expect(parseObjective("  arregla   el   bug  ").objective).toEqual({ goal: "arregla el bug" });
    expect(parseObjective("hacer X /maxcost 999999").error).toBe("budget");
    expect(parseObjective("").objective).toEqual({});
  });
});

describe("hard USD ceiling", () => {
  let project: TempProject;
  beforeEach(async () => {
    project = await createTempProject({ "src/a.ts": "export const a = 1;\n" });
  });
  afterEach(async () => {
    await project.cleanup();
  });

  it("stops before the request that would cross the ceiling", async () => {
    // First answer costs $0.60; the ceiling is $0.50, so the second request is never sent.
    const transport = scriptedTransport([
      toolAnswer("alpha", [{ name: "list_files", args: { path: "." } }]),
      textAnswer("alpha", "should not happen"),
    ]);
    const session = await hostSession(project.root, transport, recordingHost(), {
      budgetUsd: 0.5,
      costOf: () => 0.6,
    });
    const summary = await session.runTurn("go", signal());
    expect(summary.stoppedBy).toBe("budget");
    expect(transport.requests()).toHaveLength(1);
    expect(session.spentUsd()).toBeCloseTo(0.6, 5);
  });

  it("does not touch the transport when the ceiling is already spent", async () => {
    const transport = scriptedTransport([textAnswer("alpha", "hola")]);
    const session = await hostSession(project.root, transport, recordingHost(), { budgetUsd: 0, costOf: () => 0.1 });
    const summary = await session.runTurn("go", signal());
    expect(summary.stoppedBy).toBe("budget");
    expect(transport.requests()).toHaveLength(0);
  });

  it("counts only what the price table says and lets a live /maxcost change apply", async () => {
    const transport = scriptedTransport([
      textAnswer("alpha", "uno"),
      textAnswer("alpha", "dos"),
    ]);
    const host = recordingHost();
    const session = await hostSession(project.root, transport, host, { costOf: () => 0.05 });
    await session.runTurn("uno", signal());
    expect(session.spentUsd()).toBeCloseTo(0.05, 5);
    session.setBudget(0.01);
    const second = await session.runTurn("dos", signal());
    expect(second.stoppedBy).toBe("budget");
    expect(transport.requests()).toHaveLength(1);
    expect(host.events().some((event: AgentEvent) => event.type === "request-done" && event.cachedTokens === 0)).toBe(true);
  });
});

describe("cache-aware pricing", () => {
  it("bills cached input at 10 % and reports the savings", () => {
    const plain = estimateCallCostUsd("anthropic/claude-sonnet-4-6", 1_000_000, 0);
    const cached = estimateCallCostUsdCached("anthropic/claude-sonnet-4-6", 1_000_000, 0, 900_000);
    expect(plain).toBeCloseTo(3, 5);
    expect(cached).toBeCloseTo(3 * 0.1 + 0.1 * 3 * 0.9, 5);
    expect(estimateCacheSavingsUsd("anthropic/claude-sonnet-4-6", 1_000_000, 900_000)).toBeCloseTo(2.43, 5);
    expect(estimateCacheSavingsUsd("groq/qwen/qwen3.8-27b", 1_000_000, 900_000)).toBe(0);
  });
});

describe("project_map", () => {
  let project: TempProject;
  beforeEach(async () => {
    project = await createTempProject({
      "src/a.ts": "export const a = 1;\nexport function helper() { return a; }\n",
      "src/deep/b.py": "def main():\n    return 1\n",
      "README.md": "# demo\n",
    });
    await mkdir(join(project.root, "src", "deep"), { recursive: true });
    await writeFile(join(project.root, "src", "deep", "b.py"), "def main():\n    return 1\n");
  });
  afterEach(async () => {
    await project.cleanup();
  });

  it("lists files with line counts and exported symbols inside a character budget", async () => {
    const map = await buildRepoMap({ root: project.root, signal: signal() }, { maxChars: 2_000 });
    expect(map.files).toBeGreaterThanOrEqual(3);
    expect(map.text).toContain("src/a.ts");
    expect(map.text).toContain("helper");
    expect(map.text.length).toBeLessThanOrEqual(2_100);
  });

  it("is offered to the model as a read tool", async () => {
    const registry = createToolRegistry({
      deny: await createDenyContext(project.root),
      ledger: createFileLedger(),
      grants: createGrantStore(),
      shell: { kind: "bash", label: "/bin/bash" },
    });
    const tool = registry.find("map");
    expect(tool?.name).toBe("project_map");
    const context = createSessionToolContext(
      { kind: "host", root: project.root, shellLabel: "/bin/bash", run: async () => ({ kind: "ran", result: { exitCode: 0, timedOut: false, interrupted: false, output: "", droppedBytes: 0, ms: 1 } }) },
      { redactor: { redact: (t) => t, redactCommandOutput: (t) => t, longestSecret: 0 }, signal: () => signal(), mode: () => "ask", outBudgetChars: () => 8_000, onOutputLine: () => undefined },
      project.root,
    );
    const result = await tool?.execute({}, context);
    expect(result?.ok).toBe(true);
    expect(result?.content).toContain("src/a.ts");
  });
});
