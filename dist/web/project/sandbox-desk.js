/**
 * The web's sandbox switch and panel for one project (web spec §2.5, §7.1, §7.2, §7.4), over the
 * service's SandboxControl (the same enter, exit, network and apply rules as the TUI):
 *  - enter starts the service's `sandbox-open` activity and answers at once (202); its progress is the
 *    `sandbox-progress` frames, Cancelar is the project's abort, and the outcome is kept for `state()` and
 *    published as an `info` line to every client (failure sentence §7.3, in-use, network fail closed);
 *  - exit answers the host mode it left the session in (`hostModeAfterSandbox`) and tells every client so as
 *    an `info` line, "Has vuelto a tu ordenador · modo X" (P58);
 *  - the network applies live and is saved only when the sandbox took it (fail closed, §7.4), then every
 *    client is told, "Red del sandbox configurada: con internet" (the TUI's confirmation);
 *  - the diff is read inside the copy's quiescence hold; the panel shows 40 entries and a count;
 *  - apply is the §7.5 review card (sandbox-apply.ts), refused while an activity runs, and cancelled when a
 *    turn or a command starts before its answer (§7.5 step 1); each listed file's diff is read by the card's
 *    index (sandbox-file-diff.ts, P64);
 *  - exec and rerun run one command inside the sandbox (sandbox-exec.ts), entering first when it is off
 *    (P61, P62); the panel lists the copy's changes with their review group (P63) and the isolation facts.
 * Nothing here invents a value: every field comes from the open sandbox, the copy on disk or the outcome.
 */
