/**
 * Everything `freevibe arena` touches outside itself, behind one interface so tests drive it with the
 * offline gateway and fake streams: the folder and trust gate, the gateway and model list, the terminal,
 * signals and the clock. `systemArenaIo()` is the real one.
 */
import { startEmbeddedGateway, type EmbeddedGateway } from "../agent/gateway/embedded.js";
import { startArena } from "../arena/index.js";
import { readAppState, trustProject, type AppState } from "../app/app-state.js";
import { inspectFolder, type FolderCheck } from "../app/trust.js";
import { freevibePaths } from "../lib/paths.js";
import { confirmOrInterrupt, isInteractive, openUrl, type ConfirmOutcome } from "../lib/term.js";
import { discoverAllReadyModels, type LiveModelInfo } from "../providers/live-catalog.js";

/** A stream the arena writes to (process.stdout, a test's capture). */
export interface ArenaStream {
  write(text: string): unknown;
  readonly isTTY?: boolean;
  readonly columns?: number;
  readonly rows?: number;
  on?(event: "resize", listener: () => void): unknown;
  off?(event: "resize", listener: () => void): unknown;
}

export interface GatewayLease {
  readonly gateway: EmbeddedGateway;
  readonly close: () => Promise<void>;
  /** Opens one lane's own gateway on the same runtime and local settings (default: the engine's). */
  readonly laneGateway?: (shared: EmbeddedGateway) => Promise<EmbeddedGateway>;
}

export interface ArenaIo {
  readonly stdout: ArenaStream;
  readonly stderr: ArenaStream;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly platform: NodeJS.Platform;
  readonly cwd: () => string;
  /** stdin and stdout are a terminal and this is not CI: a question can be asked. */
  readonly interactive: () => boolean;
  /** Asks a yes/no question (default No). Ctrl+C comes back as "interrupted"; Ctrl+D or the end of input as "no". */
  readonly confirm: (question: string) => Promise<ConfirmOutcome>;
  readonly now: () => number;
  readonly folder: (cwd: string) => Promise<FolderCheck>;
  readonly appState: () => Promise<AppState>;
  readonly trust: (root: string) => Promise<AppState>;
  readonly gateway: (state: AppState) => Promise<GatewayLease>;
  readonly liveModels: (gateway: EmbeddedGateway) => Promise<readonly LiveModelInfo[]>;
  readonly startArena: typeof startArena;
  readonly openUrl: (url: string) => Promise<boolean>;
  /** Registers a SIGINT/SIGTERM handler; returns the function that removes it. */
  readonly onInterrupt: (handler: () => void) => () => void;
  /** Resolves when the user asks to stop a long wait (Ctrl+C), for `arena open`. */
  readonly waitForInterrupt: () => Promise<void>;
  /** Leaves at once (a second Ctrl+C while the lanes wind down). */
  readonly exit: (code: number) => void;
}

function onInterrupt(handler: () => void): () => void {
  process.on("SIGINT", handler);
  process.on("SIGTERM", handler);
  return () => {
    process.off("SIGINT", handler);
    process.off("SIGTERM", handler);
  };
}

export function systemArenaIo(): ArenaIo {
  return {
    stdout: process.stdout,
    stderr: process.stderr,
    env: process.env,
    platform: process.platform,
    cwd: () => process.cwd(),
    interactive: isInteractive,
    confirm: (question) => confirmOrInterrupt(question, false),
    now: Date.now,
    folder: (cwd) => inspectFolder(cwd, true),
    appState: readAppState,
    trust: trustProject,
    gateway: async (state) => {
      const local = { numCtx: state.localNumCtx, thinking: state.thinking };
      const gateway = await startEmbeddedGateway({ local });
      return { gateway, close: () => gateway.close(), laneGateway: (shared) => startEmbeddedGateway({ load: async () => shared.runtime(), local }) };
    },
    liveModels: (gateway) => discoverAllReadyModels(gateway.runtime(), { localInfo: gateway.localInfo(), marketCacheDir: freevibePaths().cache }).catch(() => []),
    startArena,
    openUrl,
    onInterrupt,
    waitForInterrupt: () => new Promise((resolve) => {
      const remove = onInterrupt(() => {
        remove();
        resolve();
      });
    }),
    exit: (code) => {
      process.exit(code);
    },
  };
}
