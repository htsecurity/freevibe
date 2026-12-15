/**
 * One live web project (web spec §1.7): its own EmbeddedGateway (own SingleFlight, random loopback port,
 * ephemeral token), its presence marker and write epoch (D11, F4), and its AgentService with the web
 * session driver. It knows when it is idle (no activity, no pending prompt, no queued input), how many
 * streams watch it, and how to park (keeping the session id, the tracker state, the related epochs and
 * a stat fingerprint of the tree) and close. A chat-only workspace has no marker and no epoch; its temp
 * folder is removed when it closes.
 */
import type { ModeChange } from "../agent/service/mode-control.js";
import type { SandboxAuditLine } from "./project/sandbox-desk.js";
import type { openPersistentSandbox } from "../agent/sandbox/manager.js";
import { createHash } from "node:crypto";
import { rm } from "node:fs/promises";
import type { EmbeddedGateway } from "../agent/gateway/embedded.js";
import type { ChangeTrackerState } from "../agent/permissions/changes.js";
import type { SeqEvent } from "../agent/service/service-event.js";
import type { AppState } from "../app/app-state.js";
import type { Lang } from "../lib/lang.js";
import { hasSubmission } from "./project/parallel-lifecycle.js";
import { markProject, type ProjectPresence } from "../lib/project-presence.js";
import { treeFingerprint, type TreeFingerprint } from "../lib/tree-fingerprint.js";
import { sharedWrites, type SharedWrites } from "../lib/write-epoch.js";
import type { LiveModelInfo } from "../providers/live-catalog.js";
import type { LocalSettings } from "../agent/gateway/ollama-native.js";
import { createProjectSession, type ProjectSession } from "./project/session.js";

/** §1.7: a sweep of expired prompts (the 8 h orphan ceiling, the 10 min ui consents) runs this often. */
export const PROMPT_SWEEP_MS = 60_000;

/** D20: projects are addressed by sha256(realpath) cut to 16 hex characters. */
export function pidOf(root: string): string {
  return createHash("sha256").update(root).digest("hex").slice(0, 16);
}

export type GatewayFactory = (local: LocalSettings) => Promise<EmbeddedGateway>;

/** What a park keeps (§1.7), checked again by the unpark (F4). */
export interface ParkRecord {
  readonly pid: string;
  readonly root: string;
  readonly displayPath: string;
  readonly lastSessionId?: string;
  readonly changes: ChangeTrackerState;
  readonly epochs: Readonly<Record<string, number>>;
  readonly fingerprint: TreeFingerprint;
  readonly parkedAt: number;
}

export interface LiveProjectDeps {
  readonly root: string;
  readonly displayPath: string;
  readonly chatOnly: boolean;
  readonly state: AppState;
  readonly lang: () => Lang;
  readonly timeZone: string;
  readonly clock: () => number;
  readonly gatewayFactory: GatewayFactory;
  readonly discover?: (gateway: EmbeddedGateway) => Promise<readonly LiveModelInfo[]>;
  /** A failed write-epoch bump (redacted by the caller before it is logged). */
  readonly onEpochError?: (error: unknown) => void;
  /** Restore after a park: the tracker state (already forced dirty when the tree moved) and the session to reopen. */
  readonly restore?: { readonly changes: ChangeTrackerState; readonly sessionId?: string };
  /** Open with the project's last session (P83, `-c`); a restore after a park wins over it. */
  readonly continueLast?: boolean;
  /** Every applied mode change of this project (S6-R1-02: the plane audits Auto and Full). */
  readonly modeChanged?: (pid: string, change: ModeChange) => void;
  /** Every sandbox on, off and network change of this project (SC-18: the plane audits them). */
  readonly sandboxAudit?: (pid: string, line: SandboxAuditLine) => void;
  /** S7: mints this project's "Conectar … y activar" consentId (the hub's store). */
  readonly connect?: (ref: string) => string;
  /** SC-15: the web app's own port (the sandbox must find it closed). */
  readonly appPort?: () => number | undefined;
  /** Seam: openPersistentSandbox. */
  readonly openSandbox?: typeof openPersistentSandbox;
}

export interface LiveProject {
  readonly pid: string;
  readonly root: string;
  readonly displayPath: string;
  readonly chatOnly: boolean;
  readonly session: ProjectSession;
  readonly gateway: EmbeddedGateway;
  /** This project's agent id in the presence markers (absent for chat-only). */
  readonly agentId: string | undefined;
  /** It reopened the session a park left. */
  readonly resumed: boolean;
  /** Empty sessions are not written to disk. Link exactly the successor created on unpark. */
  readonly draftFrom?:{id:string;successor:string};
  /** A brand new folder has no transcript yet. Explicit New chat never uses this slot. */
  readonly openingId?:string;
  /** Resolves once it is parked or closed (its streams end then). */
  ended(): Promise<void>;
  /** No activity, no pending prompt, no queued input: it may be parked. */
  idle(): boolean;
  lastActive(): number;
  touch(): void;
  /** A stream watching it: frames after `after`, then live; the returned function stops it. */
  watch(listener: (frame: SeqEvent) => void, after?: number): () => void;
  watchers(): number;
  /** Resolves expired prompts now (the timer calls it too). */
  sweep(): void;
  /** Closes everything and returns what an unpark needs; refuses while not idle. */
  park(): Promise<ParkRecord>;
  close(): Promise<void>;
}

