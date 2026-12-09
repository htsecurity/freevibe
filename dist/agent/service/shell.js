/**
 * The user's own `!command` (web spec §1.2 shell.ts, D22), shared by the TUI and the web. It runs on the
 * session's executor (the host or the sandbox), never in a chat-only workspace. Its output is redacted
 * like any command output; it reaches the model (as a note on the next message) only for a plain
 * read-only command without expansions or a denied name, because anything else may print secrets the
 * redactor does not know. Moved from AppController.shell with the same words to the model.
 */
import { deniedByName } from "../fs/deny.js";
import { classifyCommand } from "../permissions/classify.js";
import { redactOutput } from "./event-redact.js";
/** How long a `!` command may run. */
export const SHELL_TIMEOUT_MS = 120_000;
/** Characters of the output the model's note carries. */
const NOTE_OUTPUT_CHARS = 8_000;
/** Shell expansions that could read more than the command names. */
const EXPANDS = /[~$*?[\]{}]/u;
export async function runUserShell(input) {
    if (input.chatOnly)
        return { kind: "chat-only" };
    const { command, executor, redactor } = input;
    const result = await input.activity((signal) => executor.run({ command, cwd: executor.root, signal, timeoutMs: SHELL_TIMEOUT_MS }));
    if (result.kind !== "ran")
        return { kind: "not-run" };
    redactor.refresh();
    // The output the user sees and the note the model gets: a key split by an invisible character too (SEC-02).
    const output = redactOutput(result.result.output, redactor);
    const classification = classifyCommand(command, { root: executor.root, shell: input.classifierShell });
    const safe = classification.level === "auto" && !classification.compound && !classification.invisible && !deniedByName(command) && !EXPANDS.test(command);
    const note = safe ? `User ran this command: ${redactor.redact(command)}\nRedacted output:\n${output.slice(0, NOTE_OUTPUT_CHARS)}` : undefined;
    return { kind: "ran", output, network: classification.network, ...(note === undefined ? {} : { note }) };
}
