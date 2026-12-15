import { el } from "../dom.js";
import { lang, t } from "../i18n.js";
import { partner } from "../guardian/protocol.js";
import { copyText } from "../views/clipboard.js";
import { agentName } from "./pair-demo.js";
import { revealText } from "./reveal.js";
import { handoffDraft } from "./review-book.js";
export const tr = (es, en) => lang() === "es" ? es : en;
const hint = (text) => el("p", { className: "guard-note", text });
export function action(text, fn, primary = false) {
    const b = el("button", { type: "button", text, className: primary ? "btn btn-primary" : "btn" });
    b.addEventListener("click", fn);
    return b;
}
/** A one-off approval never inherits an earlier choice to allow alternate billing. */
export function oneOffPlan(id, reviewer) {
    const box = el("input", { id, type: "checkbox", checked: true });
    const names = reviewer ? (reviewer === "codex" ? "ChatGPT" : "Claude") : tr("ChatGPT y Claude", "ChatGPT and Claude");
    const text = reviewer ? tr("Solo con mi plan de ", "Only with my ") + names + tr("", " plan") :
        tr("Solo con mis planes de ", "Only with my ") + names + tr("", " plans");
    const status = hint("");
    status.id = id + "-detail";
    box.setAttribute("aria-describedby", status.id);
    const explain = () => {
        status.textContent = box.checked ? tr(reviewer ? "Comprobamos la sesión antes de enviar. Se aplican los límites y extras del plan." : "Si falla una cuenta, ninguna recibe el archivo. Se aplican los límites y extras de los planes.", reviewer ? "We check your sign-in first. Plan limits and extras apply." : "If either account fails, neither receives the file. Plan limits and extras apply.") : tr("Permites la facturación de cada herramienta para este envío. Puede incluir cargos por API.", "You allow each tool’s billing for this request. API charges may apply.");
        status.classList.toggle("duo-warning", !box.checked);
    };
    box.addEventListener("change", explain);
    explain();
    return { box, view: el("div", { className: "duo-plan" }, [
            el("div", {}, [el("label", { for: id }, [box, text])]), status,
        ]) };
}
export function pairedRoles(writer, swap) {
    const person = (who, label) => el("div", { className: "duo-member", dataset: { agent: who } }, [
        el("span", { text: label }), el("strong", { text: agentName(who) }),
    ]);
    const link = swap ? action("⇄", swap) : el("span", { text: "→", "aria-hidden": "true" });
    if (swap) {
        link.id = "guard-swap";
        link.setAttribute("aria-label", tr("Intercambiar agentes", "Swap agents"));
    }
    return el("div", { className: "duo-roster" }, [
        person(writer, tr("Programa en tu editor", "Writes in your editor")), link,
        person(partner(writer), tr("Revisa en Freevibe", "Reviews in Freevibe")),
    ]);
}
export function pairOptions(settings, swap, authorize, back, limits, account) {
    const writer = settings.writer ?? "codex";
    const other = partner(writer);
    const who = agentName(other);
    const installed = settings.options?.includes(other);
    const start = action(tr("Autorizar y empezar", "Authorize and start"), authorize, true);
    start.id = "guard-authorize";
    const cancel = action(tr("Volver al modo local", "Back to local mode"), back);
    const nodes = [
        el("h3", { text: tr("Revisión en paralelo", "Parallel review") }),
        pairedRoles(writer, swap),
        hint(tr("Abre esta carpeta en ", "Open this folder in ") + agentName(writer) +
            tr(". Sigue trabajando allí. Al guardar, Freevibe agrupa los cambios y pide una revisión sin interrumpirte.", ". Keep working there. When you save, Freevibe groups your changes and asks for a review without interrupting you.")),
    ];
    if (!installed) {
        nodes.push(el("div", { className: "guard-stale", role: "status" }, [
            el("strong", { text: who + tr(" no está disponible", " is unavailable") }),
            el("p", { text: tr("Comprueba que tienes instalada la herramienta de terminal y que Freevibe permite usarla. También puedes revisar en local y copiar los cambios.", "Check that the command-line tool is installed and enabled in Freevibe. You can also check locally and copy the changes.") }),
        ]));
        if (settings.options?.includes(writer))
            nodes.push(action(tr("Usar a ", "Review with ") + agentName(writer) + tr(" para revisar", ""), swap));
        nodes.push(cancel);
        return nodes;
    }
    const cap = el("select", { className: "text-input", id: "guard-cap" }, [1, 3, 5].map(n => el("option", {
        value: n, text: String(n) + (n === 1 ? tr(" revisión", " review") : tr(" revisiones", " reviews")),
    })));
    cap.value = String(settings.limit ?? 3);
    cap.addEventListener("change", () => { settings.limit = cap.value === "1" ? 1 : cap.value === "5" ? 5 : 3; });
    const plan = el("input", { id: "guard-plan", type: "checkbox", checked: settings.planOnly !== false });
    const planName = other === "codex" ? "ChatGPT" : "Claude";
    const bill = hint("");
    const refresh = () => {
        bill.textContent = plan.checked ? tr("Si no podemos verificar la sesión de " + planName + ", paramos antes de enviar nada. Se aplican los límites y extras de tu plan.", "If we can’t verify your " + planName + " sign-in, we stop before sending anything. Your plan’s limits and extras apply.") : tr("Has permitido la facturación de la herramienta, que puede incluir una clave de API.", "You’ve allowed the tool’s own billing method, which may include an API key.");
        bill.classList.toggle("duo-warning", !plan.checked);
    };
    plan.addEventListener("change", () => { settings.planOnly = plan.checked; refresh(); });
    refresh();
    const view = action(tr("Ver cuenta", "View account"), account);
    view.id = "guard-account";
    nodes.push(el("div", { className: "duo-budget" }, [
        el("label", { for: cap.id, text: tr("Máximo en 30 minutos", "Limit over 30 minutes") }), cap,
    ]), el("div", { className: "duo-plan" }, [
        el("div", {}, [el("label", { for: plan.id }, [plan, tr("Solo con mi plan de ", "Only with my ") + planName + tr("", " plan")]), view]),
        bill,
    ]), limits, el("div", { className: "duo-permit", id: "guard-disclosure" }, [
        el("strong", { text: tr("Envío automático a ", "Send automatically to ") + who }),
        el("p", { text: tr("Tu cuenta recibirá rutas, líneas modificadas y tu objetivo. Puede consumir cuota o generar cargos. El límite cuenta intentos, incluso los cancelados. El revisor solo aconseja.", "Your account will receive paths, edited lines and your goal. Usage or fees may apply. The limit includes cancelled attempts. The reviewer only advises.") }),
        hint(tr("Sigue activo al cambiar de proyecto en esta pestaña. Puedes pausarlo en cualquier momento.", "Stays on when switching projects in this tab. You can pause at any time.")),
    ]), el("div", { className: "guard-actions" }, [start, cancel]));
    start.setAttribute("aria-describedby", "guard-disclosure");
    return nodes;
}
export function phaseLabel(p) {
    const v = (n) => n === undefined ? "" : " v" + n;
    switch (p.phase) {
        case "reviewing": return tr("Revisando", "Reviewing") + v(p.reviewing) + (p.queued === undefined ? "" : " ·" + v(p.queued) + tr(" en cola", " queued"));
        case "queued": return tr("Agrupando cambios", "Grouping edits") + v(p.queued);
        case "ready": return tr("Revisión lista", "Review ready") + v(p.result?.revision);
        case "paused": return tr("En pausa", "Paused");
        case "blocked": return tr("Envío bloqueado", "Sending blocked");
        case "failed": return p.blocked === "account" ? tr("Revisa la cuenta", "Check sign-in") : tr("No respondió", "No response");
        case "expired": return tr("Tiempo agotado", "Time is up");
        case "exhausted": return tr("Límite alcanzado", "Limit reached");
        default: return tr("Esperando cambios", "Watching for edits");
    }
}
function detail(p) {
    if (p.phase === "reviewing")
        return tr("Puedes seguir editando. Si guardas de nuevo, solo se revisará la última versión pendiente.", "Keep editing. If you save again, only the newest pending version will be reviewed.");
    if (p.phase === "blocked") {
        if (p.blocked === "sensitive")
            return tr("Se ha ocultado contenido que podría ser privado. Esta versión se queda en local.", "Potentially sensitive content was hidden. This version stays local.");
        if (p.blocked === "outside")
            return tr("Hay cambios fuera de la ruta permitida. Esta versión se queda en local.", "There are edits outside your allowed path. This version stays local.");
        return tr("El cambio es demasiado grande o no se puede leer completo. Esta versión se queda en local.", "The change is too large or could not be fully read. This version stays local.");
    }
    if (p.phase === "expired" || p.used === p.limit)
        return tr("Continúan los controles locales. Para autorizar otro lote, detén la vigilancia y vuelve a iniciarla.", "Local checks continue. To authorize another batch, stop watching and start again.");
    if (p.phase === "paused")
        return p.blocked === "disconnected" ?
            tr("Se perdió la conexión con esta pestaña. Reanuda cuando quieras.", "This tab lost its connection. Resume when you’re ready.") :
            tr("Solo siguen los controles locales. Reanudar vuelve a autorizar los envíos restantes.", "Only local checks continue. Resuming authorizes the remaining submissions.");
    if (p.phase === "failed" && p.blocked === "account")
        return tr("No se pudo verificar el plan. Este cambio se ha quedado en local sin gastar otro intento. Comprueba la cuenta antes de reanudar.", "Could not verify the plan. This change stayed local without using an attempt. Check your account before resuming.");
    if (p.phase === "failed")
        return tr("Se han suspendido los envíos. Comprueba el acceso de tu cuenta antes de reanudar.", "Submissions stopped. Check your account before resuming.");
    if (p.phase === "queued")
        return tr("Al terminar la tanda, el revisor recibirá los cambios automáticamente.", "When the batch settles, the reviewer will receive the edits automatically.");
    if (p.phase === "ready")
        return tr("Sigue trabajando. Solo se enviará otra tanda si hay cambios nuevos.", "Keep working. A new batch is sent only if there are new edits.");
    return tr("Deja esta pestaña abierta y guarda un cambio en la carpeta original para verlo aquí.", "Leave this tab open and save an edit in the original folder to see it here.");
}
export function canPause(p) {
    return p.phase === "reviewing" || (p.used < p.limit && !["paused", "failed", "expired"].includes(p.phase));
}
export function reviewPanel(state, p, control, stop, book, draft, account) {
    const who = agentName(p.reviewer);
    const panel = el("section", { className: "duo-status", dataset: { phase: p.phase } }, [
        pairedRoles(partner(p.reviewer)),
        el("div", { className: "duo-head" }, [
            el("h3", { text: phaseLabel(p), role: "status" }), el("span", { text: p.used + "/" + p.limit + tr(" intentos", " attempts") }),
        ]),
        hint(p.phase === "waiting" && state.total ? tr("Sin líneas nuevas para revisar. No se ha usado otro intento.", "No new lines to review. No extra attempt was used.") : detail(p)),
    ]);
    const actions = el("div", { className: "guard-actions" });
    if (p.phase === "failed")
        actions.append(action(tr("Ver cuenta", "View account"), account));
    if (canPause(p))
        actions.append(action(tr("Pausar revisor", "Pause reviewer"), () => control("pause")));
    if ((p.phase === "paused" || p.phase === "failed") && p.used < p.limit)
        actions.append(action(tr("Reanudar envíos", "Resume sending"), () => control("resume"), true));
    actions.append(action(t("guardStop"), stop));
    panel.append(actions);
    if (p.phase !== "expired" && p.used < p.limit)
        panel.append(hint(tr("Autorizado hasta las ", "Authorized until ") +
            new Date(p.endsAt).toLocaleTimeString(lang(), { hour: "2-digit", minute: "2-digit" }) + " · " + tr("Solo lectura", "Read only")));
    const r = p.result;
    if (r) {
        const prior = r.revision !== state.revision;
        panel.append(el("strong", { text: who + " · v" + r.revision }), ...prior ? [el("p", { className: "guard-stale", text: tr("Respuesta a una versión anterior. Comprueba los últimos cambios antes de usarla.", "Reply to an older version. Check the latest edits before using it.") })] : [], el("pre", { className: "guard-patch duo-reply", tabindex: "0", text: r.text.split("\n").map(revealText).join("\n") }));
        const handoff = handoffDraft(state, book, lang());
        if (handoff) {
            const copy = action(tr("Copiar para ", "Copy for ") + agentName(partner(p.reviewer)), () => {
                void copyText(handoff)
                    .then(ok => { copy.textContent = t(ok ? "copied" : "copyFailed"); });
            });
            const prepare = action(tr("Preparar corrección", "Draft a fix request"), () => draft(handoff), true);
            prepare.id = "guard-handoff";
            const full = handoff.length > 100_000;
            prepare.disabled = full;
            panel.append(hint(full ? tr("El texto supera el límite del chat. Copia el resumen para revisarlo.", "Too long for chat. Copy the summary for review.") :
                tr("Incluye los avisos locales, tus notas pendientes de esta versión y la respuesta. Tú decides si lo envías.", "Includes local alerts, your open notes for this version and the reply. You decide whether to send it.")), el("div", { className: "guard-actions" }, [prepare, copy]));
        }
    }
    return panel;
}