import { readTreeFileNoFollow } from "../../agent/sandbox/copy-read.js";
import { diffSandboxWorkspace, existingSandboxCopy } from "../../agent/sandbox/manager.js";
import { reviewSandboxChanges } from "../../agent/sandbox/review/apply-review.js";
import { fill } from "../../agent/service/card-spec.js";
import { SANDBOX_COPY, sandboxFailureText } from "../../agent/service/copy-sandbox.js";
import { runInSandbox } from "./sandbox-exec.js";
import { applyFileDiff, reviewEntryOf } from "./sandbox-file-diff.js";
/** Entries the panel lists before "+{n} más" (§7.2). */
export const PANEL_DIFF_MAX = 40;
export const SANDBOX_DESK_COPY = {
    inUse: { es: "El sandbox de este proyecto lo está usando otra ventana de freevibe.", en: "This project's sandbox is in use by another freevibe window." },
    entered: { es: "Ahora la IA trabaja en el sandbox · {n}", en: "The AI now works in the sandbox · {n}" },
    online: { es: "con internet", en: "with internet" },
    offline: { es: "sin internet", en: "without internet" },
    enterFailed: { es: "No se pudo entrar en el sandbox ({r}). La IA sigue en tu ordenador.", en: "Could not enter the sandbox ({r}). The AI stays on your computer." },
    left: { es: "Has vuelto a tu ordenador · modo {m}", en: "Back on your computer · {m} mode" },
    networkSet: { es: "Red del sandbox configurada: {n}.", en: "Sandbox network set: {n}." },
    applyCancelled: { es: "Revisión cancelada: empezó otra tarea. Vuelve a abrir «Revisar y aplicar» cuando termine.", en: "Review cancelled: another task started. Open «Review and apply» again when it ends." },
    resumeCancelled: { es: "No se ha entrado en el sandbox: empezó otra tarea en tu ordenador. Vuelve a elegir el sandbox cuando termine.", en: "The sandbox was not entered: another task started on your computer. Choose the sandbox again when it ends." },
    resumeLate: { es: "No se ha entrado en el sandbox: hay una tarea en marcha. Vuelve a elegirlo cuando termine.", en: "The sandbox was not entered: a task is running. Choose it again when it ends." },
};
/** The mode names of the status line (the TUI's footer words), for the exit line. */
export const MODE_NAMES = {
    ask: { es: "Preguntar", en: "Ask" },
    "auto-edit": { es: "Editar sin preguntar", en: "Edit without asking" },
    auto: { es: "Auto", en: "Auto" },
    full: { es: "Permisos completos", en: "Full permissions" },
    "accept-all": { es: "Aceptar todo", en: "Accept all" },
    plan: { es: "Solo planear", en: "Plan only" },
};
const networkName = (network) => (network === "online" ? SANDBOX_DESK_COPY.online : SANDBOX_DESK_COPY.offline);
export function createSandboxDesk(deps) {
    const { service } = deps;
    const sandbox = service.sandbox;
    let last;
    const info = (tone, text) => service.publish({ type: "info", tone, text });
    let lastCommand;
    // §7.5 step 1: a turn or a command that starts before the review's answer could change the copy under
    // it; the card is cancelled (the answer would write nothing anyway) and every client is told why.
    // The resume question (§7.1) is cancelled the same way (S9B-R1-04): the turn already runs on the host, so a
    // later "Seguir con la copia" could not enter anyway, and the user is told instead of nothing happening.
    service.subscribe((frame) => {
        const e = frame.e;
        if (e.type !== "activity" || e.state !== "start" || (e.kind !== "turn" && e.kind !== "shell"))
            return;
        // Only work on the host can make the resume question stale (S9B-R2-01): the card asks about entering.
        const onHost = sandbox.current() === undefined;
        const cancelAll = (kind, text) => {
            const open = service.pending().filter((prompt) => prompt.kind === kind);
            for (const prompt of open)
                service.cancelPrompt(prompt.id);
            if (open.length > 0)
                info("warn", text);
        };
        cancelAll("confirm/sandbox-apply", SANDBOX_DESK_COPY.applyCancelled);
        if (onHost)
            cancelAll("confirm/sandbox-resume", SANDBOX_DESK_COPY.resumeCancelled);
    }, service.stream().lastSeq);
    /** The outcome as every client sees it, and as `state()` keeps it. */
    const settle = (outcome) => {
        switch (outcome.status) {
            case "entered": {
                last = { status: "entered", network: outcome.network };
                deps.audit?.({ event: "sandbox.on", fields: { network: outcome.network, requested: outcome.requested } });
                info("ok", fill(SANDBOX_DESK_COPY.entered, { n: networkName(outcome.network) }));
                // Online asked, none granted: the sandbox stays offline and says why (fail closed, §7.4).
                if (outcome.requested === "online" && outcome.network !== "online")
                    info("warn", SANDBOX_COPY.offline);
                return;
            }
            case "failed": {
                const text = sandboxFailureText(outcome.failure);
                last = { status: "failed", failure: outcome.failure, text };
                info("error", text);
                return;
            }
            case "in-use":
                last = { status: "in-use", text: SANDBOX_DESK_COPY.inUse };
                info("error", SANDBOX_DESK_COPY.inUse);
                return;
            case "cancelled":
                last = { status: "cancelled" };
                return;
            default:
                return;
        }
    };
    const refusal = () => {
        if (deps.chatOnly)
            return { status: "refused", reason: "chat-only" };
        if (sandbox.current() !== undefined)
            return { status: "already" };
        if (service.activity() !== undefined)
            return { status: "refused", reason: "busy" };
        return undefined;
    };
    const start = (request) => sandbox.enter(request).then((outcome) => {
        settle(outcome);
        return outcome;
    }, (error) => {
        // The session could not be reopened inside the sandbox: it stays on the host, and every client is told.
        const text = fill(SANDBOX_DESK_COPY.enterFailed, { r: deps.redact(error instanceof Error ? error.message : String(error)) });
        last = { status: "error", text };
        info("error", text);
        return { status: "cancelled" };
    });
    /** P61: refused like `!` (chat-only, webShell off) or while something runs; enters first when off. */
    const execute = async (command) => {
        const exec = deps.exec;
        if (deps.chatOnly || exec === undefined)
            return { status: "refused", reason: "chat-only", command };
        if (!(await (deps.webShell ?? (async () => true))()))
            return { status: "refused", reason: "web-shell-off", command };
        if (service.activity() !== undefined || service.queued().length > 0)
            return { status: "refused", reason: "busy", command };
        // The resume question decides how the sandbox is entered (keep the copy or start over, and its network):
        // a command does not enter around it (S9B-R2-01).
        if (service.pending().some((prompt) => prompt.kind === "confirm/sandbox-resume"))
            return { status: "refused", reason: "resume-pending", command };
        lastCommand = command;
        const run = () => runInSandbox(command, { ...exec, service });
        const refused = refusal();
        if (refused?.status === "already")
            return { status: "started", done: run(), command };
        if (refused !== undefined)
            return { ...refused, command };
        // Entering for a command keeps a previous copy (nothing is lost); "Empezar de cero" is the panel's own.
        const done = start({ fresh: false }).then((outcome) => (outcome.status === "entered" ? run() : undefined));
        return { status: "entering", done, command };
    };
    return {
        async state() {
            const network = sandbox.network();
            const copy = deps.chatOnly ? undefined : await (deps.existingCopy ?? existingSandboxCopy)(deps.root).catch(() => undefined);
            const lease = sandbox.current()?.executor.lease;
            return {
                on: network !== undefined,
                ...(network !== undefined ? { network } : {}),
                ...(network !== undefined ? { tier: lease?.tier ?? "unknown", grade: lease?.grade ?? "attended" } : {}),
                ...(lastCommand !== undefined ? { lastCommand: deps.redact(lastCommand) } : {}),
                opening: service.activity() === "sandbox-open",
                existingCopy: copy !== undefined,
                chatOnly: deps.chatOnly,
                ...(last !== undefined ? { last } : {}),
            };
        },
        async enter(request) {
            const refused = refusal();
            if (refused !== undefined)
                return refused;
            // §7.1: with no explicit choice, a previous copy is a question first (keep it, or start from scratch).
            if (request.fresh !== undefined)
                return { status: "started", done: start(request) };
            const question = await sandbox.askResume();
            if (question.status === "refused")
                return { status: "refused", reason: question.reason };
            if (question.status === "none") {
                const late = refusal();
                return late ?? { status: "started", done: start(request) };
            }
            const done = question.done.then((choice) => {
                if (choice === undefined)
                    return { status: "cancelled" };
                if (refusal() === undefined)
                    return start({ ...request, fresh: choice.fresh });
                // An answer that can no longer enter says so (S9B-R1-04), instead of closing the card with nothing.
                info("warn", SANDBOX_DESK_COPY.resumeLate);
                return { status: "refused", reason: "busy" };
            });
            return { status: "awaiting-consent", promptId: question.promptId, done };
        },
        async exit() {
            const left = await sandbox.exit();
            if (left.status === "left") {
                deps.audit?.({ event: "sandbox.off", fields: { mode: left.mode } });
                info("ok", fill(SANDBOX_DESK_COPY.left, { m: MODE_NAMES[left.mode] }));
            }
            return left;
        },
        async setNetwork(network) {
            const changed = await sandbox.setNetwork(network);
            if (changed.status !== "applied")
                return changed;
            await deps.saveNetwork(changed.network);
            deps.audit?.({ event: "sandbox.network", fields: { network: changed.network } });
            // The TUI's confirmation, to every client once the change is applied and saved (S9a-R2-06).
            info("ok", fill(SANDBOX_DESK_COPY.networkSet, { n: networkName(changed.network) }));
            return changed;
        },
        async diff() {
            const copy = sandbox.current()?.executor;
            if (copy === undefined)
                return { status: "not-open" };
            const held = await copy.whileQuiescent(async () => {
                const entries = await (deps.diff ?? diffSandboxWorkspace)(deps.root, copy.root);
                // The review's group of each listed change; a review that fails leaves the list without groups.
                const shown = entries.slice(0, PANEL_DIFF_MAX);
                const reviewed = await (deps.review ?? reviewSandboxChanges)(deps.root, copy.root, { only: new Set(shown.map((entry) => entry.path)) }).catch(() => []);
                const groups = new Map(reviewed.map((entry) => [entry.path, entry.group]));
                // Only reviewed raster changes, while the copy is quiescent. Never accept a browser-supplied path.
                const previews = new Map();
                let remaining = 1_500_000;
                for (const entry of shown) {
                    if (previews.size >= 3 || remaining <= 0)
                        break;
                    if (groups.get(entry.path) !== "media" || !/\.(png|jpe?g|webp)$/iu.test(entry.path))
                        continue;
                    const bytes = await readTreeFileNoFollow(copy.root, entry.path, { maxBytes: remaining }).catch(() => undefined);
                    if (!bytes)
                        continue;
                    const mime = bytes.subarray(0, 8).toString("hex") === "89504e470d0a1a0a" ? "png"
                        : bytes.subarray(0, 3).toString("hex") === "ffd8ff" ? "jpeg"
                            : bytes.subarray(0, 4).toString() === "RIFF" && bytes.subarray(8, 12).toString() === "WEBP" ? "webp" : undefined;
                    if (mime === undefined)
                        continue;
                    remaining -= bytes.length;
                    previews.set(entry.path, "data:image/" + mime + ";base64," + bytes.toString("base64"));
                }
                return { total: entries.length, entries: shown.map((entry) => {
                        const group = groups.get(entry.path) ?? (entry.kind === "deleted" ? "deleted" : undefined);
                        const preview = previews.get(entry.path);
                        return group === undefined ? entry : { ...entry, group, ...(preview ? { preview } : {}) };
                    }) };
            });
            if (!held.ok)
                return { status: "sandbox-busy" };
            return { status: "ok", entries: held.value.entries, total: held.value.total };
        },
        apply: () => sandbox.review(),
        async applyDiff(promptId, index) {
            const entry = reviewEntryOf(service.pending(), promptId, index);
            if (entry === undefined)
                return { status: "not-found" };
            const copy = sandbox.current()?.executor;
            if (copy === undefined)
                return { status: "sandbox-busy" };
            return applyFileDiff(deps.root, copy, entry);
        },
        exec: (command) => execute(command),
        rerun: () => (lastCommand === undefined ? Promise.resolve({ status: "refused", reason: "no-command" }) : execute(lastCommand)),
        reset: () => sandbox.reset(),
    };
}
