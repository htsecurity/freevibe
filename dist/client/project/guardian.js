import { selectAccount } from "../direct/page.js";
import { cardTools, totals } from "../guardian/card.js";
import { guardOf, previewOf, reviewersOf } from "./guard-wire.js";
import { onSessionLost, planePost } from "../api.js";
import { byId, el } from "../dom.js";
import { lang, localized, onLangChange, renderDocTitle, t } from "../i18n.js";
import { copyText } from "../views/clipboard.js";
import { advice, boundaryNote, partner, validScope } from "../guardian/protocol.js";
import { linkedTest, probes } from "./guard-lab.js";
import { checkpoint } from "./checkpoints.js";
import { activity, presentDiff, readDiff, reviewNotes } from "./guard-diff.js";
import { isRecord } from "./wire-check.js";
import { dismissPane, initReviewPane, pinned, showing } from "./review-pane.js";
import { initTeam, updateTeam } from "./team.js";
import { agentName } from "./pair-demo.js";
import { action, oneOffPlan, pairOptions, phaseLabel, reviewPanel, tr } from "./pair-ui.js";
import { revealText } from "./reveal.js";
const toolName = (who) => who === "claude" ? "Claude Code" : "Codex";
function button(text, click, primary = false) {
    const b = el("button", { type: "button", className: primary ? "btn btn-primary" : "btn", text });
    b.addEventListener("click", click);
    return b;
}
function facts(state) {
    const list = el("div", { className: "guard-findings" });
    for (const severity of ["error", "warning"]) {
        const issues = state.findings.filter((f) => f.severity === severity);
        if (!issues.length)
            continue;
        list.append(el("h3", { text: t(severity === "error" ? "guardEvidence" : "guardRisk") }));
        for (const issue of issues) {
            list.append(el("div", { className: "guard-issue", dataset: { severity } }, [
                el("code", { text: revealText(issue.path) + (issue.line ? ":" + issue.line : "") }),
                issue.proof && el("strong", { className: "guard-proof", text: boundaryNote(issue.proof, lang()) }),
                el("p", { text: advice[issue.rule][lang()] }),
                linkedTest(issue, lang()),
                issue.proof && probes(issue.proof, lang()),
            ]));
        }
    }
    return list;
}
/** Only deliberate starts are retained across routes. Unopened projects do no work. */
const watching = new Map();
const tracked = (watch) => current === watch || watching.get(watch.pid) === watch;
let jump;
let returning;
let current;
const dialog = () => byId("guard-dialog", HTMLDialogElement);
const trigger = () => byId("guard-open", HTMLButtonElement);
const body = () => byId("guard-body", HTMLElement);
const url = (watch) => "/app/api/projects/" + watch.pid + "/guardian";
const note = (text) => el("p", { className: "guard-note", text });
const actions = (...buttons) => el("div", { className: "guard-actions" }, buttons);
const intro = () => el("details", { className: "guard-help" }, [el("summary", { text: t("guardLimit") }), note(t("guardExplain"))]);
let addDraft;
// The editor may cover this window while the tab remains visible to the browser.
const away = () => document.hidden || !document.hasFocus();
function acknowledge(watch) {
    const number = watch.state?.parallel?.result?.number;
    if (!number || (watch.seen ?? 0) >= number || current !== watch || !showing() || watch.preview || away())
        return false;
    watch.seen = number;
    return true;
}
function notifyDesktop(watch, text) {
    if (!watch.alerts || !away() || !("Notification" in window) || Notification.permission !== "granted")
        return;
    try {
        watch.notice?.close();
        // Never put file names, project titles, snippets or paths on a lock screen.
        const toast = new Notification("freevibe", { body: text, tag: "freevibe-guardian-" + watch.pid });
        watch.notice = toast;
        toast.onclick = () => {
            if (!tracked(watch) || !watch.alerts || toast !== watch.notice)
                return;
            window.focus();
            openWatch(watch.pid);
            toast.close();
        };
    }
    catch {
        watch.denied = true;
        watch.alerts = false;
    }
}
function alertChoice(watch) {
    const box = el("input", { id: "guard-notify", type: "checkbox", checked: watch.alerts });
    box.addEventListener("change", () => {
        if (!box.checked) {
            watch.alerts = false;
            watch.notice?.close();
            return;
        }
        const finish = (result) => {
            if (!tracked(watch))
                return;
            watch.alerts = result === "granted";
            watch.denied = !watch.alerts;
            render(watch);
        };
        box.disabled = true;
        try {
            void Notification.requestPermission().then(finish, () => finish("denied"));
        }
        catch {
            finish("denied");
        }
    });
    return el("div", { className: "guard-notify" }, [
        el("label", { className: "guard-freeze" }, [box, t("guardNotify")]),
        watch.denied && note(t("guardDenied")),
    ]);
}
function openWatch(pid) {
    if (current?.pid !== pid) {
        jump = pid;
        window.location.hash = "#/p/" + pid;
        return;
    }
    if (!showing())
        trigger().click();
}
function publish() {
    const count = Array.from(watching.values()).reduce((sum, w) => sum + (w.state?.findings.length ?? 0), 0);
    const badge = document.documentElement.dataset.guardAlerts;
    if (badge !== (count ? String(count) : undefined)) {
        if (count)
            document.documentElement.dataset.guardAlerts = String(count);
        else
            delete document.documentElement.dataset.guardAlerts;
        renderDocTitle();
    }
    updateTeam(Array.from(watching.values(), w => ({
        pid: w.pid, name: w.name, goal: w.goal, writer: w.writer, errors: w.state?.findings.length ?? 0, error: w.error,
        changed: w.state?.total ?? 0, revision: w.state?.revision ?? 0, parallel: w.state?.parallel, busy: w.busy,
        fresh: !!w.state?.parallel?.result && (w.seen ?? 0) < w.state.parallel.result.number,
    })));
}
function label(watch) {
    const state = watch.state;
    const n = state?.findings.length ?? 0;
    const p = state?.parallel;
    const text = watch.error && state ? t("guardProblem") : n === 1 ? t("guardSingle") : n > 1 ? t("guardAlert", { n }) : t(state ? "guardActive" : "guardName");
    const latest = watch.history?.[0];
    const messages = [];
    if (latest && latest.revision !== watch.notified) {
        if (latest.returned.length)
            messages.push(tr("Ha vuelto un aviso anterior.", "An earlier alert has returned."));
        else if (latest.firstSeen.length)
            messages.push(text);
        if (!n && watch.notified)
            watch.notice?.close();
        watch.notified = latest.revision;
    }
    if (p?.result && p.result.number > (watch.notifiedReply ?? 0)) {
        messages.push(tr("Tienes una revisión nueva.", "You have a new review."));
        watch.notifiedReply = p.result.number;
    }
    const interrupted = p && (["blocked", "failed", "expired", "exhausted"].includes(p.phase) || p.blocked === "disconnected");
    const interruption = watch.error && state ? "connection" : interrupted ? p.phase : undefined;
    if (interruption && interruption !== watch.interruption) {
        messages.push(watch.error || !p ? t("guardProblem") : t("guardName") + " · " + phaseLabel(p));
    }
    watch.interruption = interruption;
    if (messages.length)
        notifyDesktop(watch, messages.join(" · "));
    if (current !== watch)
        return;
    const caption = byId("guard-label", HTMLElement);
    if (caption.textContent !== text)
        caption.textContent = text;
    trigger().dataset.tone = watch.error || n ? "warn" : state ? "active" : "idle";
    if (watch.last)
        byId("guard-time", HTMLElement).textContent = t("guardNow", { t: new Date(watch.last).toLocaleTimeString(lang()) });
    const live = byId("guard-live", HTMLButtonElement);
    live.hidden = !p;
    if (p && state) {
        const title = agentName(partner(p.reviewer)) + " · v" + state.revision + " → " + agentName(p.reviewer);
        const status = watch.error ? t("guardProblem") : phaseLabel(p);
        if (live.dataset.value !== title + status + p.used) {
            live.dataset.value = title + status + p.used;
            live.dataset.phase = p.phase;
            live.replaceChildren(el("span", { text: title }), el("strong", { text: status }), el("span", { text: p.used + "/" + p.limit }));
        }
    }
}
async function setup(watch) {
    if (watch.busy || watch.state || current !== watch)
        return;
    busy(watch, t("guardBusy"));
    const result = await planePost(url(watch), { action: "options" }, reviewersOf);
    if (current !== watch)
        return;
    busy(watch, "");
    watch.error = result.ok ? undefined : result.message ? localized(result.message) : t("guardError");
    if (result.ok) {
        watch.options = result.data;
        watch.writer ??= result.data.includes("claude") || !result.data.includes("codex") ? "codex" : "claude";
    }
    render(watch);
    byId("guard-title", HTMLElement).focus();
}
function chooseMode(watch) {
    if (watch.options)
        return pairOptions(watch, () => {
            watch.writer = partner(watch.writer ?? "codex");
            watch.planOnly = true;
            watch.error = undefined;
            render(watch);
            body().querySelector("#guard-swap")?.focus();
        }, () => void scan(watch, true), () => {
            watch.options = undefined;
            watch.planOnly = true;
            watch.error = undefined;
            render(watch);
            body().querySelector("#guard-connect")?.focus();
        }, boundaries(watch), () => {
            if (!watch.writer || watch.busy)
                return;
            const { pid, name, writer, scope, goal, freezeTests, limit, options, planOnly } = watch;
            selectAccount(partner(watch.writer), { pid, open: () => {
                    returning = { pid, name, writer, scope, goal, freezeTests, limit, options, planOnly };
                    openWatch(pid);
                } });
            window.location.hash = "#/cuentas/" + pid;
        });
    const connect = action(tr("Conectar dos agentes", "Connect two agents"), () => void setup(watch), true);
    connect.id = "guard-connect";
    const pairDescription = note("");
    const choice = writerChoice(watch);
    const describe = () => {
        const author = watch.writer;
        pairDescription.textContent = author ?
            agentName(author) + tr(" escribe y ", " writes and ") + agentName(partner(author)) +
                tr(" revisa. Tú pones el límite.", " reviews. You set the limit.") :
            tr("Codex y Claude Code trabajan a la vez. Tú eliges quién revisa y pones el límite.", "Codex and Claude Code work together. Choose a reviewer and set a limit.");
    };
    choice.addEventListener("change", describe);
    describe();
    return [
        el("h3", { className: "duo-intro", text: t("guardHeading") }), el("p", { text: t("guardIntro") }), choice,
        el("div", { className: "duo-modes" }, [
            el("section", { className: "duo-invite" }, [
                el("strong", { text: tr("En paralelo", "In parallel") }),
                pairDescription,
                connect,
            ]),
            el("section", { className: "duo-local" }, [
                el("strong", { text: tr("Solo local · sin créditos", "Local only · no credits") }),
                note(t("guardStartNote")), button(t("guardStart"), () => void scan(watch, true)),
            ]),
        ]), boundaries(watch), intro(),
    ];
}
async function controlPair(watch, op) {
    if (watch.polling)
        await watch.polling;
    if (!tracked(watch) || watch.busy || !watch.state?.parallel)
        return;
    window.clearTimeout(watch.timer);
    busy(watch, t("guardBusy"));
    const result = await planePost(url(watch), { action: op, id: watch.state.id, confirm: op === "resume" ? true : undefined }, guardOf);
    if (!tracked(watch))
        return;
    busy(watch, "");
    watch.error = result.ok ? undefined : result.message ? localized(result.message) : t("guardError");
    if (result.ok)
        watch.state = result.data;
    render(watch);
    schedule(watch);
}
function alternate(watch) {
    return watch.writer === "codex" ? "claude" : watch.writer === "claude" ? "codex" : undefined;
}
/** The writer is a local preference, never authentication or a claim about authorship. */
function writerChoice(watch) {
    const hint = note("");
    hint.id = "guard-writer-hint";
    hint.setAttribute("role", "status");
    const select = el("select", { id: "guard-writer", className: "text-input", "aria-describedby": hint.id }, [
        el("option", { value: "", text: t("guardAny") }),
        el("option", { value: "codex", text: "Codex" }),
        el("option", { value: "claude", text: "Claude Code" }),
    ]);
    select.value = watch.writer ?? "";
    const sync = () => {
        watch.writer = select.value === "codex" || select.value === "claude" ? select.value : undefined;
        const other = alternate(watch);
        hint.textContent = other ? t("guardPlan", { who: toolName(other) }) : t("guardLocalOnly");
    };
    sync();
    select.addEventListener("change", sync);
    return el("div", { className: "guard-writer" }, [
        el("label", { for: select.id, text: t("guardWriter") }), select, hint,
    ]);
}
function secondOpinion(watch, state) {
    const other = alternate(watch);
    const title = el("h3", { text: t("guardOpinion") });
    const hand = button(t("guardHand"), () => void prepare(watch, "copy"));
    if (!other || !watch.writer) {
        return [title, note(t(state.reviewers.length ? "guardChoose" : "guardManual")),
            actions(...state.reviewers.map((who) => button(toolName(who), () => void prepare(watch, who))), hand)];
    }
    const enabled = state.reviewers.includes(other);
    const pair = { writer: toolName(watch.writer), who: toolName(other) };
    const controls = enabled ? actions(button(t("guardAskOther", pair), () => void prepare(watch, other), true), hand) : actions(hand);
    controls.id = "guard-pair";
    return [title, note(t(enabled ? "guardPair" : "guardCopyOther", pair)), controls];
}
function boundaries(watch) {
    const scope = el("input", { id: "guard-scope", type: "text", className: "text-input", value: watch.scope ?? "", placeholder: "src/", maxlength: 240, autocomplete: "off", spellcheck: "false", "aria-describedby": "guard-scope-hint" });
    const goal = el("textarea", { id: "guard-goal", className: "text-input", rows: 2, placeholder: t("guardGoalExample"), maxlength: 360, autocomplete: "off", spellcheck: "false", "aria-describedby": "guard-goal-hint" });
    goal.value = watch.goal ?? "";
    goal.addEventListener("input", () => { watch.goal = goal.value; });
    const freeze = el("input", { id: "guard-freeze", type: "checkbox", checked: watch.freezeTests });
    scope.addEventListener("input", () => { watch.scope = scope.value; });
    freeze.addEventListener("change", () => { watch.freezeTests = freeze.checked; });
    return el("details", { className: "guard-help guard-limits" }, [
        el("summary", { text: t("guardLimits") }),
        el("label", { for: scope.id, text: t("guardScope") }), scope,
        el("p", { id: "guard-scope-hint", className: "guard-note", text: t("guardScopeHint") }),
        el("label", { className: "guard-freeze" }, [freeze, t("guardFreeze")]),
        el("label", { for: goal.id, text: t("guardGoal") }), goal,
        el("p", { id: "guard-goal-hint", className: "guard-note", text: t("guardGoalHint") }),
    ]);
}
function render(watch) {
    label(watch);
    acknowledge(watch);
    publish();
    if (current !== watch || !showing())
        return;
    const state = watch.state;
    dialog().classList.toggle("guard-preview", !!watch.preview);
    const elements = [];
    if (watch.error)
        elements.push(el("p", { className: "banner", role: "alert", dataset: { tone: "error" }, text: watch.error }));
    if (watch.preview) {
        const { who, text } = watch.preview;
        const back = button(t("guardCancel"), () => { watch.preview = undefined; watch.error = undefined; render(watch); schedule(watch); });
        const copy = button(t("guardCopy"), () => void copyText(text).then((ok) => { copy.textContent = t(ok ? "copied" : "copyFailed"); }));
        const preview = el("pre", { className: "guard-patch", tabindex: "0", text });
        elements.push(el("h3", { text: t("guardPreview") }), preview);
        if (who === "copy")
            elements.push(actions(back, copy));
        else {
            const plan = oneOffPlan("guard-send-plan", who);
            elements.push(note(t("guardPrivacy", { who: toolName(who) })), plan.view, actions(back, button(t("guardSend", { who: toolName(who) }), () => void send(watch, plan.box.checked), true)));
        }
    }
    else if (!state) {
        elements.push(...chooseMode(watch));
    }
    else {
        const p = state.parallel;
        const tools = { book: watch.book ??= { comments: [] }, redraw: () => render(watch), draft: (text) => {
                if (!pinned())
                    dialog().close();
                addDraft(text);
            } };
        if (p)
            elements.push(reviewPanel(state, p, op => void controlPair(watch, op), () => stop(watch), tools.book, tools.draft, () => {
                const pid = watch.pid;
                selectAccount(p.reviewer, { pid, open: () => openWatch(pid) });
                window.location.hash = "#/cuentas/" + pid;
            }));
        const n = state.findings.length;
        const changed = state.total > 0;
        const available = state.changes.some((change) => change.kind !== "unavailable");
        const inspect = button(t(watch.diff ? "guardHide" : "guardSee"), () => {
            if (watch.diff) {
                watch.diff = undefined;
                render(watch);
                body().querySelector("#guard-inspect")?.focus();
            }
            else
                void inspectChanges(watch);
        });
        inspect.id = "guard-inspect";
        inspect.setAttribute("aria-expanded", String(watch.diff !== undefined));
        elements.push(el("div", { className: "guard-overview" }, [
            el("h3", { text: t(!changed ? "guardNoChanges" : n ? "guardIssues" : "guardClear") }),
            note(t(state.watched === 1 ? "guardSolo" : "guardSummary", { n: state.watched, c: state.total })),
        ]));
        if (watch.scope)
            elements.push(note(t("guardScoped", { path: revealText(watch.scope) })));
        if (watch.freezeTests)
            elements.push(note(t("guardFrozen")));
        if (state.partial)
            elements.push(note(t("guardPartial")));
        if (n) {
            if (watch.history?.[0]?.returned.length)
                elements.push(el("p", { className: "guard-stale", role: "status", text: tr("Ha vuelto un aviso anterior. Consulta la actividad reciente para ver en qué versión dejó de aparecer.", "An earlier alert has returned. See recent activity for the version where it disappeared.") }));
            elements.push(facts(state));
            const draft = button(t("guardFix"), () => {
                const issues = state.findings.slice(0, 10).map((f) => JSON.stringify(revealText(f.path)) + (f.line ? ":" + f.line : "") + " — " + advice[f.rule][lang()]
                    + (f.proof ? " " + boundaryNote(f.proof, lang()) : "")
                    + (f.relatedTest ? " · " + JSON.stringify(revealText(f.relatedTest.path)) + ":" + f.relatedTest.line : ""));
                if (!pinned())
                    dialog().close();
                addDraft(t("guardFixDraft") + "\n" + issues.join("\n"));
            }, true);
            elements.push(available ? actions(draft, inspect) : actions(draft));
        }
        else {
            elements.push(note(t(watch.fixed ? "guardFixed" : changed ? "guardCleanNote" : "guardRunning")));
            if (!p && !changed && state.reviewers.length) {
                elements.push(el("div", { className: "guard-tools" }, [
                    el("strong", { text: t("guardConnected", { tools: state.reviewers.map(toolName).join(" · ") }) }),
                    note(t("guardWatching")),
                ]));
            }
        }
        if (changed) {
            if (available && !n)
                elements.push(actions(inspect));
            if (watch.diff)
                elements.push(presentDiff(watch.diff, state.revision !== watch.diff.revision, button(t("guardRefresh"), () => void inspectChanges(watch)), tools));
            elements.push(...reviewNotes(tools, state, watch.goal));
            elements.push(el("details", { className: "guard-help guard-files" }, [
                el("summary", { text: t("guardFiles", { n: state.changes.length }) }),
                ...state.changes.map((c) => el("div", { className: "guard-file" }, [el("code", { text: revealText(c.path) }), el("span", { text: c.kind === "unavailable" ? t("guardNoAccess") : "+" + c.added + " −" + c.removed })])),
            ]));
            if (watch.opinion) {
                elements.push(el("h3", { text: t("guardSent", { who: toolName(watch.opinion.who) }) }));
                if (watch.opinion.revision !== state.revision)
                    elements.push(el("p", { className: "guard-stale", text: t("guardStale") }));
                elements.push(el("pre", { className: "guard-patch", tabindex: "0", text: watch.opinion.text }));
            }
            if (available && !p)
                elements.push(...secondOpinion(watch, state));
            if (available && p)
                elements.push(actions(button(t("guardHand"), () => void prepare(watch, "copy"))));
        }
        if (!changed)
            elements.push(...reviewNotes(tools, state, watch.goal));
        if (n)
            elements.push(cardTools(lang(), totals(state.total, state.findings, state.partial)));
        if (watch.history?.length)
            elements.push(activity(watch.history));
        if ("Notification" in window && window.isSecureContext && typeof Notification.requestPermission === "function")
            elements.push(alertChoice(watch));
        const refresh = button(t("guardScan"), () => void scan(watch, true));
        elements.push(p ? actions(refresh) : actions(refresh, button(t("guardStop"), () => stop(watch))), intro());
    }
    const old = document.activeElement;
    const focused = old instanceof HTMLElement && body().contains(old) ? old : undefined;
    const keep = focused?.textContent;
    const position = focused instanceof HTMLTextAreaElement ? [focused.selectionStart, focused.selectionEnd] : undefined;
    const scroll = body().querySelector(".guard-diff")?.scrollTop;
    const previous = body().querySelector(".guard-diff")?.getAttribute("data-revision");
    const opened = new Set(Array.from(body().querySelectorAll("details[open]"), (item) => item.className));
    body().replaceChildren(...elements);
    if (watch.busy)
        lockControls(true);
    body().querySelectorAll("details").forEach((item) => { item.open = !watch.preview && opened.has(item.className); });
    const diff = body().querySelector(".guard-diff");
    if (diff && scroll && previous === diff.getAttribute("data-revision"))
        diff.scrollTop = scroll;
    const target = focused?.id ? document.getElementById(focused.id) : undefined;
    if (target) {
        target.focus({ preventScroll: true });
        if (position && target instanceof HTMLTextAreaElement)
            target.setSelectionRange(...position);
    }
    else if (keep)
        (Array.from(body().querySelectorAll("button,summary")).find((item) => item.textContent === keep) ?? byId("guard-title", HTMLElement)).focus({ preventScroll: true });
}
// Polling must not unlock an empty note, a blocked action or a limit set by the form itself.
function lockControls(lock) {
    for (const control of body().querySelectorAll("button,input,textarea,select")) {
        if (lock && !control.disabled) {
            control.dataset.guardLocked = "true";
            control.disabled = true;
        }
        else if (!lock && control.dataset.guardLocked) {
            delete control.dataset.guardLocked;
            control.disabled = false;
        }
    }
}
function busy(watch, text) {
    watch.busy = text !== "";
    if (current !== watch)
        return;
    byId("guard-progress", HTMLElement).textContent = text;
    lockControls(!!text);
}
function schedule(watch) {
    window.clearTimeout(watch.timer);
    if (tracked(watch) && watch.state && (!watch.preview || watch.state.parallel) && !watch.busy) {
        watch.timer = window.setTimeout(() => {
            watch.polling = scan(watch, false).finally(() => { watch.polling = undefined; });
        }, watch.state.parallel ? 1600 : 4000);
    }
}
async function scan(watch, manual) {
    if (manual && watch.polling)
        await watch.polling;
    if (!tracked(watch) || watch.busy || (watch.preview && (manual || !watch.state?.parallel)))
        return;
    window.clearTimeout(watch.timer);
    const previous = watch.state;
    if (!previous) {
        watch.scope = watch.scope?.trim() || undefined;
        if (watch.scope && !validScope(watch.scope)) {
            watch.error = t("guardScopeError");
            render(watch);
            const limits = body().querySelector(".guard-limits");
            if (limits)
                limits.open = true;
            body().querySelector("#guard-scope")?.focus();
            return;
        }
    }
    watch.busy = true;
    if (manual)
        busy(watch, t("guardBusy"));
    const parallel = !previous && watch.options && watch.writer ? {
        writer: watch.writer, reviewer: partner(watch.writer), limit: watch.limit ?? 3, lang: lang(), goal: watch.goal?.trim() || undefined, confirm: true,
        planOnly: watch.planOnly !== false,
    } : undefined;
    const result = await planePost(url(watch), previous ? { action: previous.parallel && !manual ? "pulse" : "scan", id: previous.id }
        : { action: "start", scope: watch.scope, freezeTests: watch.freezeTests, parallel }, guardOf);
    if (!tracked(watch)) {
        if (result.ok && !previous)
            void release(watch, result.data.id);
        return;
    }
    busy(watch, "");
    if (!result.ok) {
        if (result.status === 404 || result.status === 401 || result.code === "refused") {
            watching.delete(watch.pid);
            watch.state = undefined;
            watch.preview = undefined;
            watch.opinion = undefined;
            watch.diff = undefined;
            watch.history = undefined;
            watch.book = undefined;
            watch.last = undefined;
            if (current === watch)
                byId("guard-time", HTMLElement).textContent = "";
        }
        watch.error = result.message ? localized(result.message) : t("guardError");
        render(watch);
        if (!previous && current === watch && showing()) {
            body().querySelector('[role="alert"]')?.scrollIntoView({ block: "nearest" });
        }
    }
    else {
        const needsRender = manual || watch.error || JSON.stringify(previous) !== JSON.stringify(result.data);
        if (result.data.findings.length > 0 || !previous)
            watch.fixed = false;
        else if (previous.findings.length > 0 && !result.data.partial)
            watch.fixed = true;
        if (!result.data.total)
            watch.opinion = undefined;
        if (!result.data.changes.some((c) => c.kind !== "unavailable"))
            watch.diff = undefined;
        if (previous && result.data.revision !== previous.revision && (previous.total || result.data.total)) {
            watch.history = [checkpoint(result.data, watch.history), ...(watch.history ?? [])].slice(0, 12);
        }
        watch.state = result.data;
        watching.set(watch.pid, watch);
        watch.error = undefined;
        watch.last = Date.now();
        if (needsRender && !watch.preview)
            render(watch);
        else if (needsRender) {
            label(watch);
            publish();
        }
        else
            label(watch);
    }
    schedule(watch);
}
async function inspectChanges(watch) {
    if (watch.polling)
        await watch.polling;
    if (current !== watch || !showing() || !watch.state || watch.busy || watch.preview)
        return;
    window.clearTimeout(watch.timer);
    busy(watch, t("guardBusy"));
    const result = await planePost(url(watch), { action: "changes", id: watch.state.id }, readDiff);
    if (!tracked(watch))
        return;
    busy(watch, "");
    watch.error = result.ok ? undefined : result.message ? localized(result.message) : t("guardError");
    if (result.ok && current === watch && showing())
        watch.diff = result.data;
    if (watch.diff && watch.diff.revision !== watch.state.revision)
        await scan(watch, false);
    if (current !== watch) {
        schedule(watch);
        return;
    }
    render(watch);
    schedule(watch);
    body().querySelector(".guard-diff")?.focus();
}
async function prepare(watch, who) {
    if (watch.polling)
        await watch.polling;
    if (current !== watch || !showing() || !watch.state || watch.busy || watch.preview)
        return;
    window.clearTimeout(watch.timer);
    busy(watch, t("guardBusy"));
    const result = await planePost(url(watch), { action: "preview", id: watch.state.id, reviewer: who, lang: lang(), goal: watch.goal?.trim() || undefined }, previewOf);
    if (!tracked(watch))
        return;
    busy(watch, "");
    watch.error = result.ok ? undefined : result.message ? localized(result.message) : t("guardError");
    if (result.ok && current === watch && showing())
        watch.preview = { ...result.data, who };
    render(watch);
    schedule(watch);
    if (current === watch)
        body().querySelector(".guard-patch")?.focus();
}
async function send(watch, planOnly) {
    if (!watch.preview || !watch.state || watch.busy)
        return;
    const { who, ticket, revision } = watch.preview;
    watch.preview = undefined;
    watch.error = undefined;
    render(watch);
    busy(watch, t("guardSending", { who: toolName(who) }));
    const result = await planePost(url(watch), { action: "send", id: watch.state.id, ticket, confirm: true, planOnly }, (data) => isRecord(data) && typeof data.text === "string" ? data.text : undefined);
    if (!tracked(watch))
        return;
    busy(watch, "");
    if (result.ok)
        watch.opinion = { text: result.data, who, revision };
    else
        watch.error = result.message ? localized(result.message) : t("guardError");
    render(watch);
    schedule(watch);
    if (current === watch)
        body().querySelector(".guard-patch")?.focus();
}
const release = (watch, id) => planePost(url(watch), { action: "stop", id }, (data) => isRecord(data) ? true : undefined, true);
function stop(watch) {
    window.clearTimeout(watch.timer);
    watch.notice?.close();
    watching.delete(watch.pid);
    if (watch.state)
        void release(watch, watch.state.id);
    if (watch === current) {
        current = { pid: watch.pid, name: watch.name };
        byId("guard-time", HTMLElement).textContent = "";
        busy(current, "");
        render(current);
    }
    else
        publish();
}
function endSession(releaseServer) {
    dismissPane();
    for (const w of watching.values()) {
        window.clearTimeout(w.timer);
        w.notice?.close();
        if (releaseServer && w.state)
            void release(w, w.state.id);
    }
    watching.clear();
    returning = undefined;
    jump = undefined;
    current = releaseServer && current ? { pid: current.pid, name: current.name } : undefined;
    body().replaceChildren();
    byId("guard-live", HTMLButtonElement).hidden = true;
    if (current)
        label(current);
    publish();
}
function clearPreview(w) {
    w.diff = undefined;
    if (w.preview) {
        w.preview = undefined;
        schedule(w);
    }
}
export function guardianProject(pid) {
    if (current?.pid === pid)
        return;
    dismissPane();
    if (current)
        clearPreview(current);
    current = pid ? watching.get(pid) ?? (returning?.pid === pid ? returning : { pid, name: byId("proj-h1", HTMLElement).textContent.trim() }) : undefined;
    if (pid)
        returning = undefined;
    trigger().hidden = !current;
    byId("guard-live", HTMLButtonElement).hidden = true;
    byId("guard-time", HTMLElement).textContent = "";
    byId("guard-progress", HTMLElement).textContent = "";
    body().replaceChildren();
    if (current) {
        label(current);
        const requested = byId("pick-guard", HTMLButtonElement);
        const pick = requested.getAttribute("aria-pressed") === "true";
        const writer = requested.dataset.writer;
        if (pick) {
            requested.setAttribute("aria-pressed", "false");
            delete requested.dataset.writer;
            byId("guard-hint", HTMLElement).hidden = true;
            if (!current.state && (writer === "codex" || writer === "claude"))
                current.writer = writer;
        }
        if (pick || jump === pid)
            trigger().click();
        jump = undefined;
    }
}
export function initGuardian(draft) {
    addDraft = draft;
    initTeam({
        open: openWatch,
        pause: (pid) => { const w = watching.get(pid); if (w)
            void controlPair(w, "pause"); },
        stop: (pid) => { const w = watching.get(pid); if (w)
            stop(w); },
    });
    trigger().addEventListener("click", () => {
        if (!current)
            return;
        if (pinned()) {
            byId("guard-title", HTMLElement).focus();
            return;
        }
        if (showing())
            return;
        byId("guard-path", HTMLElement).textContent = byId("proj-path", HTMLElement).textContent;
        dialog().showModal();
        render(current);
        dialog().scrollTop = 0;
        byId("guard-title", HTMLElement).focus();
    });
    byId("guard-live", HTMLButtonElement).addEventListener("click", () => trigger().click());
    initReviewPane(() => {
        if (current)
            clearPreview(current);
        body().replaceChildren();
    });
    const returned = () => {
        if (away())
            return;
        for (const w of watching.values())
            w.notice?.close();
        if (current && acknowledge(current))
            publish();
    };
    window.addEventListener("focus", returned);
    document.addEventListener("visibilitychange", () => {
        if (document.hidden)
            return;
        returned();
        for (const w of watching.values()) {
            if (!w.busy && !w.preview && !w.polling)
                void scan(w, false);
        }
    });
    window.addEventListener("pagehide", () => endSession(true));
    onSessionLost(() => endSession(false));
    onLangChange(() => { if (current)
        render(current);
    else
        publish(); });
}
