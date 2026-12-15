/**
 * AgentHub (web spec §1.7, §6.2): the web daemon's live projects.
 * - `open` runs the folder gate as a hub prompt chain, single-flight per realpath (F4): concurrent opens
 *   of one folder share one chain, its cards and one LiveProject. The answer is `open {pid}` at once, or
 *   `awaiting-consent {promptId}` while a card waits; a chain that showed cards ends on the hub stream as
 *   `project-opened` or `project-open-failed`.
 * - Presence (D11, F4): a live TUI or `-p` marker on the same, a parent or a child folder refuses agent
 *   work (423 `heldBy`), on open and on every unpark. Another web LiveProject is not a holder.
 * - `maxLive` ordinary live projects (chat-only counts and is never parked). The original of an active
 *   three-copy group can reopen in one bounded return slot. Another unrelated admission parks the
 *   least recently used idle project, or answers 409 `limit` when all are busy. A parked project unparks
 *   on its next visit, with `written: true` when the related write epochs or the tree changed meanwhile.
 * - Idle projects (no stream, no activity, no prompt, no queue for `idleParkMs`) are parked.
 * - `restartAll` is the restart fan-out (steps 1–2); `shutdown` closes everything.
 */
import { randomBytes } from "node:crypto";
import { previousWork } from "../direct/work-store.js";
import { isParallelRoot } from "./project/parallel-guard.js";
import { canReturnToOriginal, checkingAccount } from "./project/parallel-lifecycle.js";
import { mkdtemp, realpath, stat } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { isInsideRoot, projectRoot } from "../agent/fs/confine.js";
import { startEmbeddedGateway } from "../agent/gateway/embedded.js";
import { createSessionStore } from "../agent/session-store.js";
import { readAppState, trustProject } from "../app/app-state.js";
import { createProjectFolder } from "../app/trust.js";
import { isRelatedRoot, liveMarkers } from "../lib/project-presence.js";
import { loadRuntime } from "../lib/runtime.js";
import { revealInvisible } from "../lib/sanitize.js";
import { sameFingerprint, treeFingerprint } from "../lib/tree-fingerprint.js";
import { sharedWrites } from "../lib/write-epoch.js";
import { clearLiveCatalogCache } from "../providers/live-catalog.js";
import { runFolderGate, trustFactsFrom } from "./folder-gate.js";
import { createFolderBrowser, displayFolder } from "./fs-browse.js";
import { openLiveProject, pidOf } from "./live-project.js";
import { forgetRecent, recentsOf, recordRecent } from "./recents.js";
/** §1.7 `WEB_MAX_LIVE_PROJECTS`. */
export const WEB_MAX_LIVE_PROJECTS = 3;
/** §1.7 idle close: no subscriber, no activity and no pending prompt for 30 min → park. */
export const WEB_IDLE_PARK_MS = 30 * 60 * 1_000;
const IDLE_SWEEP_MS = 60_000;
/** Service frames that change a project's line in the hub list (running, pendingPrompt). */
const LIST_FRAMES = new Set(["activity", "prompt-open", "prompt-closed", "session-opened"]);
export class HubError extends Error {
    code;
    heldBy;
    constructor(code, heldBy) {
        super(`hub: ${code}`);
        this.code = code;
        this.heldBy = heldBy;
        this.name = "HubError";
    }
}
function relationOf(marker, root) {
    if (marker.root === root)
        return "same";
    return isInsideRoot(marker.root, root) ? "parent" : "child";
}
/** The first live TUI or `-p` marker on a related root (D11); web markers are other tabs or projects. */
function holderIn(markers, root) {
    const marker = markers.find((candidate) => candidate.client !== "web" && isRelatedRoot(candidate.root, root));
    return marker === undefined ? undefined : { client: marker.client, since: marker.since, relation: relationOf(marker, root) };
}
/**
 * T-SEC-PATH: a log line names the failure, never its message (file errors carry the folder's path).
 * The error's class and its errno code are enough to find it in the code.
 */
