/**
 * The web app's arena (design "Web"): one embedded gateway shared by every web run and by the model
 * picker (the hub has only per-project gateways), the handles of runs started here, and one preview
 * server started on demand whose origin is the shell's `frame-src`. One run at a time: a second start
 * while one is running is refused, so two clicks never spend twice. The same holds for the AI judge: one
 * judge per run in flight (judge-design "Web"). Everything closes at shutdown, in-flight judges included.
 */
import { startEmbeddedGateway } from "../../agent/gateway/embedded.js";
import { gatewayModelTargets } from "../../agent/session-window.js";
import { arenaCapable, modelProblems, parseArenaSpec, estimateWorstCase, startArena, startPreviewServer, } from "../../arena/index.js";
import { freevibePaths } from "../../lib/paths.js";
import { discoverAllReadyModels } from "../../providers/live-catalog.js";
export const rateChange = {
    es: "Ha cambiado el precio o la lista de modelos de pago. Vuelve a abrir Arena y revisa la selección.",
    en: "The rates or paid models changed. Reopen Arena and review your selection.",
};
/** A browser can sort the catalog differently. Same number of paid lanes and same rate for each. */
export function sameRates(confirmed, actual) {
    const paid = actual.filter(lane => !lane.isFree);
    return confirmed.length === paid.length && paid.every(lane => confirmed.some(rate => rate.model === lane.model && rate.inputPer1M === lane.inputPer1M && rate.outputPer1M === lane.outputPer1M));
}
/** Finished runs kept in memory (their snapshot answers until run.json is read instead). */
const KEPT_FINISHED = 10;
/** How long shutdown waits for stopped runs to save their results. */
const SHUTDOWN_WAIT_MS = 5_000;
const defaultDiscover = (gateway) => discoverAllReadyModels(gateway.runtime(), { ...(gateway.localInfo() ? { localInfo: gateway.localInfo() } : {}), marketCacheDir: freevibePaths().cache });
export function createArenaService(options = {}) {
    const discover = options.discover ?? defaultDiscover;
    const ownsGateway = options.gateway === undefined;
    let gateway;
    let preview;
    let previewReady;
    let handles = new Map();
    let running = new Set();
    let starting = false;
    let closed = false;
    let judging = new Map();
    const gatewayNow = () => {
        gateway ??= (options.gateway ?? (() => startEmbeddedGateway()))();
        // A gateway that failed to start is retried on the next use.
        gateway.catch(() => { gateway = undefined; });
        return gateway;
    };
    /** `all` is every listed model (a refusal says why a router or a superseded model cannot race); `live` those that can. */
    const capable = async () => {
        const ready = await gatewayNow();
        const all = await discover(ready).catch(() => []);
        return { gateway: ready, live: all.filter(arenaCapable), all };
    };
    const claimJudge = (runId) => {
        if (closed || judging.has(runId))
            return undefined;
        const controller = new AbortController();
        judging = new Map([...judging, [runId, controller]]);
        return {
            signal: controller.signal,
            abort: () => controller.abort(),
            release: () => {
                if (judging.get(runId) === controller)
                    judging = new Map([...judging].filter(([id]) => id !== runId));
            },
        };
    };
    const keep = (handle) => {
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
            if (closed || starting || running.size > 0)
                return { ok: false, busy: true };
            starting = true;
            try {
                const { gateway: ready, live } = await capable();
                // Discovery may have changed between the confirmation dialog and taking the run slot.
                const parsed = parseArenaSpec(input);
                if (!parsed.ok)
                    return parsed;
                const refs = parsed.spec.models.filter(ref => !accounts?.has(ref));
                if (rates && !sameRates(rates, estimateWorstCase({ ...parsed.spec, models: refs }, live).lanes)) {
                    return { ok: false, error: { code: "invalid-spec", fields: ["models"], message: rateChange } };
                }
                const started = await startArena(input, { gateway: ready, liveModels: live, accounts, lang, ...(options.throttleMs !== undefined ? { throttleMs: options.throttleMs } : {}) });
                if (started.ok)
                    keep(started.handle);
                // Shut down while the copies were made: the run never outlives the app.
                if (started.ok && closed)
                    started.handle.stop();
                return started;
            }
            finally {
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
            if (closed)
                return;
            closed = true;
            // The gateway closes below: a judge still waiting on it stops now (nothing more is sent).
            for (const controller of judging.values())
                controller.abort();
            const live = [...handles.values()].filter((handle) => running.has(handle.runId));
            for (const handle of live)
                handle.stop();
            const wait = new Promise((resolve) => setTimeout(resolve, SHUTDOWN_WAIT_MS).unref());
            await Promise.race([Promise.all(live.map((handle) => handle.done)), wait]);
            // A preview server still starting is awaited, so it is closed too.
            const server = previewReady ?? await preview?.catch(() => undefined);
            previewReady = undefined;
            await server?.close().catch(() => undefined);
            if (ownsGateway && gateway !== undefined)
                await gateway.then((ready) => ready.close()).catch(() => undefined);
        },
    };
}
