import { createAgentSession, DEFAULT_MODEL } from "../agent/loop.js";
import { createSessionStore } from "../agent/session-store.js";
import { createHostExecutor } from "../agent/exec/host-executor.js";
import { classifierShellFor, resolveShell } from "../agent/exec/shell.js";
import { classifyCommand } from "../agent/permissions/classify.js";
import { deniedByName, checkDenied, createDenyContext } from "../agent/fs/deny.js";
import { confinePath } from "../agent/fs/confine.js";
import { readHardened, looksBinary } from "../agent/tools/read-file.js";
import { createUndoJournal } from "../agent/undo.js";
import { createSecretSet } from "../agent/fs/secret-set.js";
import { entryChars, estimateTokens } from "../agent/context.js";
import { allProviderEnvNames } from "../gateway/targets.js";
import { getLang } from "../lib/lang.js";
import { stripTerminal } from "../lib/sanitize.js";
import { ui, uiFormat } from "../lib/safe-text.js";
import { readyProviders, hasKey } from "../providers/readiness.js";
import { createMarkdownStream, renderMarkdown } from "../tui/markdown.js";
import { EMPTY_LIVE } from "../tui/screen.js";
import { createTheme, themeOptions } from "../tui/theme.js";
import { privacyOf } from "../usage/view.js";
import { VERSION } from "../version.js";
import { PERMISSION_MODES, updateAppState } from "./app-state.js";
import { openInputHistory } from "./input-history.js";
import { classifyInput, completeSlash, completeFile } from "./slash.js";
import { suspendCommand } from "./suspend.js";
import { appUsageRows } from "./usage.js";
import { footerLines } from "./views/footer.js";
import { label as safeLabel, quotaOf } from "./views/format.js";
import { fullDiffLines, permissionPrompt, permissionScrollback, placePermissionPrompt } from "./views/permission-prompt.js";
import { quotaCardPrompt } from "./views/quota-card.js";
import { countdownStatus, eventLines, questionPrompt, thinkingStatus, userLines, waitingStatus } from "./views/turn.js";
import { toolCardLines } from "./views/tool-card.js";
import { welcomeLines } from "./views/welcome.js";
import { runSlash } from "./commands/index.js";
export function viewContext(screen) {
    return {
        width: Math.max(1, screen.columns() - 1), now: Date.now(),
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        theme: createTheme(themeOptions({ env: process.env, platform: process.platform, isTTY: process.stdout.isTTY === true, mode: screen.kind })),
    };
}
export function hostExecutorFor(options) {
    const { gateway, root, state } = options;
    return createHostExecutor({ root, shell: resolveShell({ override: state.shell }), providerEnvNames: allProviderEnvNames(gateway.runtime().catalog), secretValues: gateway.secrets() });
}
function rich(screen) {
    return "chooseFitted" in screen;
}
export class AppController {
    options;
    screen;
    gateway;
    root;
    displayRoot;
    chatOnly;
    timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    state;
    session;
    writer;
    journal;
    store;
    rawCommandOutput = "";
    changed = new Map();
    diffs = new Map();
    pendingNote;
    stopped = false;
    #active;
    #status;
    #latest;
    #notice;
    #summary;
    #requests = 0;
    #text = "";
    #holdBack = 100;
    #cards = new Map();
    #spinning = false;
    #needsKeys = false;
    #localWindowRequested = false;
    #theme;
    #markdown;
    constructor(options) {
        this.options = options;
        this.screen = options.screen;
        this.gateway = options.gateway;
        this.root = options.root;
        this.displayRoot = options.displayRoot;
        this.chatOnly = options.chatOnly;
        this.state = options.state;
        this.#theme = viewContext(this.screen).theme;
        this.#markdown = createMarkdownStream(this.#theme);
        this.store = createSessionStore({ redactor: createSecretSet({ projectRoot: this.root, globalSecrets: this.gateway.secrets() }) });
    }
    view() {
        return { theme: this.#theme, width: Math.max(1, this.screen.columns() - 1), now: Date.now(), timeZone: this.timeZone };
    }
    get instructions() {
        return this.session.instructions.included.map(({ rel, text }) => ({ name: rel, bytes: Buffer.byteLength(text) }));
    }
    commit(...lines) { this.screen.commit(lines); }
    error(error) { this.commit(safeLabel(this.session?.redactor.redact(error instanceof Error ? error.message : String(error)) ?? "Unable to start the session.")); }
    async open(history = [], writer, preserveGrants = false) {
        const previous = this.session;
        const priorWriter = this.writer;
        const executor = await hostExecutorFor(this);
        const mode = previous?.mode() ?? this.options.mode ?? this.state.mode;
        const model = previous?.model() ?? this.options.model ?? this.state.projectModels[this.root] ?? DEFAULT_MODEL;
        const deny = this.chatOnly ? undefined : await createDenyContext(this.root);
        const journal = deny ? createUndoJournal({ root: this.root, deny }) : undefined;
        const currentWriter = this.chatOnly ? undefined : writer ?? this.store.start(this.root);
        const host = { emit: (event) => this.emit(event), askPermission: (request) => this.permission(request), ask: (question) => this.question(question) };
        const next = await createAgentSession({
            executor, host, transport: this.gateway.transport, upstream: this.gateway.upstream,
            globalSecrets: this.gateway.secrets(), lang: getLang(), mode, model, history, writer: currentWriter,
            stepCap: this.state.stepCap, shell: resolveShell({ override: this.state.shell }),
            grants: preserveGrants ? previous?.grants : undefined, undo: journal,
            bench: this.gateway.bench, chatOnly: this.chatOnly, window: this.gateway.localWindow,
            localAvailable: () => !this.chatOnly && this.gateway.localInfo()?.capabilities.includes("tools") === true,
            privacyOf: (id) => {
                const runtime = this.gateway.runtime();
                const provider = runtime.catalog.providers.find((item) => item.id === id);
                return provider ? privacyOf(provider, runtime.config.localModel) : "unknown";
            },
        });
        previous?.close();
        this.session = next;
        this.writer = currentWriter;
        this.journal = journal;
        if (priorWriter !== currentWriter)
            await priorWriter?.flush();
    }
    async resume(id) {
        if (this.chatOnly)
            return false;
        const resumed = await this.store.resume(id, { projectRoot: this.root, markLedgerStale: () => { } });
        if (!resumed.ok)
            return false;
        this.changed.clear();
        this.diffs.clear();
        this.pendingNote = undefined;
        await this.open(resumed.session.entries, resumed.writer);
        for (const entry of resumed.session.entries) {
            if (entry.role === "user")
                this.commit(...userLines(this.session.redactor.redact(entry.text), this.view()));
            if (entry.role === "assistant" && entry.text)
                this.commit(...renderMarkdown(stripTerminal(this.session.redactor.redact(entry.text)), this.#theme));
        }
        return true;
    }
    async restartGateway() {
        await this.gateway.restart({ numCtx: this.state.localNumCtx, thinking: this.state.thinking });
        this.store = createSessionStore({ redactor: createSecretSet({ projectRoot: this.root, globalSecrets: this.gateway.secrets() }) });
        await this.open(this.session.history(), this.writer, true);
        this.#localWindowRequested = false;
    }
    async classic(command, args = [], restart = false) {
        const code = await suspendCommand(this.screen, command, args);
        if (restart)
            await this.restartGateway();
        return code;
    }
    async chooseModel(model) {
        this.session.setModel(model);
        if (!this.chatOnly)
            this.state = await updateAppState((state) => ({ ...state, projectModels: { ...state.projectModels, [this.root]: model } }));
        this.render();
    }
    #flush() {
        const rows = this.#text ? this.#markdown.push(stripTerminal(this.session.redactor.redact(stripTerminal(this.#text)))) : [];
        this.#text = "";
        this.commit(...rows, ...this.#markdown.end());
    }
    emit(event) {
        const ctx = this.view();
        if (event.type === "text") {
            this.#text += event.text;
            const lines = this.#text.split("\n");
            this.#text = lines.pop() ?? "";
            this.commit(...lines.flatMap((line) => this.#markdown.push(stripTerminal(this.session.redactor.redact(stripTerminal(line))))));
        }
        else if (event.type === "attempt") {
            this.#requests += 1;
            this.#status = waitingStatus(event, 0);
            this.#spinning = true;
        }
        else if (event.type === "countdown") {
            this.#status = countdownStatus(event.secondsLeft);
        }
        else if (event.type === "answer") {
            this.commit(...eventLines(event, ctx, this.#latest?.origin));
            this.#latest = { origin: event.origin, privacy: event.privacy };
            this.#status = undefined;
            this.#spinning = false;
            if (event.privacy === "local" && !this.#localWindowRequested) {
                this.#localWindowRequested = true;
                void this.gateway.refreshLocalWindow();
            }
        }
        else if (event.type === "tool-start") {
            this.#flush();
            this.#cards.set(event.call.id, { call: event.call, state: { kind: "running" } });
        }
        else if (event.type === "tool-output") {
            const card = this.#cards.get(event.callId);
            if (card)
                this.#cards.set(event.callId, { ...card, output: [...(card.output ?? []), event.line].slice(-8) });
        }
        else if (event.type === "tool-end") {
            const card = this.#cards.get(event.callId);
            this.#cards.delete(event.callId);
            if (card) {
                this.commit(...toolCardLines({ ...card, state: { kind: "finished", result: event.result, declined: event.declined } }, ctx));
                if (event.result.diff)
                    this.diffs.set(event.result.diff.path, event.result.diff);
                if (card.call.name === "run_command" && !event.declined)
                    this.rawCommandOutput = event.result.fullOutput ?? event.result.content;
            }
        }
        else {
            if (event.type === "turn-end" || event.type === "error") {
                this.#flush();
                this.#status = undefined;
                this.#spinning = false;
            }
            if (event.type === "notice")
                this.#notice = event.notice;
            if (event.type === "turn-end") {
                this.#summary = event.summary;
                for (const file of event.summary.filesChanged)
                    this.changed.set(file.path, file);
            }
            this.commit(...eventLines(event, ctx));
        }
        this.render();
    }
    render() {
        if (!this.session)
            return;
        const ctx = this.view();
        const localWindow = this.gateway.localWindow();
        const meters = appUsageRows(this.gateway, ctx.now, ctx.timeZone).filter((row) => row.usage.state.kind === "ready").flatMap(({ provider, usage }) => usage.meters.slice(0, 1).map((meter) => ({ provider: usage.provider, meter, quota: quotaOf(provider, meter) })));
        const pending = this.session.redactor.redact(stripTerminal(this.#text));
        const visible = pending.length > this.#holdBack ? stripTerminal(pending.slice(0, -this.#holdBack)) : undefined;
        this.screen.setLive({
            stream: [...this.#markdown.pending(), ...(visible ? [visible] : [])], status: this.#status, spinning: this.#spinning,
            popup: [...this.#cards.values()].flatMap((card) => toolCardLines(card, ctx)).slice(-8),
            footer: footerLines({ last: this.#latest, model: this.session.model(),
                context: { estimate: estimateTokens(this.session.history().reduce((sum, item) => sum + entryChars(item), 0)), limit: localWindow },
                turnRequests: this.#requests, meters, mode: this.session.mode(), chatOnly: this.chatOnly,
                running: this.#active !== undefined, notice: this.#notice, stoppedBy: this.#summary?.stoppedBy,
            }, ctx),
        });
    }
    async permission(request) {
        this.#flush();
        if (this.stopped || this.#active?.signal.aborted)
            return { kind: "deny" };
        for (;;) {
            const screen = this.screen;
            const options = {};
            const choose = rich(screen)
                ? screen.chooseFitted((fits) => placePermissionPrompt(request, this.view(), fits, options))
                : (this.commit(...permissionScrollback(request, this.view())), screen.choose(permissionPrompt(request, this.view(), { ...options, layout: "compact" })));
            const answer = await choose;
            switch (answer) {
                case "allow":
                case "allow-session": return { kind: answer };
                case "deny": return { kind: "deny" };
                case "deny-tell": return { kind: "deny", note: await this.screen.readLine(ui({ en: "What should the AI do instead?", es: "¿Qué debería hacer la IA en su lugar?" })) };
                case "show-diff":
                    if (request.kind === "file")
                        this.commit(...fullDiffLines(request.diff, this.view()));
                    break;
            }
        }
    }
    async question(question) {
        if (this.stopped || this.#active?.signal.aborted)
            return { kind: "stop" };
        if (question.kind === "quota") {
            const ctx = this.view();
            const rows = appUsageRows(this.gateway, ctx.now, ctx.timeZone);
            const answer = await this.screen.choose(quotaCardPrompt({
                model: this.session.model(), rows,
                waitUntil: { at: question.resetsAt ?? Date.now() + 60_000, basis: question.resetsAt === undefined ? "freevibe" : "provider" },
                localModel: question.localAvailable ? this.gateway.runtime().config.localModel : undefined,
                addKeySuggestions: rows.filter(({ usage }) => usage.state.kind === "no-key").map(({ usage }) => usage.name),
            }, ctx));
            if (answer.kind === "add-key") {
                this.#needsKeys = true;
                return { kind: "stop" };
            }
            return answer;
        }
        const answer = await this.screen.choose(questionPrompt(question, this.view()));
        if (answer !== "tell")
            return { kind: answer };
        const note = await this.screen.readLine(ui({ en: "What should the AI do instead?", es: "¿Qué debería hacer la IA en su lugar?" }));
        return note ? { kind: "tell", note } : { kind: "stop" };
    }
    async activity(run) {
        const abort = new AbortController();
        this.#active = abort;
        const cancel = this.screen.onInterrupt(() => abort.abort());
        this.render();
        try {
            return await run(abort.signal);
        }
        finally {
            cancel();
            this.#active = undefined;
            this.#spinning = false;
            this.#status = undefined;
            this.render();
        }
    }
    async turn(text) {
        if (!text)
            return;
        const attachments = this.chatOnly ? [] : await this.attachments(text);
        const prompt = [text, ...attachments, ...(this.pendingNote ? [this.pendingNote] : [])].join("\n\n");
        this.pendingNote = undefined;
        this.#requests = 0;
        this.#holdBack = Math.max(100, this.session.redactor.longestSecret);
        this.#summary = undefined;
        this.#notice = undefined;
        this.#status = thinkingStatus();
        this.#spinning = true;
        this.commit(...userLines(this.session.redactor.redact(text), this.view()));
        await this.activity((signal) => this.session.runTurn(prompt, signal));
        if (this.#needsKeys) {
            this.#needsKeys = false;
            await runSlash(this, "/claves", "");
        }
    }
    async attachments(text) {
        const blocks = [];
        let remaining = 50_000;
        const deny = await createDenyContext(this.root);
        for (const match of text.matchAll(/(?:^|\s)@(?:"([^"\n]+)"|([^\s]+))/g)) {
            const file = match[1] ?? match[2];
            if (!file || remaining === 0)
                continue;
            const target = await confinePath(this.root, file);
            if (!target.ok || await checkDenied(deny, target)) {
                this.commit(uiFormat({ en: "Could not attach {path}.", es: "No se pudo adjuntar {path}." }, { path: safeLabel(file) }));
                continue;
            }
            const read = await readHardened(target.real, remaining);
            if (!read.ok || looksBinary(read.file.bytes)) {
                this.commit(uiFormat({ en: "Could not attach {path}.", es: "No se pudo adjuntar {path}." }, { path: safeLabel(file) }));
                continue;
            }
            remaining -= read.file.bytes.length;
            blocks.push(`User-attached file ${safeLabel(target.rel)}:\n${this.session.redactor.redact(stripTerminal(read.file.bytes.toString("utf8")))}`);
        }
        return blocks;
    }
    async shell(command) {
        if (!command)
            return;
        if (this.chatOnly) {
            this.commit(ui({ en: "Chat only in this folder.", es: "Solo chat en esta carpeta." }));
            return;
        }
        const executor = this.session.executor;
        const result = await this.activity((signal) => executor.run({ command, cwd: executor.root, signal, timeoutMs: 120_000 }));
        if (result.kind !== "ran") {
            this.commit(ui({ en: "The command did not run.", es: "El comando no se ejecutó." }));
            return;
        }
        this.session.redactor.refresh();
        this.rawCommandOutput = this.session.redactor.redactCommandOutput(stripTerminal(result.result.output));
        this.commit(stripTerminal(this.rawCommandOutput));
        const classification = classifyCommand(command, { root: executor.root, shell: classifierShellFor(resolveShell({ override: this.state.shell }).kind) });
        const safe = classification.level === "auto" && !classification.compound && !classification.invisible && !deniedByName(command) && !/[~$*?[\]{}]/u.test(command);
        if (safe)
            this.pendingNote = `User ran this command: ${this.session.redactor.redact(command)}\nRedacted output:\n${this.rawCommandOutput.slice(0, 8_000)}`;
        else
            this.commit(ui({ en: "Output stays out of the model context because it may contain secrets.", es: "No se envía al modelo porque puede contener secretos." }));
    }
    async run() {
        await this.open();
        if (this.options.continueLast && !this.chatOnly) {
            const previous = await this.store.latest(this.root);
            if (previous)
                await this.resume(previous.id);
        }
        const context = this.view();
        const runtime = this.gateway.runtime();
        const localModel = runtime.config.localModel;
        this.commit(...welcomeLines({ version: VERSION, folder: this.displayRoot, git: Boolean(this.session.instructions.gitRoot),
            mode: this.session.mode(), model: this.session.model(), ready: readyProviders(runtime).filter((provider) => provider.kind === "cloud").map((provider) => ({ name: provider.name, keyless: provider.keyOptional && !hasKey(provider, runtime) })),
            local: localModel ? { model: localModel, contextTokens: this.gateway.localWindow() } : undefined,
            instructions: this.instructions, subfolder: this.options.subfolder,
        }, context));
        const history = this.chatOnly ? undefined : await openInputHistory(this.root);
        const clearResize = this.screen.onResize(() => this.render());
        try {
            while (!this.stopped) {
                this.render();
                const input = await this.screen.readInput({ placeholder: ui({ en: "Ask for a change or type /help ", es: "Pide un cambio o escribe /ayuda " }), history: history?.entries() ?? [], complete: (text, cursor) => completeSlash(text, cursor) ?? (!this.chatOnly ? completeFile(this.root, text, cursor) : undefined),
                    onShiftTab: () => {
                        this.session.setMode(PERMISSION_MODES[(PERMISSION_MODES.indexOf(this.session.mode()) + 1) % PERMISSION_MODES.length] ?? "ask");
                        this.render();
                    },
                });
                if (input.kind === "exit" || this.stopped)
                    break;
                const parsed = classifyInput(input.text);
                try {
                    await history?.record(this.session.redactor.redact(input.text));
                    if (parsed.kind === "slash") {
                        if (parsed.known)
                            await runSlash(this, parsed.name, parsed.arg);
                        else
                            this.commit(uiFormat({ en: "Unknown command {cmd}. Try /help.", es: "Comando desconocido {cmd}. Prueba /ayuda." }, { cmd: safeLabel(parsed.name) }));
                    }
                    else if (parsed.kind === "shell")
                        await this.shell(parsed.command);
                    else
                        await this.turn(parsed.text);
                }
                catch (error) {
                    this.error(error);
                }
            }
        }
        finally {
            clearResize();
        }
    }
    stop() { this.stopped = true; this.#active?.abort(); }
    async close() {
        this.stop();
        this.session?.close();
        this.screen.setLive(EMPTY_LIVE);
        await this.writer?.flush();
    }
}
