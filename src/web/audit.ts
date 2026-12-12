/**
 * SC-18 audit log: `~/.freevibe/app-audit.jsonl`, one JSON line per event, file 0600 in a 0700 folder,
 * rotated to `.1` at 5 MB. Every string loses terminal sequences, passes the plane's redactor and loses
 * any control character left. A write
 * that fails is reported to `onError` and never breaks the request it records.
 */
import { appendFile, chmod, mkdir, rename, stat } from "node:fs/promises";
import { dirname } from "node:path";
import type { ModeChange } from "../agent/service/mode-control.js";
import type { SandboxAuditLine } from "./project/sandbox-desk.js";
import { stripControl, stripTerminal } from "../lib/sanitize.js";

export const AUDIT_MAX_BYTES = 5 * 1024 * 1024;

export type AuditEvent =
  | "auth.mint" | "auth.exchange" | "auth.logout" | "token.show" | "token.rotate" | "settings.change"
  | "project.open" | "project.close" | "fs.new-project" | "prompt.answer"
  | "key.add" | "key.remove" | "provider.custom.add" | "provider.custom.remove" | "provider.test" | "configure.apply" | "ide.apply" | "shutdown"
  /** S6, SC-19: a `!` from the browser, accepted or refused (the command redacted). */
  | "shell.run" | "shell.refused"
  /** S6-R1-02, SC-18: the mode turned to Auto or Full (menu, /modo, Shift+Tab, Full consent, leaving the sandbox). */
  | "mode.change"
  | "catalog.update" | "local.pull"
  /** S9B-R1-01, SC-18, D22: sandbox exec and rerun from the browser (the command redacted), run or refused; on, off and network. */
  | "sandbox.exec" | "sandbox.exec.refused" | "sandbox.on" | "sandbox.off" | "sandbox.network"
  /** Arena (design "Web"): a run started from the browser, or refused, with its models and check command (redacted). */
  | "arena.start" | "arena.start.refused"
  /** Arena AI judge (judge-design "Web"): a verdict saved, or a judge refused or failed, with its model, reason and cost. */
  | "arena.judge" | "arena.judge.refused";
export type AuditValue = string | number | boolean;

export interface AuditLog {
  write(event: AuditEvent, fields: Readonly<Record<string, AuditValue>>): Promise<void>;
  /** Resolves once every write queued so far has settled. */
  flush(): Promise<void>;
}

export interface AuditOptions {
  readonly file: string;
  readonly redact: (text: string) => string;
  readonly clock?: () => number;
  readonly maxBytes?: number;
  readonly onError?: (error: unknown) => void;
}

function cleanFields(fields: Readonly<Record<string, AuditValue>>, redact: (text: string) => string): Record<string, AuditValue> {
  return Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, typeof value === "string" ? stripControl(redact(stripTerminal(value))) : value]));
}

async function sizeOf(file: string): Promise<number> {
  try {
    return (await stat(file)).size;
  } catch {
    return 0;
  }
}

export function createAuditLog(options: AuditOptions): AuditLog {
  const clock = options.clock ?? Date.now;
  const maxBytes = options.maxBytes ?? AUDIT_MAX_BYTES;
  let queue: Promise<void> = Promise.resolve();

  async function append(line: string): Promise<void> {
    await mkdir(dirname(options.file), { recursive: true, mode: 0o700 });
    if ((await sizeOf(options.file)) + Buffer.byteLength(line) > maxBytes) await rename(options.file, `${options.file}.1`).catch(() => undefined);
    await appendFile(options.file, line, { mode: 0o600 });
    await chmod(options.file, 0o600);
  }

  return {
    write(event, fields) {
      const line = `${JSON.stringify({ at: clock(), event, ...cleanFields(fields, options.redact) })}\n`;
      queue = queue.then(() => append(line)).catch((error: unknown) => options.onError?.(error));
      return queue;
    },
    flush: () => queue,
  };
}

/** SC-18: a project's sandbox turned on or off, or changed its network (the desk's own outcomes). */
export function auditSandbox(audit: AuditLog, pid: string, line: SandboxAuditLine): void {
  void audit.write(line.event, { pid, ...line.fields });
}

/** SC-18: a mode change is audited when it turns the session to Auto, Full or Accept all (the modes that run unasked). */
export function auditModeChange(audit: AuditLog, pid: string, change: ModeChange): void {
  if (change.to !== "auto" && change.to !== "full" && change.to !== "accept-all") return;
  void audit.write("mode.change", { pid, from: change.from, to: change.to, via: change.via, by: change.by ?? "unknown" });
}
