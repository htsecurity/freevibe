/**
 * S2 review 3 (S2-R3-01..04) and the plugin review's shell-pattern examples (PENDIENTE "S2 automated
 * security finding"): before slice C each of these ran unasked in Full (variables holding a glob, a
 * `$(…)` inside double quotes, an ANSI-C quote that desyncs the tokenizer, PowerShell wildcards). Full
 * now runs a command unasked only when the closed grammar accepts the raw string and the classifier
 * raises nothing, so every probe must ask, with the default home and with a moved FREEVIBE_HOME. The
 * controls prove the decision is the real Full one (`fullGrammar: true`), so the probes cannot pass
 * because the grammar was never consulted. The rows are the reviewer's case files, kept as a fixture.
 */
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { classifyCommand, type ClassifierShell } from "../src/agent/permissions/classify.js";
import { createGrantStore } from "../src/agent/permissions/grants.js";
import { commandDecision } from "../src/agent/permissions/policy.js";
import type { HostExecutor } from "../src/agent/sandbox/types.js";
import type { HostToolContext, Redactor } from "../src/agent/types.js";
import { createFullModeProject } from "./helpers/full-mode-project.js";

const PROBES = z
  .object({ bash: z.array(z.string()).min(100), powershell: z.array(z.string()).min(8), controls: z.array(z.string()).min(1) })
  .strict()
  .parse(JSON.parse(readFileSync(new URL("./fixtures/s2-r3-full-probes.json", import.meta.url), "utf8")));

const fixture = createFullModeProject();
const movedHome = realpathSync(mkdtempSync(path.join(tmpdir(), "fvdata-")));
const savedHome = process.env.FREEVIBE_HOME;
afterAll(() => {
  fixture.cleanup();
  rmSync(movedHome, { recursive: true, force: true });
  if (savedHome === undefined) delete process.env.FREEVIBE_HOME;
  else process.env.FREEVIBE_HOME = savedHome;
});

const passthrough: Redactor = { redact: (text) => text, redactCommandOutput: (text) => text, longestSecret: 0 };

function decideFull(command: string, shell: ClassifierShell): string {
  const executor: HostExecutor = { kind: "host", root: fixture.root, shellLabel: shell === "bash" ? "bash" : "powershell", run: () => Promise.reject(new Error("never runs")) };
  const context: HostToolContext = { root: fixture.root, signal: new AbortController().signal, mode: "full", outBudgetChars: 8_000, redactor: passthrough, executor };
  const classification = classifyCommand(command, { shell, root: fixture.root, projectPackages: fixture.packages, fullGrammar: shell === "bash" });
  return commandDecision({ context, command, classification, grants: createGrantStore(), projectChanged: false }).kind;
}

const HOMES = [
  ["default home", (): void => { delete process.env.FREEVIBE_HOME; }],
  ["moved FREEVIBE_HOME", (): void => { process.env.FREEVIBE_HOME = movedHome; }],
] as const;

describe.each(HOMES)("Full with the %s", (_name, useHome) => {
  it.each(PROBES.controls)("control runs unasked: %s", (command) => {
    useHome();
    expect(decideFull(command, "bash")).toBe("run");
  });

  it.each(PROBES.bash)("asks: %s", (command) => {
    useHome();
    expect(decideFull(command, "bash")).toBe("ask");
  });
});

describe("Full under PowerShell (S2-R3-04)", () => {
  it.each(PROBES.powershell)("asks: %s", (command) => {
    delete process.env.FREEVIBE_HOME;
    expect(decideFull(command, "powershell")).toBe("ask");
  });
});
