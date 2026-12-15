/**
 * The web app's arena (design "Web"): one embedded gateway shared by every web run and by the model
 * picker (the hub has only per-project gateways), the handles of runs started here, and one preview
 * server started on demand whose origin is the shell's `frame-src`. One run at a time: a second start
 * while one is running is refused, so two clicks never spend twice. The same holds for the AI judge: one
 * judge per run in flight (judge-design "Web"). Everything closes at shutdown, in-flight judges included.
 */
import { startEmbeddedGateway, type EmbeddedGateway } from "../../agent/gateway/embedded.js";
import type { ArenaAccounts } from "../../arena/account.js";
import { gatewayModelTargets } from "../../agent/session-window.js";
import {
  arenaCapable, modelProblems, parseArenaSpec, estimateWorstCase, startArena, startPreviewServer,
  type ArenaHandle, type LaneEstimate, type ArenaSpecInput, type ArenaStartError, type PreviewServer, type StartArenaResult,
} from "../../arena/index.js";
import type { Lang } from "../../lib/lang.js";
import { freevibePaths } from "../../lib/paths.js";
import { discoverAllReadyModels, type LiveModelInfo } from "../../providers/live-catalog.js";

type PaidRate = Pick<LaneEstimate, "model" | "inputPer1M" | "outputPer1M">;

export const rateChange = {
  es: "Ha cambiado el precio o la lista de modelos de pago. Vuelve a abrir Arena y revisa la selección.",
  en: "The rates or paid models changed. Reopen Arena and review your selection.",
} as const;

/** A browser can sort the catalog differently. Same number of paid lanes and same rate for each. */
export function sameRates(confirmed: readonly PaidRate[], actual: readonly LaneEstimate[]): boolean {
  const paid = actual.filter(lane => !lane.isFree);
  return confirmed.length === paid.length && paid.every(lane => confirmed.some(rate =>
    rate.model === lane.model && rate.inputPer1M === lane.inputPer1M && rate.outputPer1M === lane.outputPer1M));
}

/** Finished runs kept in memory (their snapshot answers until run.json is read instead). */
const KEPT_FINISHED = 10;
/** How long shutdown waits for stopped runs to save their results. */
const SHUTDOWN_WAIT_MS = 5_000;

export interface ArenaServiceOptions {
  /** The gateway every web run uses; default: one embedded gateway, started on first use, closed at shutdown. */
  readonly gateway?: () => Promise<EmbeddedGateway>;
  /** The live models on that gateway; default discoverAllReadyModels. */
  readonly discover?: (gateway: EmbeddedGateway) => Promise<readonly LiveModelInfo[]>;
  /** The engine's lane update throttle (tests). */
  readonly throttleMs?: number;
  /** The preview server (tests inject one; default startPreviewServer() serving every saved run). */
  readonly preview?: () => Promise<PreviewServer>;
}

export type ArenaStartOutcome = StartArenaResult | { readonly ok: false; readonly busy: true };

/** The live models and, when one of the asked models cannot be pinned, why (before any price is shown). */
export interface ArenaModelCheck {
  readonly live: readonly LiveModelInfo[];
  readonly problem?: ArenaStartError;
}

/** The live models a judge may use (tools are not needed), the gateway they are on and its name resolution. */
export interface ArenaJudgeModels {
  readonly gateway: EmbeddedGateway;
  readonly live: readonly LiveModelInfo[];
  /** The gateway's resolution of a model name: a judge is pinned only when it resolves to itself alone. */
  readonly targets: (ref: string) => readonly string[];
}

/** A judge of one run in flight: its abort signal, and `release` once it answered (or failed). */
export interface ArenaJudgeClaim {
  readonly signal: AbortSignal;
  readonly abort: () => void;
  readonly release: () => void;
}

export interface ArenaService {
  /** Live models an arena can pin (eligible and tool-capable), from the arena's own gateway. */
  models(): Promise<readonly LiveModelInfo[]>;
  /** The live models plus the engine's own model check, so an unknown name is never priced as paid. */
  checkModels(models: readonly string[]): Promise<ArenaModelCheck>;
  /** Starts a run on the arena's gateway with the same model list the picker showed. */
  start(input: ArenaSpecInput, lang: Lang, accounts?: ArenaAccounts, rates?: readonly PaidRate[]): Promise<ArenaStartOutcome>;
  /** A run started by this process (running or recently finished). */
  handle(runId: string): ArenaHandle | undefined;
  /** Whether any run is still going. */
  running(): boolean;
  /** The run going on now, when one is (the busy answer links to it). */
  runningId(): string | undefined;
  /** Every live model on the arena's gateway (not only tool-capable ones), for the AI judge. */
  judgeModels(): Promise<ArenaJudgeModels>;
  /**
   * Reserves the AI judge of `runId`, synchronously so two requests at the same moment cannot both pass;
   * undefined while another judge of that run is in flight (or after shutdown).
   */
  claimJudge(runId: string): ArenaJudgeClaim | undefined;
  /** Starts the preview server once and keeps it. */
  preview(): Promise<PreviewServer>;
  /** The preview server when it runs. */
  previewNow(): PreviewServer | undefined;
  /** `http://127.0.0.1:<port>` of the preview server, for the shell's CSP `frame-src`. */
  frameOrigin(): string | undefined;
  /** Stops every run, waits a little for their results, closes the preview server and the gateway. */
  shutdown(): Promise<void>;
}

