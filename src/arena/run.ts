/**
 * startArena: the same task on several pinned models at once (design "Engine"). Checks the spec and the
 * models before anything is spent, snapshots the project once, starts every lane together on one
 * embedded gateway, sums the lanes' cost after every answer and stops them all at the arena cap, then
 * saves the results. The terminal board and the web page both drive it through the returned handle.
 */
import { mkdir, rm, stat } from "node:fs/promises";
import path from "node:path";
import { canonicalPath, isInsideRoot, projectRoot as realDirectory } from "../agent/fs/confine.js";
import { startEmbeddedGateway, type EmbeddedGateway } from "../agent/gateway/embedded.js";
import { sandboxFolderRefusal } from "../agent/sandbox/workspace/layout.js";
import { gatewayModelTargets } from "../agent/session-window.js";
import { getLang, type Lang } from "../lib/lang.js";
import { freevibeHome, freevibePaths, freevibeWorkRoot } from "../lib/paths.js";
import { discoverAllReadyModels, type LiveModelInfo } from "../providers/live-catalog.js";
import { snapshotProject, type ProjectSnapshot } from "./copy.js";
import { verifiedAccount, type ArenaAccounts } from "./account.js";
import { createLane, type Lane } from "./lane.js";
import { capProblems, modelProblems, parseArenaSpec } from "./models.js";
import { arenaCopiesRoot, laneFolderName, newRunId, runMetaDir } from "./paths.js";
import { writeRunRecord } from "./store.js";
import type {
  ArenaEvent, ArenaHandle, ArenaListener, ArenaResult, ArenaSnapshot, ArenaSpec, ArenaStartError, ArenaStop,
  LaneResult, LaneState, RunRecord, StartArenaResult,
} from "./types.js";

/** About 10 board updates per second per lane (answers and the end are always sent at once). */
export const DEFAULT_THROTTLE_MS = 100;

export interface ArenaDeps {
  /** This map is built after web-session consent. It is not part of the untrusted spec. */
  readonly accounts?: ArenaAccounts;
  /** A running embedded gateway (the web hub's, a test's). Absent: one is started and closed at the end. */
  readonly gateway?: EmbeddedGateway;
  /**
   * Opens one lane's own gateway (closed when the lane ends). Default: an embedded gateway on the shared
   * one's runtime (same keys, catalog and config), so lanes send their requests at the same time and
   * each lane's request events, cooldowns and stall guard stay its own.
   */
  readonly laneGateway?: (shared: EmbeddedGateway) => Promise<EmbeddedGateway>;
  /** The live model list; absent: discoverAllReadyModels on the gateway's runtime. */
  readonly liveModels?: readonly LiveModelInfo[];
  readonly lang?: Lang;
  readonly clock?: () => number;
  readonly throttleMs?: number;
}

/** A lane's own gateway on the shared gateway's runtime: nothing is read from disk again. */
export const sameRuntimeGateway = (shared: EmbeddedGateway): Promise<EmbeddedGateway> =>
  startEmbeddedGateway({ load: async () => shared.runtime() });

const folderError = (en: string, es: string): ArenaStartError => ({ code: "folder", message: { en, es } });

/** The copies folder may not overlap the project, FREEVIBE_HOME or the work root (tools refuse those). */
async function copiesRootProblem(copiesRoot: string, project: string | undefined): Promise<ArenaStartError | undefined> {
  const root = await canonicalPath(copiesRoot);
  const guarded = await Promise.all([freevibeHome(), freevibeWorkRoot(), ...(project === undefined ? [] : [project])].map((folder) => canonicalPath(folder)));
  if (!guarded.some((folder) => isInsideRoot(folder, root) || isInsideRoot(root, folder))) return undefined;
  return {
    code: "copies-folder",
    message: {
      en: "The arena's copies folder (FREEVIBE_ARENA_DIR) cannot be inside or around the project or freevibe's own folders.",
      es: "La carpeta de copias de la arena (FREEVIBE_ARENA_DIR) no puede estar dentro ni alrededor del proyecto ni de las carpetas de freevibe.",
    },
  };
}

async function resolveProject(root: string | undefined): Promise<{ readonly ok: true; readonly project?: string } | { readonly ok: false; readonly error: ArenaStartError }> {
  if (root === undefined) return { ok: true };
  const info = await stat(root).catch(() => undefined);
  if (!info?.isDirectory()) return { ok: false, error: folderError("The project folder does not exist.", "La carpeta del proyecto no existe.") };
  const project = await realDirectory(root);
  if (await sandboxFolderRefusal(project) !== undefined) {
    return { ok: false, error: folderError("This folder cannot be copied for the arena (home, system or freevibe folder). Use a project folder.", "Esta carpeta no se puede copiar para la arena (inicio, sistema o carpeta de freevibe). Usa una carpeta de proyecto.") };
  }
  return { ok: true, project };
}

