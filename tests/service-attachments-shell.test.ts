/**
 * attachments.ts and shell.ts (web spec §1.2, S3): the `@file` attachments and the `!command` rules both
 * clients share, moved out of AppController with the same words to the model. Attachments: 50 KB in all,
 * confined to the project, never a denied or binary file, redacted. Shell: refused in chat-only; the
 * output reaches the model (as the next turn's note) only for a plain read-only command.
 */
import { describe, expect, it } from "vitest";
import type { ExecOutcome, HostExecutor } from "../src/agent/sandbox/types.js";
import { ATTACHMENT_BUDGET_BYTES, collectAttachments } from "../src/agent/service/attachments.js";
import { runUserShell } from "../src/agent/service/shell.js";
import type { Redactor } from "../src/agent/types.js";
import { createTempProject } from "./helpers/temp-project.js";

const SECRET = "sk-live-SECRET123456789";
const redactor: Redactor & { refresh(): void } = {
  redact: (text) => text.replaceAll(SECRET, "[redacted]"),
  redactCommandOutput: (text) => text.replaceAll(SECRET, "[redacted]"),
  longestSecret: SECRET.length,
  refresh: () => undefined,
};

describe("collectAttachments", () => {
  it("attaches project files as the controller did, redacted, and names the ones it cannot attach", async () => {
    const project = await createTempProject({ "notes.txt": `hola ${SECRET}\n`, "dir/my file.md": "# t\n", ".env": "A=1\n", "bin.dat": "\u0000\u0001\u0002" });
    try {
      const result = await collectAttachments(`mira @notes.txt y @"dir/my file.md" y @.env y @bin.dat y @../fuera.txt y @nada.txt`, { root: project.root, redactor });
      expect(result.blocks).toEqual(["User-attached file notes.txt:\nhola [redacted]\n", "User-attached file dir/my file.md:\n# t\n"]);
      expect(result.failed).toEqual([".env", "bin.dat", "../fuera.txt", "nada.txt"]);
    } finally {
      await project.cleanup();
    }
  });

  it("stops at the 50 KB budget", async () => {
    const big = "a".repeat(ATTACHMENT_BUDGET_BYTES);
    const project = await createTempProject({ "big.txt": big, "small.txt": "x" });
    try {
      const result = await collectAttachments("@big.txt @small.txt", { root: project.root, redactor });
      expect(result.blocks).toHaveLength(1);
      expect(result.failed).toEqual([]);
    } finally {
      await project.cleanup();
    }
  });
});

function executor(output: string, ran = true): { executor: HostExecutor; commands: string[] } {
  const commands: string[] = [];
  const run = async (request: { readonly command: string }): Promise<ExecOutcome> => {
    commands.push(request.command);
    return ran ? { kind: "ran", result: { output, exitCode: 0, timedOut: false, interrupted: false, droppedBytes: 0, ms: 1 } } : { kind: "refused", failure: { kind: "no-engine" } };
  };
  return { executor: { kind: "host", root: "/p", shellLabel: "/bin/bash", run }, commands };
}

const activity = <T>(work: (signal: AbortSignal) => Promise<T>): Promise<T> => work(new AbortController().signal);

describe("runUserShell", () => {
  it("refuses in chat-only without running anything", async () => {
    const { executor: exec, commands } = executor("x");
    expect(await runUserShell({ command: "ls", executor: exec, redactor, classifierShell: "bash", chatOnly: true, activity })).toEqual({ kind: "chat-only" });
    expect(commands).toEqual([]);
  });

  it("a plain read-only command: redacted output, and the note for the model", async () => {
    const { executor: exec } = executor(`a.txt ${SECRET}\n`);
    const outcome = await runUserShell({ command: "ls", executor: exec, redactor, classifierShell: "bash", chatOnly: false, activity });
    expect(outcome).toEqual({ kind: "ran", output: "a.txt [redacted]\n", network: false, note: "User ran this command: ls\nRedacted output:\na.txt [redacted]\n" });
  });

  it("any other command keeps its output out of the model's context", async () => {
    const { executor: exec } = executor("ok\n");
    for (const command of ["cat .env", "ls ~", "rm -rf build"]) {
      const outcome = await runUserShell({ command, executor: exec, redactor, classifierShell: "bash", chatOnly: false, activity });
      expect(outcome).toMatchObject({ kind: "ran" });
      expect(outcome).not.toHaveProperty("note");
    }
  });

  it("says when the command did not run", async () => {
    const { executor: exec } = executor("", false);
    expect(await runUserShell({ command: "ls", executor: exec, redactor, classifierShell: "bash", chatOnly: false, activity })).toEqual({ kind: "not-run" });
  });

  it("flags a network command", async () => {
    const { executor: exec } = executor("");
    expect(await runUserShell({ command: "curl https://example.org", executor: exec, redactor, classifierShell: "bash", chatOnly: false, activity })).toMatchObject({ network: true });
  });
});