export class ProjectBusyError extends Error {
  constructor() {
    super("The project is busy and cannot be parked.");
    this.name = "ProjectBusyError";
  }
}

async function presenceFor(root: string, chatOnly: boolean): Promise<{ presence?: ProjectPresence }> {
  if (chatOnly) return {};
  return { presence: await markProject(root, "web") };
}

export async function openLiveProject(deps: LiveProjectDeps): Promise<LiveProject> {
  const { root, chatOnly, clock } = deps;
  const pid = pidOf(root);
  const { presence } = await presenceFor(root, chatOnly);
  const shared: SharedWrites | undefined = presence ? sharedWrites(root, presence.agentId, "web", { ...(deps.onEpochError ? { onError: deps.onEpochError } : {}) }) : undefined;
  let gateway: EmbeddedGateway | undefined;
  let session: ProjectSession | undefined;
  let resumed: boolean;
  try {
    gateway = await deps.gatewayFactory({ ...(deps.state.localNumCtx !== undefined ? { numCtx: deps.state.localNumCtx } : {}), thinking: deps.state.thinking });
    session = await createProjectSession({
      gateway, root, chatOnly, scope: { kind: "project", pid }, state: deps.state, lang: deps.lang, timeZone: deps.timeZone, clock,
      changes: { ...(shared ? { shared } : {}), ...(deps.restore ? { initial: deps.restore.changes } : {}) },
      ...(deps.discover ? { discover: deps.discover } : {}),
      ...(deps.modeChanged ? { modeChanged: (change: ModeChange) => deps.modeChanged?.(pid, change) } : {}),
      ...(deps.sandboxAudit ? { sandboxAudit: (line: SandboxAuditLine) => deps.sandboxAudit?.(pid, line) } : {}),
      ...(deps.connect ? { connect: deps.connect } : {}),
      ...(deps.appPort?.() !== undefined ? { appPort: deps.appPort() } : {}),
      ...(deps.openSandbox ? { openSandbox: deps.openSandbox } : {}),
    });
    resumed = await session.start(deps.restore
      ? { unpark: deps.restore.sessionId !== undefined ? { sessionId: deps.restore.sessionId } : {} }
      : { continueLast: deps.continueLast === true });
  } catch (error: unknown) {
    await session?.service.close().catch(() => undefined);
    await session?.close().catch(() => undefined);
    await gateway?.close().catch(() => undefined);
    await presence?.release();
    throw error;
  }
  const opened = session;
  const openedGateway = gateway;
  const successor=opened.sessionId();
  const prior=!resumed&&!chatOnly?deps.restore?.sessionId:undefined;
  const service = opened.service;
  let lastActive = clock();
  let watchers = 0;
  let closed = false;
  let markEnded: () => void = () => undefined;
  const ended = new Promise<void>((resolve) => { markEnded = resolve; });
  const timer = setInterval(() => { service.pending(); }, PROMPT_SWEEP_MS);
  timer.unref();

  const idle = () => !closed && !hasSubmission(opened) && service.activity() === undefined &&
    service.pending().length === 0 && service.queuedItems().length === 0;
  const shutdown = async (): Promise<{ readonly changes: ChangeTrackerState }> => {
    closed = true;
    clearInterval(timer);
    const kept = await service.close();
    await opened.close().catch(() => undefined);
    await openedGateway.close().catch(() => undefined);
    await presence?.release();
    markEnded();
    return kept;
  };

  return {
    pid, root, chatOnly, displayPath: deps.displayPath, session: opened, gateway: openedGateway,
    agentId: presence?.agentId,
    resumed,
    ...(!chatOnly&&!resumed&&successor?{openingId:successor}:{}),
    ...(prior&&successor&&prior!==successor?{draftFrom:{id:prior,successor}}:{}),
    ended: () => ended,
    idle,
    lastActive: () => (service.activity() !== undefined || service.pending().length > 0 ? clock() : lastActive),
    touch: () => { lastActive = clock(); },
    watch(listener, after) {
      watchers += 1;
      lastActive = clock();
      const stop = service.subscribe(listener, after);
      let stopped = false;
      return () => {
        if (stopped) return;
        stopped = true;
        watchers -= 1;
        lastActive = clock();
        stop();
      };
    },
    watchers: () => watchers,
    sweep: () => { service.pending(); },
    async park() {
      if (chatOnly || !idle()) throw new ProjectBusyError();
      const fingerprint = await treeFingerprint(root);
      const epochs = shared ? (await shared.snapshot()).epochs : {};
      // Fingerprinting can yield to a new input or a permission. Never interrupt it.
      if (!idle()) throw new ProjectBusyError();
      const lastSessionId = opened.sessionId();
      const { changes } = await shutdown();
      return { pid, root, displayPath: deps.displayPath, ...(lastSessionId !== undefined ? { lastSessionId } : {}), changes, epochs, fingerprint, parkedAt: clock() };
    },
    async close() {
      if (closed) return;
      await shutdown();
      if (chatOnly) await rm(root, { recursive: true, force: true });
    },
  };
}