export function errorKind(error) {
    if (!(error instanceof Error))
        return typeof error;
    const code = error.code;
    return typeof code === "string" ? `${error.name} ${code}` : error.name;
}
const sameEpochs = (a, b) => Object.keys({ ...a, ...b }).every((key) => a[key] === b[key]);
/** F4: the tracker state an unpark restores, forced dirty when another agent or anything else wrote meanwhile. */
async function restoredChanges(record) {
    const fingerprint = await treeFingerprint(record.root);
    const epochs = (await sharedWrites(record.root, "unpark-check", "web").snapshot()).epochs;
    const moved = !sameFingerprint(record.fingerprint, fingerprint) || !sameEpochs(record.epochs, epochs);
    return moved ? { ...record.changes, written: true } : record.changes;
}
/** A folder chain's id when the opener sent none: 16 random bytes, base64url (the shape of opaque ids). */
function newChainId() {
    return randomBytes(16).toString("base64url");
}
async function requestedFolder(request, browser, rootOf) {
    const spelled = request.browseToken !== undefined ? browser.resolve(request.browseToken) : request.pid !== undefined ? await rootOf(request.pid) : request.path;
    if (spelled === undefined)
        throw new HubError("not-found");
    const expanded = spelled === "~" || spelled.startsWith("~/") ? path.join(homedir(), spelled.slice(1)) : spelled;
    try {
        const root = await projectRoot(expanded);
        if (!(await stat(root)).isDirectory())
            throw new HubError("not-found");
        return root;
    }
    catch {
        throw new HubError("not-found");
    }
}
export function createAgentHub(options) {
    const clock = options.clock ?? Date.now;
    const maxLive = options.maxLive ?? WEB_MAX_LIVE_PROJECTS;
    const idleParkMs = options.idleParkMs ?? WEB_IDLE_PARK_MS;
    const readState = options.readState ?? readAppState;
    const browser = options.browser ?? createFolderBrowser();
    const gatewayFactory = options.gatewayFactory ?? ((local) => startEmbeddedGateway({ local }));
    const timeZone = options.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
    const listing = createSessionStore({ redactor: { redact: (text) => text } });
    const live = new Map();
    const parked = new Map();
    const flights = new Map();
    const unparks = new Map();
    let admission = Promise.resolve();
    let closed = false;
    const log = (line) => options.log?.(line);
    const byPid = (pid) => [...live.values()].find((project) => project.pid === pid);
    const parkedByPid = (pid) => [...parked.values()].find((record) => record.pid === pid);
    async function projects() {
        const state = await readState();
        const markers = await liveMarkers().catch(() => []);
        const recents = recentsOf(state);
        const roots = [...new Set([...live.keys(), ...parked.keys(), ...recents.map((entry) => entry.root)])];
        return Promise.all(roots.map(async (root) => {
            const project = live.get(root);
            const chatOnly = project?.chatOnly === true;
            const service = project?.session.service;
            const branch = project?.session.branch?.();
            const sessions = chatOnly ? [] : await listing.list(root).catch(() => []);
            // Reopening a saved copy continues its newest conversation. Report the same
            // verified outcome on the original without waking a client or restoring grants.
            const lastCopy = !project && state.privacyAck && state.trustedFolders[root] === true && isParallelRoot(root) ? sessions[0]?.id : undefined;
            const sessionId = project?.session.sessionId() ?? parked.get(root)?.lastSessionId ?? lastCopy;
            const active = project?.session.activeWork?.() ?? (sessionId && !chatOnly ? await previousWork(root, sessionId) : undefined);
            const heldBy = chatOnly ? undefined : holderIn(markers, root);
            const lastOpenedAt = recents.find((entry) => entry.root === root)?.openedAt;
            const sessionCount = sessions.length;
            return {
                // SC-9 (S5-R2-06): invisible characters are spelled here, before the hub stream's redaction strips bidi controls.
                pid: pidOf(root), name: chatOnly ? "Solo chat" : revealInvisible(path.basename(root) || root), displayPath: revealInvisible(project?.displayPath ?? displayFolder(root)),
                trusted: state.trustedFolders[root] === true, ...(lastOpenedAt !== undefined ? { lastOpenedAt } : {}),
                live: project !== undefined ? "open" : parked.has(root) ? "parked" : "closed",
                running: service !== undefined && service.activity() !== undefined, pendingPrompt: (service?.pending().length ?? 0) > 0,
                ...(project && checkingAccount(project) ? { checkingAccount: true } : {}),
                ...(branch && !chatOnly ? { branch } : {}), ...(sessionId && !chatOnly ? { currentSession: sessionId } : {}),
                ...(active && !chatOnly ? { activity: { owner: active.owner, state: active.state, at: active.at, files: active.files, ...(active.model ? { model: active.model } : {}) } } : {}),
                chatOnly, sessionCount, ...(heldBy !== undefined ? { heldBy } : {}),
            };
        }));
    }
    /**
     * The project list on the hub stream; nothing after shutdown (its frame is the last one). One read at a
     * time: a call during a read reads again after it, so a slower, older read never lands last.
     */
    let announcing = false;
    let announceAgain = false;
    const announce = () => {
        if (closed)
            return;
        if (announcing) {
            announceAgain = true;
            return;
        }
        announcing = true;
        void (async () => {
            do {
                announceAgain = false;
                try {
                    const items = await projects();
                    if (!closed)
                        options.events.publish({ type: "projects", items });
                }
                catch (error) {
                    log(`hub projects: ${errorKind(error)}`);
                }
            } while (announceAgain && !closed);
            announcing = false;
        })();
    };
    /** One admission at a time: the cap check, the park it may need and the creation are not interleaved. */
    function admitted(work) {
        const next = admission.then(work);
        admission = next.catch(() => undefined);
        return next;
    }
    async function park(project) {
        const record = await project.park();
        live.delete(project.root);
        parked.set(project.root, record);
    }
    async function makeRoom(returning) {
        if (live.size < maxLive)
            return;
        const projects = [...live.values()];
        if (options.maxLive === undefined && live.size === maxLive && returning !== undefined &&
            parked.has(returning) && canReturnToOriginal(returning, projects))
            return;
        const idle = projects.filter((project) => !project.chatOnly && project.idle()).sort((a, b) => a.lastActive() - b.lastActive());
        // Reclaim any return slot as well as the ordinary slot, without partially
        // evicting an idle chat when all other projects are working.
        const needed = live.size - maxLive + 1;
        if (idle.length < needed)
            throw new HubError("limit");
        for (const victim of idle.slice(0, needed))
            await park(victim);
    }
    const baseDeps = {
        lang: options.lang, timeZone, clock, gatewayFactory, ...(options.discover ? { discover: options.discover } : {}), ...(options.modeChanged ? { modeChanged: options.modeChanged } : {}),
        ...(options.sandboxAudit ? { sandboxAudit: options.sandboxAudit } : {}),
        ...(options.appPort ? { appPort: options.appPort } : {}), ...(options.openSandbox ? { openSandbox: options.openSandbox } : {}), onEpochError: (error) => log(`write epoch: ${errorKind(error)}`)
    };
    async function createLive(root, displayPath, chatOnly, restore, continueLast = false) {
        const state = await readState();
        const changes = restore !== undefined ? await restoredChanges(restore) : undefined;
        const consents = options.modelConsents;
        const project = await openLiveProject({
            ...baseDeps, root, displayPath, chatOnly, state, continueLast,
            ...(consents ? { connect: (ref) => consents.create(pidOf(root), ref) } : {}),
            ...(restore !== undefined && changes !== undefined ? { restore: { changes, ...(restore.lastSessionId !== undefined ? { sessionId: restore.lastSessionId } : {}) } } : {}),
        });
        live.set(root, project);
        parked.delete(root);
        // Every tab's sidebar shows "working" and "waits for you" from the hub list (§5.1), so it follows the work.
        let announced;
        project.session.service.subscribe((frame) => {
            if (frame.e.type === "info" && frame.e.work && announced !== frame.e.work.at) {
                announced = frame.e.work.at;
                announce();
            }
            if (LIST_FRAMES.has(frame.e.type) && (frame.e.type !== "activity" || frame.e.kind === "turn"))
                announce();
        });
        return project;
    }
    /** Presence (423), the cap (409) and the LiveProject, for a gated root or an unpark. */
    async function admitRoot(root, continueLast = false) {
        if (closed)
            throw new HubError("closed");
        const existing = live.get(root);
        if (existing !== undefined)
            return existing;
        const heldBy = holderIn(await liveMarkers(), root);
        if (heldBy !== undefined)
            throw new HubError("locked", heldBy);
        const project = await admitted(async () => {
            const again = live.get(root);
            if (again !== undefined)
                return again;
            if (closed)
                throw new HubError("closed");
            await makeRoom(root);
            return createLive(root, displayFolder(root), false, parked.get(root), continueLast);
        });
        await recordRecent(root, clock()).catch((error) => log(`recent projects: ${errorKind(error)}`));
        return project;
    }
    async function admitChatOnly(from) {
        return admitted(async () => {
            if (closed)
                throw new HubError("closed");
            await makeRoom();
            const root = await realpath(await mkdtemp(path.join(tmpdir(), "freevibe-chat-")));
            return createLive(root, displayFolder(from), true);
        });
    }
    /**
     * P87: start entering the sandbox of an open project; the switch keeps the outcome (a failure card, §7.3).
     * A project this request opened takes the sandbox's auto-edit, as `freevibe --sandbox` does; one already open
     * keeps its mode, as entering from the switch does (S9B-R2-02).
     */
    function enterSandbox(project, firstSession) {
        if (project.chatOnly)
            return;
        void project.session.sandbox.enter(firstSession ? { firstSession } : {}).catch((error) => log(`open in sandbox: ${errorKind(error)}`));
    }
    async function admit(gate, continueLast, sandbox = false) {
        if (gate.kind === "cancelled" || gate.kind === "refused")
            return { kind: "failed", reason: gate.kind };
        try {
            const wasLive = gate.kind !== "chat-only" && live.has(gate.root);
            const project = gate.kind === "chat-only" ? await admitChatOnly(gate.from) : await admitRoot(gate.root, continueLast);
            if (sandbox)
                enterSandbox(project, !wasLive);
            return { kind: "open", pid: project.pid };
        }
        catch (error) {
            if (error instanceof HubError)
                return { kind: "failed", reason: error.code, ...(error.heldBy !== undefined ? { heldBy: error.heldBy } : {}) };
            log(`open project: ${errorKind(error)}`);
            return { kind: "failed", reason: "failed" };
        }
    }
    function startFlight(key, root, chatOnly, continueLast, chain, sandbox = false) {
        let wake = () => undefined;
        let signal = new Promise((resolve) => { wake = resolve; });
        const bump = () => {
            const done = wake;
            signal = new Promise((resolve) => { wake = resolve; });
            done();
        };
        // A chat-only chain opens its card synchronously, so the state exists before the chain starts.
        const state = { chain, done: false };
        const outcome = runFolderGate(root, chatOnly, {
            broker: options.broker, readState, trust: trustProject, createFolder: createProjectFolder, chain,
            trustFacts: options.trustFacts ?? (() => loadRuntime().then(trustFactsFrom)),
            onPrompt: (id) => {
                state.current = id;
                if (id !== undefined)
                    state.first ??= id;
                bump();
            },
        }).then((gate) => admit(gate, continueLast, sandbox), (error) => {
            log(`folder gate: ${errorKind(error)}`);
            return { kind: "failed", reason: "failed" };
        });
        const flight = { state, outcome, changed: () => signal };
        void outcome.then((result) => {
            state.done = true;
            flights.delete(key);
            bump();
            if (state.first !== undefined) {
                options.events.publish(result.kind === "open"
                    ? { type: "project-opened", pid: result.pid, promptId: state.first, chain }
                    : { type: "project-open-failed", reason: publicReason(result.reason), promptId: state.first, chain, ...(result.heldBy !== undefined ? { heldBy: result.heldBy } : {}) });
            }
            announce();
        });
        flights.set(key, flight);
        return flight;
    }
    async function answerOf(flight) {
        for (;;) {
            if (flight.state.done) {
                const result = await flight.outcome;
                if (result.kind === "open")
                    return { status: "open", pid: result.pid };
                throw new HubError(result.reason, result.heldBy);
            }
            if (flight.state.current !== undefined)
                return { status: "awaiting-consent", promptId: flight.state.current };
            await Promise.race([flight.outcome.then(() => undefined), flight.changed()]);
        }
    }
    function unpark(record) {
        const running = unparks.get(record.root);
        if (running !== undefined)
            return running;
        const next = admitRoot(record.root).finally(() => {
            unparks.delete(record.root);
            announce();
        });
        unparks.set(record.root, next);
        return next;
    }
    const idleTimer = setInterval(() => { void hub.sweepIdle(); }, IDLE_SWEEP_MS);
    idleTimer.unref();
    const hub = {
        browser,
        async open(request) {
            if (closed)
                throw new HubError("closed");
            const root = await requestedFolder(request, browser, (pid) => hub.rootOf(pid));
            const chatOnly = request.chatOnly === true;
            const existing = chatOnly ? undefined : live.get(root);
            if (existing !== undefined) {
                existing.touch();
                if (request.sandbox === true)
                    enterSandbox(existing, false);
                await recordRecent(root, clock()).catch(() => undefined);
                return { status: "open", pid: existing.pid };
            }
            const key = `${chatOnly ? "chat" : "folder"}:${root}`;
            const flight = flights.get(key) ?? startFlight(key, root, chatOnly, request.continueLast === true, request.chain ?? newChainId(), request.sandbox === true);
            request.onChain?.(flight.state.chain);
            return answerOf(flight);
        },
        async project(pid) {
            const found = byPid(pid);
            if (found !== undefined)
                return found;
            const record = parkedByPid(pid);
            if (record === undefined)
                throw new HubError("not-found");
            return unpark(record);
        },
        live: byPid,
        liveProjects: () => [...live.values()],
        refreshProjects: announce,
        async rootOf(pid) {
            const known = byPid(pid)?.root ?? parkedByPid(pid)?.root;
            if (known !== undefined)
                return known;
            return recentsOf(await readState()).find((entry) => pidOf(entry.root) === pid)?.root;
        },
        projects,
        async closeProject(pid) {
            const project = byPid(pid);
            const record = parkedByPid(pid);
            if (project === undefined && record === undefined)
                return false;
            if (project !== undefined) {
                live.delete(project.root);
                await project.close();
            }
            if (record !== undefined)
                parked.delete(record.root);
            announce();
            return true;
        },
        async removeRecent(pid) {
            const root = recentsOf(await readState()).find((entry) => pidOf(entry.root) === pid)?.root;
            if (root === undefined)
                return false;
            await forgetRecent(root);
            announce();
            return true;
        },
        findPrompt(id) {
            for (const project of live.values()) {
                const prompt = project.session.service.pending().find((candidate) => candidate.id === id);
                if (prompt !== undefined)
                    return { project, prompt };
            }
            return undefined;
        },
        async sweepIdle() {
            const now = clock();
            const due = [...live.values()].filter((project) => !project.chatOnly && project.watchers() === 0 && project.idle() && now - project.lastActive() >= idleParkMs);
            for (const project of due) {
                await admitted(() => park(project)).catch((error) => log(`idle park: ${errorKind(error)}`));
            }
            if (due.length > 0)
                announce();
        },
        restartAll(reason) {
            clearLiveCatalogCache();
            for (const project of live.values()) {
                const service = project.session.service;
                const when = service.requestRestart(reason);
                if (when === "closed")
                    continue;
                options.events.publish({ type: "restart", pid: project.pid, when });
                void service.restarted().then(() => options.events.publish({ type: "restart", pid: project.pid, when: "done" }), (error) => log(`restart: ${errorKind(error)}`));
            }
        },
        async shutdown() {
            if (closed)
                return;
            closed = true;
            clearInterval(idleTimer);
            // An admission already running finishes first, so the project it creates is closed below, not leaked.
            await admission;
            const open = [...live.values()];
            live.clear();
            parked.clear();
            await Promise.all(open.map((project) => project.close().catch((error) => log(`close project: ${errorKind(error)}`))));
            options.events.publish({ type: "shutdown" });
        },
    };
    return hub;
}
/** The reasons the hub stream names (§2.7 HostEvent); `not-found` and `closed` read as failed. */
function publicReason(reason) {
    return reason === "cancelled" || reason === "locked" || reason === "refused" || reason === "limit" ? reason : "failed";
}
