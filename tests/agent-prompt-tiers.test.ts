/**
 * A1 item 2: system prompt tiers. The compact profile stays for tiny windows; a standard profile for
 * W ≥ 32k adds plan / verify-names / build-and-test / no-unverified-claims / keep-going / summary rules;
 * paid and large-window models are not told they run on tight free limits.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { STANDARD_WINDOW_MIN, isStandardProfile } from "../src/agent/context.js";
import { PROMPT_MAX_CHARS, STANDARD_PROMPT_MAX_CHARS, buildSystemPrompt, promptChars, type PromptEnvironment } from "../src/agent/prompt.js";
import type { HostExecutor } from "../src/agent/sandbox/types.js";
import type { PermissionMode, ToolDef } from "../src/agent/types.js";
import { hostSession, recordingHost, scriptedTransport, textAnswer } from "./helpers/agent-fixtures.js";
import { fakeSandboxExecutor } from "./helpers/fake-sandbox-executor.js";
import { createTempProject, type TempProject } from "./helpers/temp-project.js";

const host: HostExecutor = {
  kind: "host",
  root: "/p",
  shellLabel: "/bin/zsh",
  run: async () => ({ kind: "ran", result: { exitCode: 0, timedOut: false, interrupted: false, output: "", droppedBytes: 0, ms: 1 } }),
};

const ENV: PromptEnvironment = { folder: "~/proj", gitRepo: true, os: "macOS (Darwin 27.0.0)", shell: "/bin/zsh", nodeVersion: "v22.1.0", packageManager: "pnpm", date: "2026-12-06" };
const WORST_ENV: PromptEnvironment = { folder: "f".repeat(200), gitRepo: false, os: "o".repeat(200), shell: "s".repeat(200), nodeVersion: "n".repeat(200), packageManager: "p".repeat(200), date: "d".repeat(200) };
const MODES: readonly PermissionMode[] = ["ask", "auto-edit", "plan"];
const LANGS = ["es", "en"] as const;
const FREE_LIMITS = "free limits";

const rulesOf = (system: string): readonly string[] => system.slice(system.indexOf("<rules>"), system.indexOf("</rules>")).split("\n").filter((line) => line.startsWith("- "));

describe("profile choice", () => {
  it("standard from 32k up; unknown windows stay on the full profile", () => {
    expect(STANDARD_WINDOW_MIN).toBe(32_768);
    expect(isStandardProfile(undefined)).toBe(false);
    expect(isStandardProfile(16_384)).toBe(false);
    expect(isStandardProfile(32_768)).toBe(true);
    expect(isStandardProfile(200_000)).toBe(true);
  });
});

describe("standard profile", () => {
  const standard = buildSystemPrompt({ lang: "en", executor: host, mode: "ask", environment: ENV, compact: false, standard: true });
  const full = buildSystemPrompt({ lang: "en", executor: host, mode: "ask", environment: ENV, compact: false });

  it("adds the plan, verify-names, build/test, verified-claims, keep-going and summary rules", () => {
    const rules = rulesOf(standard).join("\n");
    expect(rules).toMatch(/short plan/u);
    expect(rules).toMatch(/npm view/u);
    expect(rules).toMatch(/never guess/iu);
    expect(rules).toMatch(/build or tests/u);
    expect(rules).toMatch(/saw it succeed/u);
    expect(rules).toMatch(/not verify/u);
    expect(rules).toMatch(/Keep going until/u);
    expect(rules).toMatch(/summary of what changed/u);
    expect(rulesOf(standard).length).toBeGreaterThan(rulesOf(full).length);
  });

  it("replaces the full profile's final-answer rule instead of contradicting it", () => {
    expect(standard).not.toContain("at most 6 lines");
    expect(full).toContain("at most 6 lines");
  });

  it("never tells a large-window model it is on tight free limits", () => {
    expect(standard).not.toContain(FREE_LIMITS);
    expect(buildSystemPrompt({ lang: "en", executor: host, mode: "ask", environment: ENV, compact: false, standard: true, freeModel: true })).not.toContain(FREE_LIMITS);
  });

  it("the compact flag still wins over standard", () => {
    const compact = buildSystemPrompt({ lang: "en", executor: host, mode: "ask", environment: ENV, compact: true, standard: true });
    expect(rulesOf(compact)).toHaveLength(6);
  });

  it("the worst case stays within STANDARD_PROMPT_MAX_CHARS with the real tool schemas budget", () => {
    const tools: readonly ToolDef[] = [{ type: "function", function: { name: "x", description: "y".repeat(PROMPT_MAX_CHARS - 1_742 - 80), parameters: { type: "object", properties: {} } } }];
    const { executor } = fakeSandboxExecutor({ promptNote: "n".repeat(350) });
    for (const mode of MODES) {
      for (const lang of LANGS) {
        for (const exec of [host, executor]) {
          const system = buildSystemPrompt({ lang, executor: exec, mode, environment: WORST_ENV, compact: false, standard: true });
          expect(promptChars(system, tools)).toBeLessThanOrEqual(STANDARD_PROMPT_MAX_CHARS);
        }
      }
    }
  });
});

describe("free-limits header", () => {
  it("is kept for free (or unknown) models on the full profile and dropped for paid ones", () => {
    const base = { lang: "en" as const, executor: host, mode: "ask" as const, environment: ENV, compact: false };
    expect(buildSystemPrompt(base)).toContain(FREE_LIMITS);
    expect(buildSystemPrompt({ ...base, freeModel: true })).toContain(FREE_LIMITS);
    expect(buildSystemPrompt({ ...base, freeModel: false })).not.toContain(FREE_LIMITS);
    expect(buildSystemPrompt({ ...base, compact: true, freeModel: false })).not.toContain(FREE_LIMITS);
  });
});

describe("the session picks the tier from its window and model", () => {
  let project: TempProject;
  beforeEach(async () => {
    project = await createTempProject();
  });
  afterEach(async () => {
    await project.cleanup();
  });

  const systemOf = async (overrides: Parameters<typeof hostSession>[3]): Promise<string> => {
    const transport = scriptedTransport([textAnswer("alpha", "hi")]);
    const session = await hostSession(project.root, transport, recordingHost(), overrides);
    await session.runTurn("hello", new AbortController().signal);
    const first = transport.requests()[0]?.messages[0];
    return first?.role === "system" ? first.content : "";
  };

  it("a 200k window gets the standard rules; 16k does not", async () => {
    expect(await systemOf({ window: () => 200_000 })).toMatch(/npm view/u);
    expect(await systemOf({ window: () => 16_384 })).not.toMatch(/npm view/u);
  });

  it("a paid model is not told about free limits", async () => {
    expect(await systemOf({ window: () => 16_384, freeModel: () => false })).not.toContain(FREE_LIMITS);
    expect(await systemOf({ window: () => 16_384, freeModel: () => true })).toContain(FREE_LIMITS);
  });
});