interface Prepared {
  readonly spec: ArenaSpec;
  readonly gateway: EmbeddedGateway;
  readonly ownsGateway: boolean;
  readonly liveModels: readonly LiveModelInfo[];
  readonly runId: string;
  readonly copiesDir: string;
  readonly basePath: string;
  readonly snapshot: ProjectSnapshot;
}

async function prepare(spec: ArenaSpec, deps: ArenaDeps, gateway: EmbeddedGateway, ownsGateway: boolean, clock: () => number): Promise<{ readonly ok: true; readonly prepared: Prepared } | { readonly ok: false; readonly error: ArenaStartError }> {
  const liveModels = deps.liveModels ?? await discoverAllReadyModels(gateway.runtime(), { ...(gateway.localInfo() ? { localInfo: gateway.localInfo() } : {}), marketCacheDir: freevibePaths().cache }).catch(() => []);
  const gatewayRefs = spec.models.filter(ref => !verifiedAccount(ref, deps.accounts));
  // The account namespace must never silently become a potentially billable API provider.
  const available = liveModels.filter(m => !m.ref.startsWith("account/"));
  const problem = modelProblems(gatewayRefs, available, (ref) => gatewayModelTargets(gateway, ref))
    ?? capProblems({ ...spec, models: gatewayRefs }, available);
  if (problem !== undefined) return { ok: false, error: problem };
  const project = await resolveProject(spec.projectRoot);
  if (!project.ok) return project;
  const copiesRoot = arenaCopiesRoot();
  const overlap = await copiesRootProblem(copiesRoot, project.project);
  if (overlap !== undefined) return { ok: false, error: overlap };
  const runId = newRunId(clock());
  const metaDir = runMetaDir(runId);
  const basePath = path.join(metaDir, "base");
  await mkdir(metaDir, { recursive: true, mode: 0o700 });
  const snapshot = project.project === undefined
    ? await mkdir(basePath, { mode: 0o700 }).then(() => ({ ok: true as const, files: new Map() }))
    : await snapshotProject(project.project, basePath);
  if (!snapshot.ok) {
    await rm(metaDir, { recursive: true, force: true });
    const why = snapshot.reason === "too-large" ? { en: "the project is too large", es: "el proyecto es demasiado grande" } : snapshot.reason === "changed" ? { en: "files changed while copying", es: "cambiaron archivos durante la copia" } : { en: "a file could not be read", es: "no se pudo leer un archivo" };
    return { ok: false, error: { code: "copy-failed", message: { en: `Could not copy the project: ${why.en}.`, es: `No se pudo copiar el proyecto: ${why.es}.` } } };
  }
  const copiesDir = path.join(copiesRoot, runId);
  // Private like the metadata: the copies may hold the project's own files.
  await mkdir(copiesDir, { recursive: true, mode: 0o700 });
  const resolvedSpec: ArenaSpec = project.project === undefined ? spec : { ...spec, projectRoot: project.project };
  return { ok: true, prepared: { spec: resolvedSpec, gateway, ownsGateway, liveModels, runId, copiesDir, basePath, snapshot: snapshot.files } };
}

/** Checks the spec and the models, copies the project, and starts every lane; nothing is spent on a refusal. */
export async function startArena(input: unknown, deps: ArenaDeps = {}): Promise<StartArenaResult> {
  const parsed = parseArenaSpec(input);
  if (!parsed.ok) return parsed;
  const clock = deps.clock ?? Date.now;
  const gateway = deps.gateway ?? await startEmbeddedGateway();
  const ownsGateway = deps.gateway === undefined;
  try {
    const ready = await prepare(parsed.spec, deps, gateway, ownsGateway, clock);
    if (!ready.ok) {
      if (ownsGateway) await gateway.close();
      return ready;
    }
    return { ok: true, handle: launch(ready.prepared, deps, clock) };
  } catch (error) {
    if (ownsGateway) await gateway.close();
    throw error;
  }
}