const defaultDiscover = (gateway: EmbeddedGateway): Promise<readonly LiveModelInfo[]> =>
  discoverAllReadyModels(gateway.runtime(), { ...(gateway.localInfo() ? { localInfo: gateway.localInfo() } : {}), marketCacheDir: freevibePaths().cache });

export function createArenaService(options: ArenaServiceOptions = {}): ArenaService {
  const discover = options.discover ?? defaultDiscover;
  const ownsGateway = options.gateway === undefined;
  let gateway: Promise<EmbeddedGateway> | undefined;
  let preview: Promise<PreviewServer> | undefined;
  let previewReady: PreviewServer | undefined;
  let handles: ReadonlyMap<string, ArenaHandle> = new Map();
  let running: ReadonlySet<string> = new Set();
  let starting = false;
  let closed = false;
  let judging: ReadonlyMap<string, AbortController> = new Map();

  const gatewayNow = (): Promise<EmbeddedGateway> => {
    gateway ??= (options.gateway ?? (() => startEmbeddedGateway()))();
    // A gateway that failed to start is retried on the next use.
    gateway.catch(() => { gateway = undefined; });
    return gateway;
  };

  /** `all` is every listed model (a refusal says why a router or a superseded model cannot race); `live` those that can. */
  const capable = async (): Promise<{ readonly gateway: EmbeddedGateway; readonly live: readonly LiveModelInfo[]; readonly all: readonly LiveModelInfo[] }> => {
    const ready = await gatewayNow();
    const all = await discover(ready).catch(() => []);
    return { gateway: ready, live: all.filter(arenaCapable), all };
  };

  const claimJudge = (runId: string): ArenaJudgeClaim | undefined => {
    if (closed || judging.has(runId)) return undefined;
    const controller = new AbortController();
    judging = new Map([...judging, [runId, controller]]);
    return {
      signal: controller.signal,
      abort: () => controller.abort(),
      release: () => {
        if (judging.get(runId) === controller) judging = new Map([...judging].filter(([id]) => id !== runId));
      },
    };
  };

  const keep = (handle: ArenaHandle): void => {
    handles = new Map([...handles, [handle.runId, handle]]);
    running = new Set([...running, handle.runId]);
    void handle.done.then(() => {
      running = new Set([...running].filter((id) => id !== handle.runId));
      const finished = [...handles.keys()].filter((id) => !running.has(id));
      const drop = new Set(finished.slice(0, Math.max(0, finished.length - KEPT_FINISHED)));
      handles = new Map([...handles].filter(([id]) => !drop.has(id)));
    });
  };

  return {
    models: async () => (await capable()).live,
    async checkModels(models) {
      const { gateway: ready, live, all } = await capable();
      const problem = modelProblems(models, all, (ref) => gatewayModelTargets(ready, ref));
      return { live, ...(problem !== undefined ? { problem } : {}) };
    },
    async start(input, lang, accounts, rates) {
      if (closed || starting || running.size > 0) return { ok: false, busy: true };
      starting = true;
      try {
        const { gateway: ready, live } = await capable();
        // Discovery may have changed between the confirmation dialog and taking the run slot.
        const parsed = parseArenaSpec(input);
        if (!parsed.ok) return parsed;
        const refs = parsed.spec.models.filter(ref => !accounts?.has(ref));
        if (rates && !sameRates(rates, estimateWorstCase({ ...parsed.spec, models: refs }, live).lanes)) {
          return { ok: false, error: { code: "invalid-spec", fields: ["models"], message: rateChange } };
        }
        const started = await startArena(input, { gateway: ready, liveModels: live, accounts, lang, ...(options.throttleMs !== undefined ? { throttleMs: options.throttleMs } : {}) });
        if (started.ok) keep(started.handle);
        // Shut down while the copies were made: the run never outlives the app.
        if (started.ok && closed) started.handle.stop();
        return started;
      } finally {
        starting = false;
      }
    },
    async judgeModels() {
      const ready = await gatewayNow();
      const live = await discover(ready).catch(() => []);
      return { gateway: ready, live, targets: (ref) => gatewayModelTargets(ready, ref) };
    },
    claimJudge,
    handle: (runId) => handles.get(runId),
    running: () => running.size > 0 || starting,
    runningId: () => [...running][0],
    preview() {
      preview ??= (options.preview ?? (() => startPreviewServer()))().then((server) => {
        previewReady = server;
        return server;
      });
      preview.catch(() => { preview = undefined; });
      return preview;
    },
    previewNow: () => previewReady,
    frameOrigin: () => (previewReady === undefined ? undefined : `http://127.0.0.1:${previewReady.port}`),
    async shutdown() {
      if (closed) return;
      closed = true;
      // The gateway closes below: a judge still waiting on it stops now (nothing more is sent).
      for (const controller of judging.values()) controller.abort();
      const live = [...handles.values()].filter((handle) => running.has(handle.runId));
      for (const handle of live) handle.stop();
      const wait = new Promise<void>((resolve) => setTimeout(resolve, SHUTDOWN_WAIT_MS).unref());
      await Promise.race([Promise.all(live.map((handle) => handle.done)), wait]);
      // A preview server still starting is awaited, so it is closed too.
      const server = previewReady ?? await preview?.catch(() => undefined);
      previewReady = undefined;
      await server?.close().catch(() => undefined);
      if (ownsGateway && gateway !== undefined) await gateway.then((ready) => ready.close()).catch(() => undefined);
    },
  };
}
