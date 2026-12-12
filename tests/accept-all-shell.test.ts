/**
 * Accept all on the host fails closed outside a shell the classifier reads (review 2026-12-11, MEDIUM),
 * as Full does (review C-BYP-1): zsh, fish or a renamed PowerShell under an `sh` override, PowerShell,
 * or a session shell that differs from the tool's, ask for every command the look-up list does not run.
 */
import { describe, expect, it } from "vitest";
import { createGrantStore } from "../src/agent/permissions/grants.js";
import type { HostExecutor } from "../src/agent/sandbox/types.js";
import { createRunCommandTool } from "../src/agent/tools/run-command.js";
import type { HostToolContext, Redactor } from "../src/agent/types.js";

const ROOT = "/fake-project-root";
const passthrough: Redactor = { redact: (text) => text, redactCommandOutput: (text) => text, longestSecret: 0 };
const ORIGIN = { provider: "alpha", model: "alpha-coder" } as const;
const executor = (shellLabel: string): HostExecutor => ({ kind: "host", root: ROOT, shellLabel, run: () => Promise.reject(new Error("never runs")) });
const context = (shellLabel: string): HostToolContext =>
  ({ root: ROOT, signal: new AbortController().signal, mode: "accept-all", outBudgetChars: 8_000, redactor: passthrough, executor: executor(shellLabel) });

const COMMANDS = ["git commit -m wip", "npm install left-pad", "noglob rm -rf src", "repeat 1 rm -rf src"];

describe("Accept all reads only the shells it knows", () => {
  it("bash runs a plain command unasked", async () => {
    const tool = createRunCommandTool({ grants: createGrantStore(), shell: { kind: "bash", label: "bash" } });
    expect((await tool.prepare({ command: "git commit -m wip" }, context("bash"), ORIGIN)).permission).toBeUndefined();
  });

  it("/bin/sh is read like bash", async () => {
    const tool = createRunCommandTool({ grants: createGrantStore(), shell: { kind: "sh", path: "/bin/sh", label: "sh" } });
    expect((await tool.prepare({ command: "git commit -m wip" }, context("sh"), ORIGIN)).permission).toBeUndefined();
  });

  it.each(["/bin/zsh", "/usr/local/bin/fish", "/usr/local/bin/mypwsh"])("an override to %s asks for everything", async (file) => {
    const tool = createRunCommandTool({ grants: createGrantStore(), shell: { kind: "sh", path: file, label: "sh" } });
    for (const command of COMMANDS) expect((await tool.prepare({ command }, context("sh"), ORIGIN)).permission?.kind).toBe("command");
  });

  it("PowerShell asks for everything", async () => {
    const tool = createRunCommandTool({ grants: createGrantStore(), shell: { kind: "pwsh", label: "PowerShell 7" } });
    for (const command of ["git commit -m wip", "Format-Volume -DriveLetter D", "ls src/*.ts"]) {
      expect((await tool.prepare({ command }, context("PowerShell 7"), ORIGIN)).permission?.kind).toBe("command");
    }
  });

  it("a session shell that is not the tool's asks", async () => {
    const tool = createRunCommandTool({ grants: createGrantStore(), shell: { kind: "bash", label: "bash" } });
    expect((await tool.prepare({ command: "git commit -m wip" }, context("PowerShell 7"), ORIGIN)).permission?.kind).toBe("command");
  });
});

/** What the card says when Accept all still asks for a command that is not red (owner-facing, es and en). */
async function reasonsFor(command: string, shellLabel = "bash", tool = createRunCommandTool({ grants: createGrantStore(), shell: { kind: "bash", label: "bash" } })) {
  const prepared = await tool.prepare({ command }, context(shellLabel), ORIGIN);
  const permission = prepared.permission;
  if (permission?.kind !== "command") throw new Error(`no card for ${command}`);
  return { es: permission.classification.reasons.map((reason) => reason.es).join(" | "), en: permission.classification.reasons.map((reason) => reason.en).join(" | ") };
}

describe("the Accept all card says why it still asks", () => {
  it.each(["echo 'touch x' | bash", "FLAGS=-rf; rm $FLAGS build", "node x.js \"$PWD/out\""])("unread text or a computed argument: %s", async (command) => {
    const { es, en } = await reasonsFor(command);
    expect(es).toContain("Aceptar todo pregunta: freevibe no puede leer");
    expect(en).toContain("Accept all asks: freevibe cannot read");
  });

  it("a shell it does not read", async () => {
    const tool = createRunCommandTool({ grants: createGrantStore(), shell: { kind: "pwsh", label: "PowerShell 7" } });
    const { es, en } = await reasonsFor("git commit -m wip", "PowerShell 7", tool);
    expect(es).toContain("Aceptar todo solo lee órdenes de bash y /bin/sh");
    expect(en).toContain("Accept all only reads bash and /bin/sh commands");
  });

  it("a red command keeps its own reason and gets no extra line", async () => {
    const { es } = await reasonsFor("rm -rf build");
    expect(es).toContain("borra archivos sin papelera");
    expect(es).not.toContain("Aceptar todo");
  });
});