function launch(prepared: Prepared, deps: ArenaDeps, clock: () => number): ArenaHandle {
  const { spec, runId } = prepared;
  const startedAt = clock();
  const listeners = new Set<ArenaListener>();
  const checkAbort = new AbortController();
  const capUsd = spec.caps.maxCostUsd;
  let stoppedBy: ArenaStop | undefined;
  let result: ArenaResult | undefined;
  let lanes: readonly Lane[] = [];
  let persistQueue: Promise<void> = Promise.resolve();

  const emit = (event: ArenaEvent): void => {
    for (const listener of [...listeners]) {
      try { listener(event); } catch { /* a UI's failure never stops the arena */ }
    }
  };
  const totalCost = (): number => lanes.reduce((sum, lane) => sum + lane.state().costUsd, 0);
  const record = (): RunRecord => ({
    v: 1, runId, createdAt: startedAt, spec, copiesDir: prepared.copiesDir, lanes: lanes.map((lane) => lane.state()),
    ...(result === undefined ? {} : { result }),
  });
  /** Writes run.json; a failed write is tried once more (the run's result stays in memory either way). */
  const persist = (): Promise<void> => {
    persistQueue = persistQueue.then(() => writeRunRecord(record()).catch(() => writeRunRecord(record()))).catch(() => undefined);
    return persistQueue;
  };
  const stopAll = (reason: ArenaStop): void => {
    if (result !== undefined) return;
    if (reason === "user") checkAbort.abort();
    if (stoppedBy !== undefined) return;
    stoppedBy = reason;
    for (const lane of lanes) lane.abort(reason === "cap" ? "arena-cap" : "user");
    emit({ type: "arena-stop", runId, reason, totalCostUsd: totalCost() });
  };
  /** Runs after every answer of every lane, before the next request can start. */
  const watchCap = (): void => {
    const total = totalCost();
    if (capUsd > 0 ? total >= capUsd : total > 0) stopAll("cap");
  };

  lanes = spec.models.map((model, index) => createLane({
    account: verifiedAccount(model, deps.accounts),
    runId, lane: index + 1, model, spec, gateway: prepared.gateway, openGateway: () => (deps.laneGateway ?? sameRuntimeGateway)(prepared.gateway), liveModels: prepared.liveModels, lang: deps.lang ?? getLang(),
    copyPath: path.join(prepared.copiesDir, laneFolderName(index + 1, model)), basePath: prepared.basePath, snapshot: prepared.snapshot,
    checkSignal: checkAbort.signal, clock, throttleMs: deps.throttleMs ?? DEFAULT_THROTTLE_MS,
    onUpdate: (lane) => emit({ type: "lane-update", runId, lane, totalCostUsd: totalCost() }),
    onCost: watchCap,
  }));

  const runLane = async (lane: Lane): Promise<LaneResult> => {
    const done = await lane.run();
    emit({ type: "lane-done", runId, lane: done.state, result: done.result });
    void persist();
    return done.result;
  };

  const done = (async (): Promise<ArenaResult> => {
    void persist();
    const results = await Promise.all(lanes.map((lane) => runLane(lane).catch((): LaneResult => failedResult(lane.state()))));
    result = { runId, startedAt, endedAt: clock(), totalCostUsd: totalCost(), capUsd, ...(stoppedBy === undefined ? {} : { stoppedBy }), lanes: results };
    await persist();
    // Every lane's diff is saved: the starting snapshot is no longer needed (it can be as large as the project).
    await rm(prepared.basePath, { recursive: true, force: true }).catch(() => undefined);
    if (prepared.ownsGateway) await prepared.gateway.close().catch(() => undefined);
    emit({ type: "arena-done", runId, result });
    return result;
  })();

  return {
    runId,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    snapshot: (): ArenaSnapshot => ({
      runId, spec, startedAt, capUsd, totalCostUsd: totalCost(), lanes: lanes.map((lane) => lane.state()),
      ...(stoppedBy === undefined ? {} : { stoppedBy }),
      ...(result === undefined ? {} : { result }),
    }),
    stop: () => stopAll("user"),
    done,
  };
}

/** The result of a lane whose run() itself threw (it catches its own errors, so this is a last resort). */
function failedResult(state: LaneState): LaneResult {
  return {
    lane: state.lane, model: state.model, provider: state.provider, status: "failed", stopReason: "crashed",
    costUsd: state.costUsd, promptTokens: state.promptTokens, completionTokens: state.completionTokens, requests: state.requests,
    ms: state.elapsedMs, servedBy: state.servedBy, mismatch: state.mismatch, files: [], filesTruncated: true, reportedFiles: [],
    copyPath: state.copyPath, refused: [],
  };
}
