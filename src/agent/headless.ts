import { markNotStarted, resolveShell, type ShellSpec } from "./exec/shell.js";
import type { EmbeddedGateway } from "./gateway/embedded.js";
import { createAgentSession } from "./loop.js";
import type { HostExecutor } from "./sandbox/types.js";
import type { SessionWriter } from "./session-store.js";
import type { AgentEvent, AgentHost, HistoryEntry, PermissionMode, TurnSummary } from "./types.js";
import type { Lang } from "../lib/lang.js";

export interface HeadlessOptions {
  readonly executor: HostExecutor;
  readonly gateway: EmbeddedGateway;
  readonly prompt: string;
  readonly lang: Lang;
  readonly shell?: ShellSpec;
  readonly allowEdits?: boolean;
  readonly allowCommands?: readonly string[];
  readonly model?: string;
  readonly mode?: PermissionMode;
  readonly signal?: AbortSignal;
  readonly stepCap?: number;
  readonly emit?: (event: AgentEvent) => void;
  readonly history?: readonly HistoryEntry[];
  readonly writer?: Pick<SessionWriter, "append" | "recordTurn">;
}

export interface HeadlessResult {
  readonly code: number;
  readonly summary: TurnSummary;
}

export async function runHeadless(options: HeadlessOptions): Promise<HeadlessResult> {
  const { gateway } = options;
  const exactCommands = new Set(options.allowCommands ?? []);
  let refused = false;
  let windowRequested = false;
  const executor: HostExecutor = {
    ...options.executor,
    async run(request) {
      if (exactCommands.has(request.command)) return options.executor.run(request);
      refused = true;
      return { kind: "ran", result: markNotStarted({ exitCode: null, timedOut: false, interrupted: false, output: "Headless mode requires explicit permission for this exact command.", droppedBytes: 0, ms: 0 }) };
    },
  };
  const host: AgentHost = {
    emit(event) {
      if (event.type === "tool-end" && event.declined) refused = true;
      if (event.type === "answer" && event.privacy === "local" && !windowRequested) {
        windowRequested = true;
        void gateway.refreshLocalWindow();
      }
      options.emit?.(event);
    },
    async askPermission(request) {
      if (request.kind === "file" ? options.allowEdits === true : exactCommands.has(request.command)) return { kind: "allow" };
      refused = true;
      return { kind: "deny", note: "This action was not allowed. Continue with the permitted actions only." };
    },
    async ask() {
      return { kind: "stop" };
    },
  };
  const runtime = gateway.runtime();
  const session = await createAgentSession({
    executor,
    host,
    transport: gateway.transport,
    upstream: gateway.upstream,
    globalSecrets: gateway.secrets(),
    lang: options.lang,
    model: options.model,
    mode: options.mode === "plan" ? "plan" : "ask",
    shell: options.shell ?? resolveShell(),
    stepCap: options.stepCap,
    history: options.history,
    writer: options.writer,
    bench: gateway.bench,
    localAvailable: () => gateway.localInfo()?.capabilities.includes("tools") ?? false,
    window: gateway.localWindow,
    privacyOf(id) {
      const provider = runtime.catalog.providers.find(({ id: providerId }) => id === providerId);
      return provider?.kind === "local" ? "local" : provider?.privacy.trainsOnFreeTier ?? "unknown";
    },
  });
  try {
    const summary = await session.runTurn(options.prompt, options.signal ?? new AbortController().signal);
    if (summary.stoppedBy === "quota") return { code: 4, summary };
    if (refused) return { code: 3, summary };
    return { code: summary.stoppedBy === "done" ? 0 : 1, summary };
  } finally {
    session.close();
  }
}
