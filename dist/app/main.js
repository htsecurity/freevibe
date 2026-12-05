import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startEmbeddedGateway } from "../agent/gateway/embedded.js";
import { runHeadless } from "../agent/headless.js";
import { resolveShell } from "../agent/exec/shell.js";
import { createSecretSet, redactWith } from "../agent/fs/secret-set.js";
import { createSessionStore } from "../agent/session-store.js";
import { flagBool, flagString } from "../commands/types.js";
import { getLang } from "../lib/lang.js";
import { safeLabel, stripTerminal } from "../lib/sanitize.js";
import { ui } from "../lib/safe-text.js";
import { out } from "../lib/term.js";
import { readyProviders } from "../providers/readiness.js";
import { createLineScreen } from "../tui/line-screen.js";
import { createRichScreen } from "../tui/rich-screen.js";
import { createTerminal } from "../tui/terminal.js";
import { readAppState, modeFor, trustProject } from "./app-state.js";
import { AppController, hostExecutorFor, viewContext } from "./controller.js";
import { createProjectFolder, inspectFolder } from "./trust.js";
import { firstRunPrompt, homeFolderPrompt, nextTimeLine, refusedFolderLines } from "./views/first-run.js";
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
        choice = await screen.choose({
            title: ui({ en: "This folder is protected", es: "Esta carpeta está protegida" }),
            body: refusedFolderLines(first.reason, ctx),
            options: [
                { label: ui({ en: "Create a project folder", es: "Crea una carpeta para el proyecto" }), value: "create" },
                { label: ui({ en: "Continue with chat only", es: "Continuar en modo solo chat" }), value: "stay" },
                { label: ui({ en: "Quit", es: "Salir" }), value: "exit" },
            ], initialIndex: 2, cancelValue: "exit", tone: "danger",
        });
    }
    if (choice === "exit")
        return undefined;
    if (choice === "stay")
        return { folder: first, chatOnly: first.kind === "refused" };
    const name = await screen.readLine(ui({ en: "Project folder name:", es: "Nombre de la carpeta del proyecto:" }));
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
    // Sandbox mode is wired by its own slice. An isolation request must never fall back to host mode.
    if (["sandbox", "detach", "max-requests", "max-time", "until"].some((flag) => flags[flag] !== undefined)) {
        return fail(ui({ en: "The isolated app entry is unavailable.", es: "La entrada de la app aislada no está disponible." }));
    }
    const prompt = flagString(flags, "prompt");
    const mode = modeFor(flagString(flags, "mode"));
    if (flags.mode !== undefined && !mode)
        return fail(ui({ en: "Mode must be ask, edit, or plan.", es: "El modo debe ser preguntar, editar o plan." }));
    if ((flags.model !== undefined && !flagString(flags, "model")) || flags.lang === true) {
        return fail(ui({ en: "--model and --lang require a value.", es: "--model y --lang requieren un valor." }));
    }
    if (prompt === undefined && (flags["allow-edits"] !== undefined || context.allowCommands?.length || flags.json !== undefined)) {
        return fail(ui({ en: "--allow-edits, --allow-command and --json require -p.", es: "--allow-edits, --allow-command y --json requieren -p." }));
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
        const gateway = await startEmbeddedGateway({ local: { numCtx: current.localNumCtx, thinking: current.thinking } });
        const stop = () => abort.abort();
        process.on("SIGINT", stop);
        process.on("SIGTERM", stop);
        let writer;
        try {
            const executor = await hostExecutorFor({ gateway, root: first.root, state: current });
            const redact = createSecretSet({ projectRoot: first.root, globalSecrets: gateway.secrets() }).redact;
            const store = createSessionStore({ redactor: { redact } });
            const previous = continueLast ? await store.latest(first.root) : undefined;
            const resumed = previous ? await store.resume(previous.id, { projectRoot: first.root, markLedgerStale: () => { } }) : undefined;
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
            const result = await runHeadless({
                executor, gateway, prompt, lang: getLang(), mode: mode ?? current.mode, model: model ?? current.projectModels[first.root],
                allowEdits: flagBool(flags, "allow-edits"), allowCommands: context.allowCommands, signal: abort.signal,
                stepCap: current.stepCap, shell: resolveShell({ override: current.shell }), history: resumed?.ok ? resumed.session.entries : undefined, writer,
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
            if (!json && result.code !== 0 && !abort.signal.aborted)
                out.error(ui({ en: "The turn did not complete successfully.", es: "El turno no se completó correctamente." }));
            return abort.signal.aborted ? 130 : result.code;
        }
        finally {
            process.off("SIGINT", stop);
            process.off("SIGTERM", stop);
            try {
                await writer?.flush();
            }
            finally {
                await gateway.close();
            }
        }
    }
    const screen = createScreen(flagBool(flags, "plain"), state.ui);
    let temporary;
    let controller;
    let gateway;
    const stop = () => { controller?.stop(); screen.stop(); };
    process.on("SIGTERM", stop);
    process.on("SIGINT", stop);
    try {
        screen.start();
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
            const confirm = selected.chatOnly ? {
                ...prompt,
                body: [ui({ en: "Files and commands are disabled here. Sending a message may share it with a cloud provider.", es: "Aquí no se permiten archivos ni comandos. Si envías un mensaje, puede llegar a un proveedor en la nube." })],
                options: [{ label: ui({ en: "Continue with chat only", es: "Continuar en modo solo chat" }), value: "trust" }, { label: ui({ en: "Quit", es: "Salir" }), value: "exit" }],
                initialIndex: 1,
            } : { ...prompt, initialIndex: 1 };
            if (await screen.choose(confirm) !== "trust")
                return 0;
            if (!selected.chatOnly)
                current = await trustProject(displayRoot);
        }
        if (selected.chatOnly)
            temporary = await mkdtemp(join(tmpdir(), "freevibe-chat-"));
        const root = temporary ?? displayRoot;
        controller = new AppController({ gateway, screen, root, displayRoot, chatOnly: selected.chatOnly,
            subfolder: selected.folder.kind !== "refused" && selected.folder.subfolder,
            state: current, mode, model, continueLast,
        });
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
                    if (temporary)
                        await rm(temporary, { recursive: true, force: true });
                }
            }
        }
    }
}
