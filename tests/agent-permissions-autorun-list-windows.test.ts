/**
 * The auto-run list (classify.ts autoRun: ls, dir, cd, pwd…) on Windows, simulated on every OS by
 * mocking node:path as path.win32 and setting process.platform to win32 (review W2, 2026-12-07). The list
 * runs in every mode, Ask included. Its inside check resolved arguments with path.win32, which reads the
 * drive-relative `C:Users` as `<root>\Users` and the rooted `/work/proj/src` as on the project's drive,
 * while Git Bash decides where both land (drive C's own current folder, its MSYS2 root). Fail closed:
 * on win32 an argument with `:` or a leading `/` is not on the list, so these ask.
 */
import type * as NodePath from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";

vi.mock("node:path", async () => {
  const real = await vi.importActual<typeof NodePath>("node:path");
  return { ...real.win32, default: real.win32, win32: real.win32, posix: real.posix };
});

const realPlatform = process.platform;
Object.defineProperty(process, "platform", { value: "win32" });
afterAll(() => {
  Object.defineProperty(process, "platform", { value: realPlatform });
});

const { classifyCommand } = await import("../src/agent/permissions/classify.js");
const { commandDecision } = await import("../src/agent/permissions/policy.js");
const { createGrantStore } = await import("../src/agent/permissions/grants.js");

const ROOT = "C:\\work\\proj";
const scope = { shell: "bash", root: ROOT, projectPackages: new Set<string>(), fullGrammar: true } as const;
const passthrough = { redact: (text: string) => text, redactCommandOutput: (text: string) => text, longestSecret: 0 };
const executor = { kind: "host", root: ROOT, shellLabel: "Git Bash", run: () => Promise.reject(new Error("never runs")) } as const;

/** What Ask mode does with the command: only the auto-run list runs there. */
function askModeDecision(command: string): string {
  const classification = classifyCommand(command, scope);
  const context = { root: ROOT, signal: new AbortController().signal, mode: "ask", outBudgetChars: 8000, redactor: passthrough, executor } as const;
  return commandDecision({ context, command, classification, grants: createGrantStore(), projectChanged: false }).kind;
}

describe("the auto-run list on Windows (simulated)", () => {
  it.each([
    "ls C:Users",
    "ls -la C:Users/runneradmin/.ssh",
    "cd C:Windows && ls -R",
    "dir C:Users",
    "ls C:/Users",
    "ls C:/work/proj/src",
    "ls /work/proj/src",
    "ls /c/Users",
    "cd /work/proj/src && ls",
  ])("%s asks", (command) => {
    expect(askModeDecision(command)).toBe("ask");
  });

  it.each(["ls src", "ls -la src", "cd src && ls", "pwd", "ls"])("%s still runs (control)", (command) => {
    expect(askModeDecision(command)).toBe("run");
  });
});

/**
 * The classifier's half of Full mode on Windows (review R2-2): Full runs a command unasked only when the
 * grammar accepts it AND the classifier calls it known-local (policy.ts fullRuns). The grammar accepted
 * these on a real disk, so the classification is given `fullGrammar: true` here and the classifier alone
 * must make them ask. Documents may be redirected (`D:\Docs`), reached through `My Documents` or localized.
 */
function fullModeDecision(root: string, command: string): string {
  const classification = { ...classifyCommand(command, { ...scope, root, fullGrammar: false }), fullGrammar: true };
  const context = { root, signal: new AbortController().signal, mode: "full", outBudgetChars: 8000, redactor: passthrough, executor: { ...executor, root } } as const;
  return commandDecision({ context, command, classification, grants: createGrantStore(), projectChanged: false }).kind;
}

describe("Full mode on Windows: PowerShell's module and profile folders ask wherever they sit (simulated)", () => {
  const HOME = "C:\\Users\\u";
  it.each([
    [HOME, "cp src/a.ts 'My Documents/PowerShell/Modules/x.psm1'"],
    [HOME, "cp src/a.ts 'My Documents/WindowsPowerShell/Modules/x.psm1'"],
    [HOME, "cp src/a.ts OneDrive/Documentos/WindowsPowerShell/Modules/x.psm1"],
    ["D:\\Docs", "cp src/a.ts PowerShell/Modules/x/x.psm1"],
    ["D:\\Docs", "mkdir -p PowerShell/Modules/x && cp src/a.ts PowerShell/Modules/x/x.psm1"],
  ])("root %s: %s asks", (root, command) => {
    expect(fullModeDecision(root, command)).toBe("ask");
  });

  it.each([
    ["D:\\Docs", "cp src/a.ts src/b.ts"],
    ["D:\\Docs", "mkdir -p Modules/x && cp src/a.ts Modules/x/x.psm1"],
    [ROOT, "cp src/a.ts src/powershell.ts"],
  ])("control, root %s: %s still runs", (root, command) => {
    expect(fullModeDecision(root, command)).toBe("run");
  });
});
