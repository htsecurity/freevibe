import { createHash } from "node:crypto";
import { rm } from "node:fs/promises";
import { hasSubmission } from "./project/parallel-lifecycle.js";
import { markProject } from "../lib/project-presence.js";
import { treeFingerprint } from "../lib/tree-fingerprint.js";
import { sharedWrites } from "../lib/write-epoch.js";
import { createProjectSession } from "./project/session.js";
/** §1.7: a sweep of expired prompts (the 8 h orphan ceiling, the 10 min ui consents) runs this often. */
export const PROMPT_SWEEP_MS = 60_000;
/** D20: projects are addressed by sha256(realpath) cut to 16 hex characters. */
export function pidOf(root) {
    return createHash("sha256").update(root).digest("hex").slice(0, 16);
}
export class ProjectBusyError extends Error {
    constructor() {
        super("The project is busy and cannot be parked.");
        this.name = "ProjectBusyError";
    }
}
async function presenceFor(root, chatOnly) {
    if (chatOnly)
        return {};
    return { presence: await markProject(root, "web") };
}
export async function openLiveProject(deps) {
    const { root, chatOnly, clock } = deps;
    const pid = pidOf(root);
    const { presence } = await presenceFor(root, chatOnly);
    const shared = presence ? sharedWrites(root, presence.agentId, "web", { ...(deps.onEpochError ? { onError: deps.onEpochError } : {}) }) : undefined;
    let gateway;
    let session;
    let resumed;
    try {
        gateway = await deps.gatewayFactory({ ...(deps.state.localNumCtx !== undefined ? { numCtx: deps.state.localNumCtx } : {}), thinking: deps.state.thinking });
        session = await createProjectSession({
            gateway, root, chatOnly, scope: { kind: "project", pid }, state: deps.state, lang: deps.lang, timeZone: deps.timeZone, clock,
            changes: { ...(shared ? { shared } : {}), ...(deps.restore ? { initial: deps.restore.changes } : {}) },
            ...(deps.discover ? { discover: deps.discover } : {}),
            ...(deps.modeChanged ? { modeChanged: (change) => deps.modeChanged?.(pid, change) } : {}),
            ...(deps.sandboxAudit ? { sandboxAudit: (line) => deps.sandboxAudit?.(pid, line) } : {}),
            ...(deps.connect ? { connect: deps.connect } : {}),
            ...(deps.appPort?.() !== undefined ? { appPort: deps.appPort() } : {}),
            ...(deps.openSandbox ? { openSandbox: deps.openSandbox } : {}),
        });
        resumed = await session.start(deps.restore
            ? { unpark: deps.restore.sessionId !== undefined ? { sessionId: deps.restore.sessionId } : {} }
            : { continueLast: deps.continueLast === true });
    }
    catch (error) {
        await session?.service.close().catch(() => undefined);
        await session?.close().catch(() => undefined);
        await gateway?.close().catch(() => undefined);
        await presence?.release();
        throw error;
    }
    const opened = session;
    const openedGateway = gateway;
    const successor = opened.sessionId();
    const prior = !resumed && !chatOnly ? deps.restore?.sessionId : undefined;
    const service = opened.service;
    let lastActive = clock();
    let watchers = 0;
    let closed = false;
    let markEnded = () => undefined;
    const ended = new Promise((resolve) => { markEnded = resolve; });
    const timer = setInterval(() => { service.pending(); }, PROMPT_SWEEP_MS);
    timer.unref();
    const idle = () => !closed && !hasSubmission(opened) && service.activity() === undefined &&
        service.pending().length === 0 && service.queuedItems().length === 0;
    const shutdown = async () => {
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
        ...(!chatOnly && !resumed && successor ? { openingId: successor } : {}),
        ...(prior && successor && prior !== successor ? { draftFrom: { id: prior, successor } } : {}),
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
                if (stopped)
                    return;
                stopped = true;
                watchers -= 1;
                lastActive = clock();
                stop();
            };
        },
        watchers: () => watchers,
        sweep: () => { service.pending(); },
        async park() {
            if (chatOnly || !idle())
                throw new ProjectBusyError();
            const fingerprint = await treeFingerprint(root);
            const epochs = shared ? (await shared.snapshot()).epochs : {};
            // Fingerprinting can yield to a new input or a permission. Never interrupt it.
            if (!idle())
                throw new ProjectBusyError();
            const lastSessionId = opened.sessionId();
            const { changes } = await shutdown();
            return { pid, root, displayPath: deps.displayPath, ...(lastSessionId !== undefined ? { lastSessionId } : {}), changes, epochs, fingerprint, parkedAt: clock() };
        },
        async close() {
            if (closed)
                return;
            await shutdown();
            if (chatOnly)
                await rm(root, { recursive: true, force: true });
        },
    };
}
