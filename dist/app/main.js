import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startEmbeddedGateway } from "../agent/gateway/embedded.js";
import { runHeadless } from "../agent/headless.js";
import { parseRunLimits } from "../agent/headless-limits.js";
import { headlessRoles, headlessSessionModel } from "../agent/orchestrator/session-roles.js";
import { resolveShell } from "../agent/exec/shell.js";
import { createSecretSet, redactWith } from "../agent/fs/secret-set.js";
import { createSandboxCommandAutoApproval } from "../agent/permissions/policy.js";
import { isMintedExecutor } from "../agent/sandbox/executor.js";
import { openPersistentSandbox } from "../agent/sandbox/manager.js";
import { isMintedLease } from "../agent/sandbox/probe.js";
import { createSessionStore } from "../agent/session-store.js";
import { flagBool, flagString } from "../commands/types.js";
import { getLang } from "../lib/lang.js";
import { freevibePaths } from "../lib/paths.js";
import { markProject } from "../lib/project-presence.js";
import { sharedWrites } from "../lib/write-epoch.js";
import { headlessEpochFailure, lateEpochFailureSink } from "./epoch-failure.js";
import { createChangeTracker } from "../agent/permissions/changes.js";
import { safeLabel, stripTerminal } from "../lib/sanitize.js";
import { ui } from "../lib/safe-text.js";
import { out } from "../lib/term.js";
import { discoverAllReadyModels } from "../providers/live-catalog.js";
import { readyProviders } from "../providers/readiness.js";
import { createLineScreen } from "../tui/line-screen.js";
import { createRichScreen } from "../tui/rich-screen.js";
import { createTerminal } from "../tui/terminal.js";
import { readAppState, modeFor, trustProject } from "./app-state.js";
import { AppController, hostExecutorFor, viewContext } from "./controller.js";
import { chooseFirstLanguage } from "./first-language.js";
import { webPanelLineFor } from "./presence-line.js";
import { sandboxInUse, sessionInOtherProcess } from "./views/in-use.js";
import { createProjectFolder, inspectFolder } from "./trust.js";
import { FOLDER_COPY } from "../agent/service/copy.js";
import { chatOnlyPrompt, firstRunPrompt, homeFolderPrompt, nextTimeLine, refusedFolderPrompt } from "./views/first-run.js";
import { webAccessFlags } from "./web-flags.js";
export function useLineMode(plain, saved, env = process.env, platform = process.platform, input = process.stdin) {
    const legacyWindows = platform === "win32" && !env.WT_SESSION && env.TERM_PROGRAM !== "vscode" && env.ConEmuANSI !== "ON";
    return plain || env.FREEVIBE_TUI === "plain" || env.TERM === "dumb" || saved === "plain" || !input.isTTY || typeof input.setRawMode !== "function" || (legacyWindows && saved !== "rich");
}
function createScreen(plain, saved) {
    if (useLineMode(plain, saved))
        return createLineScreen();
    return createRichScreen(createTerminal({ input: process.stdin, output: process.stdout, env: process.env, platform: process.platform }));
}
async function selectFolder(screen, first) {
    if (first.kind === "normal")
        return { folder: first, chatOnly: false };
    const ctx = viewContext(screen);
    let choice;
    if (first.kind === "home") {
        choice = await screen.choose(homeFolderPrompt(ctx));
    }
    else {
        choice = await screen.choose(refusedFolderPrompt(first.reason, ctx));
    }
    if (choice === "exit")
        return undefined;
    if (choice === "stay")
        return { folder: first, chatOnly: first.kind === "refused" };
    const name = await screen.readLine(ui(FOLDER_COPY.folderName));
    if (!name)
        return undefined;
    const root = await createProjectFolder(name);
    const folder = await inspectFolder(root);
    if (folder.kind === "refused")
        return undefined;
    process.chdir(root);
    screen.commit([nextTimeLine(root)]);
    return { folder, chatOnly: false };
}
function fail(text) { out.error(text); return 2; }
export async function runApp(context) {
    const { args, flags } = context;
    if (args.length > 0)
        return fail(ui({ en: "Use -p before a one-turn prompt.", es: "Usa -p antes de una tarea de un turno." }));
    if (["detach", "until"].some((flag) => flags[flag] !== undefined)) {
        return fail(ui({ en: "The unattended detached runner is unavailable.", es: "El modo desatendido en segundo plano no está disponible." }));
    }
    const sandbox = flagBool(flags, "sandbox");
    const rawNet = flagString(flags, "sandbox-net");
    if (rawNet !== undefined && rawNet !== "online" && rawNet !== "offline") {
        return fail(ui({ en: "--sandbox-net must be online or offline.", es: "--sandbox-net debe ser online u offline." }));
    }
    const sandboxNet = rawNet === "offline" ? "offline" : rawNet === "online" ? "online" : undefined;
    const sandboxFresh = flagBool(flags, "fresh");
    const prompt = flagString(flags, "prompt");
    const mode = modeFor(flagString(flags, "mode"));
    if (flags.mode !== undefined && !mode)
        return fail(ui({ en: "Mode must be ask, edit, auto, or plan.", es: "El modo debe ser preguntar, editar, auto o plan." }));
    if ((flags.model !== undefined && !flagString(flags, "model")) || flags.lang === true) {
        return fail(ui({ en: "--model and --lang require a value.", es: "--model y --lang requieren un valor." }));
    }
    if (prompt === undefined && (flags["allow-edits"] !== undefined || flags["allow-web"] !== undefined || flags["allow-tests"] !== undefined || context.allowCommands?.length || flags.json !== undefined)) {
        return fail(ui({ en: "--allow-edits, --allow-command, --allow-web, --allow-tests and --json require -p.", es: "--allow-edits, --allow-command, --allow-web, --allow-tests y --json requieren -p." }));
    }
    const rawWeb = flags["allow-web"];
    const web = webAccessFlags(context.allowWeb ?? (rawWeb === undefined ? [] : [rawWeb]));
    if (!web.ok)
        return fail(web.error);
    // --max-requests / --max-time (Codex's ranges): only for -p, and absent means no bound.
    const limits = parseRunLimits(flags["max-requests"], flags["max-time"]);
    if (limits === undefined) {
        return fail(ui({ en: "--max-requests must be 10 to 1000 and --max-time 15m to 12h (e.g. 90m, 3h).", es: "--max-requests debe ir de 10 a 1000 y --max-time de 15m a 12h (ej. 90m, 3h)." }));
    }
    if (prompt === undefined && (limits.maxRequests !== undefined || limits.durationMs !== undefined)) {
        return fail(ui({ en: "--max-requests and --max-time require -p.", es: "--max-requests y --max-time requieren -p." }));
    }
    const first = await inspectFolder(process.cwd(), prompt !== undefined);
    const state = await readAppState();
    let current = state;
    const model = flagString(flags, "model");
    const continueLast = flagBool(flags, "continue");
    const abort = new AbortController();
    if (prompt !== undefined) {
        if (first.kind !== "normal")
            return fail(ui({ en: "Choose a regular project folder for headless work.", es: "Elige una carpeta de proyecto para trabajar sin interfaz." }));
        if (!current.privacyAck || current.trustedFolders[first.root] !== true) {
            return fail(ui({ en: "Open freevibe interactively and confirm this folder first.", es: "Abre freevibe en la terminal y confirma antes esta carpeta." }));
        }
        if (web.warning !== undefined)
            process.stderr.write(`! ${web.warning}\n`);
        // D11: -p marks the project (the web panel will not start agent work on it meanwhile) and never refuses.
        const presence = await markProject(first.root, "headless");
        const webLine = await webPanelLineFor(first.root, presence.agentId);
        if (webLine)
            out.error(webLine);
        const gateway = await startEmbeddedGateway({ local: { numCtx: current.localNumCtx, thinking: current.thinking } }).catch(async (error) => {
            await presence.release();
            throw error;
        });
        const stop = () => abort.abort();
        process.on("SIGINT", stop);
        process.on("SIGTERM", stop);
        let writer;
        let sandboxSession;
        let changes;
        try {
            let executor;
            let autoApproval;
            if (sandbox) {
                sandboxSession = await openPersistentSandbox({
                    projectRoot: first.root,
                    gatewayPort: gateway.port(),
                    network: (sandboxNet ?? current.sandboxNetwork) === "online" ? "bridge" : "none",
                    fresh: sandboxFresh,
                    signal: abort.signal,
                });
                if (!sandboxSession.ok && "inUse" in sandboxSession)
                    return fail(sandboxInUse());
                if (!sandboxSession.ok)
                    return fail(ui({ en: "Could not start the persistent sandbox VM.", es: "No se pudo iniciar la VM persistente del sandbox." }));
                executor = sandboxSession.executor;
                await presence.update({ sandbox: true });
                autoApproval = createSandboxCommandAutoApproval({ isMintedExecutor, isMintedLease });
            }
            else {
                executor = await hostExecutorFor({ gateway, root: first.root, state: current });
            }
            const redact = createSecretSet({ projectRoot: first.root, globalSecrets: gateway.secrets() }).redact;
            const store = createSessionStore({ redactor: { redact } });
            const previous = continueLast ? await store.latest(first.root) : undefined;
            const resumed = previous ? await store.resume(previous.id, { projectRoot: first.root, markLedgerStale: () => { } }) : undefined;
            if (resumed?.ok === false && resumed.reason === "other-process")
                return fail(sessionInOtherProcess());
            writer = resumed?.ok ? resumed.writer : store.start(first.root);
            let text = "";
            const json = flagBool(flags, "json");
            const publish = (event) => { out.line(JSON.stringify(event, (_name, value) => typeof value === "string" ? redact(stripTerminal(value)) : value)); };
            const flush = () => {
                if (!text)
                    return;
                if (json)
                    publish({ type: "text", text });
                else
                    out.line(redact(stripTerminal(text)));
                text = "";
            };
            // The same live model list the app uses, so the session budgets its model's real context window.
            const liveModels = await discoverAllReadyModels(gateway.runtime(), { localInfo: gateway.localInfo(), marketCacheDir: freevibePaths().cache }).catch(() => []);
            const prefs = { preference: current.tierPreference, ...(current.budgetUsd !== undefined ? { budgetUsd: current.budgetUsd } : {}), wantsCheapPremium: true, efforts: [current.effort] };
            // The app's role choice (saved roles, else the live optimizer); -p runs the coder (free unless opted in).
            const roleInput = { runtime: gateway.runtime(), liveModels, ...(gateway.localInfo() ? { localInfo: gateway.localInfo() } : {}), state: current };
            const architect = headlessRoles(roleInput).architect;
            // F4: -p's writes bump the project's epoch; the finally waits for the last bump before the marker goes.
            // S3-R1-04: a failed bump is one redacted stderr line; the local note still counts.
            const onError = headlessEpochFailure((line) => { process.stderr.write(line); }, redact);
            changes = createChangeTracker({ shared: sharedWrites(first.root, presence.agentId, "headless", { onError }) });
            const result = await runHeadless({
                executor, gateway, prompt, liveModels, fallback: { liveModels, prefs, ...(architect ? { architect } : {}) }, lang: getLang(), mode: mode ?? (sandbox ? "auto-edit" : current.mode), model: headlessSessionModel({ ...roleInput, ...(model ? { flag: model } : {}), projectModel: current.projectModels[first.root] }),
                allowEdits: sandbox ? true : flagBool(flags, "allow-edits"), allowCommands: context.allowCommands, allowWeb: web.allowWeb, ...(web.allowWebHosts ? { allowWebHosts: web.allowWebHosts } : {}), allowTests: flagBool(flags, "allow-tests"), signal: abort.signal,
                ...(autoApproval ? { autoApproval } : {}),
                changes,
                stepCap: current.stepCap, shell: resolveShell({ override: current.shell }), history: resumed?.ok ? resumed.session.entries : undefined, writer,
                ...(current.budgetUsd !== undefined ? { budgetUsd: current.budgetUsd } : {}),
                ...(current.maxStepUsd !== undefined ? { maxStepUsd: current.maxStepUsd } : {}),
                ...(limits.maxRequests !== undefined ? { maxRequests: limits.maxRequests } : {}),
                ...(limits.durationMs !== undefined ? { deadlineMs: limits.durationMs } : {}),
                online: () => (sandboxSession?.ok ? sandboxSession.networkMode() === "bridge" : true),
                emit(event) {
                    if (event.type === "text")
                        text += event.text;
                    else if (event.type === "tool-start" || event.type === "turn-end" || event.type === "error") {
                        flush();
                        if (json)
                            publish(event);
                    }
                    else if (json)
                        publish(event);
                },
            });
            flush();
            if (result.refusedProjectTask) {
                out.error(ui({
                    en: "Tests and builds were not run: on your computer they would run the code the AI just wrote, with your account. Pass --allow-tests to allow them, or use --sandbox.",
                    es: "No se ejecutaron los tests ni los builds: en tu ordenador ejecutarían el código que la IA acaba de escribir, con tu cuenta. Añade --allow-tests para permitirlos, o usa --sandbox.",
                }));
            }
            if (!json && result.code !== 0 && !abort.signal.aborted)
                out.error(ui({ en: "The turn did not complete successfully.", es: "El turno no se completó correctamente." }));
            return abort.signal.aborted ? 130 : result.code;
        }
        finally {
            process.off("SIGINT", stop);
            process.off("SIGTERM", stop);
            try {
                await writer?.release();
            }
            finally {
                try {
                    if (sandboxSession?.ok)
                        await sandboxSession.close();
                }
                finally {
                    try {
                        await gateway.close();
                    }
                    finally {
                        await changes?.settled();
                        await presence.release();
                    }
                }
            }
        }
    }
    const screen = createScreen(flagBool(flags, "plain"), state.ui);
    let temporary;
    let controller;
    let gateway;
    let presence;
    const stop = () => { controller?.stop(); screen.stop(); };
    process.on("SIGTERM", stop);
    process.on("SIGINT", stop);
    try {
        screen.start();
        await chooseFirstLanguage(screen);
        const selected = await selectFolder(screen, first);
        if (!selected)
            return 0;
        const displayRoot = selected.folder.root;
        const untrusted = !current.privacyAck || current.trustedFolders[displayRoot] !== true;
        gateway = await startEmbeddedGateway({ local: { numCtx: current.localNumCtx, thinking: current.thinking } });
        if (untrusted) {
            const runtime = gateway.runtime();
            const keyless = readyProviders(runtime).find(({ kind, keyOptional }) => kind === "cloud" && keyOptional);
            const hour = keyless?.quotas.find(({ unit, window }) => unit === "requests" && window === "hour");
            const prompt = firstRunPrompt({
                folder: displayRoot,
                ...(keyless ? { keyless: { name: keyless.name, hourlyLimit: hour?.limit, sharedNetwork: hour?.scope === "ip", mayTrain: keyless.privacy.trainsOnFreeTier !== "no" } } : {}),
            }, viewContext(screen));
            const confirm = selected.chatOnly ? chatOnlyPrompt(prompt) : prompt;
            if (await screen.choose(confirm) !== "trust")
                return 0;
            if (!selected.chatOnly)
                current = await trustProject(displayRoot);
        }
        if (selected.chatOnly)
            temporary = await mkdtemp(join(tmpdir(), "freevibe-chat-"));
        else {
            // D11: the TUI marks the project and never refuses; it says so when the web panel has it open too.
            presence = await markProject(displayRoot, "tui");
            const webLine = await webPanelLineFor(displayRoot, presence.agentId);
            if (webLine)
                screen.commit([webLine]);
        }
        const root = temporary ?? displayRoot;
        // S3-R1-04: a failed bump becomes a notice line once the controller exists.
        const epochFailures = lateEpochFailureSink();
        controller = new AppController({ gateway, screen, root, displayRoot, chatOnly: selected.chatOnly,
            subfolder: selected.folder.kind !== "refused" && selected.folder.subfolder,
            state: current, mode, model, continueLast, sandbox, sandboxNet, sandboxFresh,
            ...(presence ? { sharedWrites: sharedWrites(displayRoot, presence.agentId, "tui", { onError: epochFailures.onError }) } : {}),
        });
        const reporting = controller;
        epochFailures.bind((error) => { reporting.reportEpochFailure(error); });
        await controller.run();
        return 0;
    }
    catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const redacted = gateway ? redactWith(stripTerminal(message), gateway.secrets()) : message;
        screen.commit([safeLabel(redacted, 500)]);
        return 1;
    }
    finally {
        process.off("SIGTERM", stop);
        process.off("SIGINT", stop);
        try {
            await controller?.close();
        }
        finally {
            try {
                screen.stop();
            }
            finally {
                try {
                    await gateway?.close();
                }
                finally {
                    try {
                        await presence?.release();
                    }
                    finally {
                        if (temporary)
                            await rm(temporary, { recursive: true, force: true });
                    }
                }
            }
        }
    }
}
