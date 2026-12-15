import { inviteAfterUse } from "../star.js";
import { addPhotos, thumbnails } from "./photos.js";
import { hasAppSession, onSessionLost, planePost } from "../api.js";
import { el, byId, announce } from "../dom.js";
import { lang, localized } from "../i18n.js";
import { partner } from "../guardian/protocol.js";
import { knownProject } from "../project/hub.js";
import { agentName } from "../project/pair-demo.js";
import { action, tr } from "../project/pair-ui.js";
import { revealText } from "../project/reveal.js";
import { badge, details, instructions, link, message, name, note, row } from "./cards.js";
import { connections } from "./clients.js";
import { lowQuota } from "./metrics.js";
import { direct, forget } from "./request.js";
import { filesOf, jobOf, previewOf, statusOf } from "./wire.js";
const names = ["codex", "claude"];
const sessions = new Map();
let here;
let requested;
let returnToGuardian;
export function selectAccount(who, origin) {
    requested = who;
    returnToGuardian = origin;
}
const host = () => byId("cuentas", HTMLElement);
const photoBytes = () => Array.from(sessions.values()).reduce((sum, w) => sum + Object.values(w.channels)
    .reduce((n, c) => n + c.photos.reduce((b, p) => b + p.size, 0), 0), 0);
const empty = () => ({ photos: [], reading: 0, text: "", file: "", context: true, history: [], mode: "ask", count: 0, error: "", serial: 0 });
const offline = () => tr("No se pudo completar la petición. Comprueba tu conexión con Freevibe. No se ha reenviado a otro proveedor.", "Could not complete the request. Check the connection to Freevibe. Nothing was forwarded to another provider.");
const go = () => host().querySelector("#da-input")?.focus();
const keep = (w) => sessions.get(w.pid ?? "") === w;
function reset(c, notify = true) {
    c.serial++;
    if (c.ticket && notify)
        forget(c.ticket);
    delete c.activity;
    delete c.preview;
    delete c.ticket;
    clearTimeout(c.poll);
    c.count = 0;
}
function clearAll(closing) {
    for (const w of sessions.values())
        for (const c of Object.values(w.channels))
            reset(c, closing);
    sessions.clear();
    requested = undefined;
    returnToGuardian = undefined;
    here = undefined;
    host().replaceChildren();
}
onSessionLost(() => clearAll(false));
window.addEventListener("pagehide", e => { if (!e.persisted)
    clearAll(true); });
function accountBadge(w, k) {
    return w.channels[k].activity ? tr("En curso", "In progress") : w.failed ? badge("unknown") : badge(w.accounts?.[k]);
}
function paint(w, focus = false, latest = false, changed) {
    const running = Array.from(sessions.values()).some(s => names.some(k => !!s.channels[k].activity));
    const link = document.querySelector('[data-route="cuentas"]');
    if (link)
        link.dataset.running = String(running);
    if (w !== here)
        return;
    // A reply from the other account only affects that account's status.
    if (changed && changed !== w.who) {
        const button = host().querySelector("#da-" + changed);
        const pill = button?.querySelector(".da-pill");
        if (button && pill) {
            button.dataset.state = w.accounts?.[changed] ?? "unknown";
            pill.textContent = accountBadge(w, changed);
            return;
        }
    }
    draw(w);
    if (latest)
        host().querySelector(".da-turn:last-child")?.scrollIntoView({ block: "start" });
    else if (focus)
        go();
}
async function check(w, select = false) {
    if (w.checking)
        return;
    w.checking = true;
    w.failed = false;
    // Refresh only the card that just replied. Replacing the complete panel here
    // would detach the live editor mid-keystroke and discard its selection.
    w.clients ??= connections(who => {
        if (w !== here || !w.clients)
            return;
        const previous = host().querySelector("#qm-client-" + who);
        if (!previous)
            return;
        const card = w.clients.view(false, who).firstElementChild;
        if (!card)
            return;
        const focused = previous.contains(document.activeElement);
        previous.replaceWith(card);
        if (focused)
            card.querySelector("button:enabled,a[href]")?.focus({ preventScroll: true });
    }, true, w.pid);
    void w.clients.check();
    paint(w);
    const r = await direct({ action: "status", pid: w.pid }, statusOf);
    if (!keep(w))
        return;
    w.checking = false;
    if (r.ok) {
        w.accounts = r.data;
        const c = w.channels[w.who];
        if (select && !c.text && !c.photos.length && !c.reading && !c.history.length && r.data[w.who] !== "ready" && r.data[partner(w.who)] === "ready")
            w.who = partner(w.who);
    }
    else {
        w.failed = true;
        delete w.accounts;
    }
    paint(w);
}
async function files(w) {
    if (!w.pid || w.loading)
        return;
    w.loading = true;
    paint(w);
    const r = await direct({ action: "files", pid: w.pid }, filesOf);
    w.loading = false;
    if (!keep(w))
        return;
    if (r.ok) {
        w.files = r.data.files;
        w.partial = r.data.partial;
        for (const c of Object.values(w.channels))
            if (!w.files.includes(c.file) && !c.activity && !c.preview)
                c.file = "";
    }
    else
        w.channels[w.who].error = localized(r.message) || offline();
    paint(w);
}
function active(w, k, i) {
    return keep(w) && w.channels[k].serial === i;
}
function error(w, k, text) {
    const c = w.channels[k];
    reset(c);
    c.error = text;
    paint(w, false, false, k);
}
function removeReview(c) {
    if (c.before) {
        c.text = c.before.text;
        c.mode = c.before.mode;
        c.file = c.before.file;
    }
    delete c.review;
    delete c.before;
}
function finish(w, k, res) {
    const c = w.channels[k];
    if (res.access && w.accounts)
        w.accounts[k] = res.access;
    const signin = c.activity === "signing";
    if (res.phase !== "done") {
        const label = res.phase === "changed" ? tr("El archivo ha cambiado. Selecciona la versión actual y vuelve a revisarla.", "The file changed. Pick and review the current version.") :
            signin ? tr("No se pudo confirmar la sesión. Puedes iniciar sesión desde la terminal.", "Could not verify sign-in. You can sign in from the terminal.") :
                res.access && res.access !== "ready" ? tr("La herramienta ya no confirma tu plan. Envío bloqueado.", "The tool no longer confirms your plan. Request blocked.") :
                    tr("La herramienta no ha devuelto una respuesta completa. Comprueba la cuota y la sesión. No se reintentará automáticamente.", "The tool did not return a complete answer. Check usage and sign-in. There is no automatic retry.");
        error(w, k, label);
        return;
    }
    if (!signin && !res.response) {
        error(w, k, offline());
        return;
    }
    if (res.response) {
        const summary = c.review ? tr("Revisión de ", "Review of ") + agentName(partner(k)) + " · " + c.text :
            c.photos.length ? [c.text, tr("[Imágenes adjuntas: ", "[Images attached: ") + c.photos.length + "]"].filter(Boolean).join(" ") : c.text;
        if (!c.review) {
            c.photos = [];
            delete c.photoError;
        }
        c.history.push({ question: summary, answer: res.response, stats: res.stats, ...(c.file ? { file: c.file } : {}) });
        if (c.history.length > 24)
            c.history.shift();
        c.text = "";
        c.file = "";
        removeReview(c);
    }
    reset(c);
    c.error = "";
    paint(w, false, k === w.who && !signin, k);
    if (w === here && k === w.who && res.response)
        inviteAfterUse();
    if (w === here)
        announce("pg-status", signin ? tr("Cuenta conectada", "Account connected") : tr("Respuesta lista", "Answer ready"));
}
async function follow(w, k, i, action) {
    const c = w.channels[k];
    if (!active(w, k, i))
        return;
    const res = action === "send" && !c.review && c.photos.length ?
        await planePost("/app/api/direct-images", { action: "send", ticket: c.ticket, confirm: true, images: c.photos.map(({ mime, data }) => ({ mime, data })) }, jobOf) :
        await direct(action === "signin" ? { action, who: k, confirm: true } : { action, ticket: c.ticket, ...(action === "send" ? { confirm: true } : {}) }, jobOf);
    if (!active(w, k, i)) {
        if (res.ok && action === "signin")
            forget(res.data.ticket);
        return;
    }
    if (!res.ok) {
        error(w, k, localized(res.message) || offline());
        return;
    }
    const j = res.data;
    if (j.who !== k || (c.ticket && c.ticket !== j.ticket)) {
        error(w, k, offline());
        return;
    }
    c.ticket = j.ticket;
    if (j.phase !== "working") {
        finish(w, k, j);
        return;
    }
    c.count = j.chars;
    if (w === here && w.who === k) {
        const area = host().querySelector("#da-progress");
        if (area)
            area.textContent = progress(c, k);
    }
    c.poll = window.setTimeout(() => void follow(w, k, i, "poll"), c.activity === "signing" ? 1200 : 800);
}
function start(w, k, sign = false) {
    const c = w.channels[k];
    if (c.activity && c.activity !== "preparing")
        return;
    if (!sign && !c.ticket)
        return;
    c.error = "";
    c.activity = sign ? "signing" : "sending";
    delete c.preview;
    paint(w, false, false, k);
    void follow(w, k, ++c.serial, sign ? "signin" : "send");
}
function memory(c) {
    if (c.mode === "change" || c.review)
        return [];
    const pairs = c.history.slice(-2).map(e => ({ question: e.question, answer: e.answer.text, skip: !!e.answer.artifact || e.answer.unusable }));
    if (pairs.some(e => e.skip || e.question.length + e.answer.length > 3500))
        return [];
    return pairs.map(({ question, answer }) => ({ question, answer }));
}
async function submit(w, k) {
    const c = w.channels[k];
    if (c.activity || c.preview || c.reading || (!c.text.trim() && (c.review || !c.photos.length)) || w.accounts?.[k] !== "ready" || w.checking || (c.mode === "change" && !c.file))
        return;
    c.activity = "preparing";
    c.error = "";
    const i = ++c.serial;
    const context = c.context ? memory(c) : [];
    paint(w);
    const request = { action: "prepare", who: k, lang: lang(), text: c.text.trim() || tr("[Imagen adjunta]", "[Attached image]"), context, mode: c.mode,
        ...(!c.review && c.photos.length ? { photoHashes: c.photos.map(p => p.digest) } : {}),
        pid: w.pid, file: c.file || undefined, review: c.review };
    const r = await direct(request, previewOf);
    if (!active(w, k, i)) {
        if (r.ok)
            forget(r.data.ticket);
        return;
    }
    if (!r.ok) {
        error(w, k, localized(r.message) || offline());
        return;
    }
    c.ticket = r.data.ticket;
    delete c.activity;
    if (!c.photos.length && !c.file && !context.length && !c.review && c.mode === "ask" && r.data.packet === request.text) {
        start(w, k);
        return;
    }
    c.preview = r.data;
    paint(w, false, false, k);
    if (here === w && w.who === k)
        host().querySelector("#da-abort")?.focus();
}
function progress(c, k) {
    return c.activity === "signing" ? tr("Completa el acceso en tu navegador. No pegues códigos aquí.", "Finish signing in through your browser. Don’t paste codes here.") :
        c.activity === "preparing" ? tr("Preparando el texto…", "Preparing text…") :
            c.count > 0 ? agentName(k) + tr(" está escribiendo · ", " is writing · ") + c.count + tr(" caracteres", " characters") :
                tr("Esperando a ", "Waiting for ") + agentName(k) + "…";
}
function handoff(w, k, text) {
    const other = partner(k);
    const c = w.channels[other];
    if (c.activity || c.preview || c.review || c.reading) {
        w.channels[k].error = tr("El otro agente está ocupado. Termina su tarea o revisa el borrador pendiente.", "The other agent is busy. Finish its task or check its pending draft.");
        paint(w);
        return;
    }
    c.before = { text: c.text, mode: c.mode, file: c.file };
    c.review = text;
    c.text = tr("Busca errores y casos límite. Explica el impacto y cómo reproducir cada fallo. Distingue hipótesis de hechos.", "Find bugs and edge cases. Explain the impact and how to reproduce each issue. Separate hypotheses from evidence.");
    c.file = "";
    c.mode = "ask";
    c.error = "";
    w.who = other;
    paint(w, true);
}
function composer(w, k) {
    const c = w.channels[k];
    const box = el("section", { className: "da-compose" });
    const label = agentName(k);
    if (c.preview) {
        const send = action(tr("Confirmar y enviar a ", "Confirm and send to ") + label, () => start(w, k), true);
        send.id = "da-authorize";
        const abort = action(tr("Volver a editar", "Back to editing"), () => { reset(c); paint(w, true); });
        abort.id = "da-abort";
        box.append(el("h2", { text: tr("Esto recibirá ", "Here’s what goes to ") + label }), details(tr("Ver envío completo", "Full request"), c.preview.packet, true), ...(!c.review && c.photos.length ? [thumbnails(c)] : []), note(tr("Una petición directa con tu plan. La vista previa caduca en dos minutos.", "One direct request with your plan. Preview expires in two minutes.")), row(abort, send));
        return box;
    }
    if (c.review) {
        box.append(row(el("strong", { text: tr("Revisar a ", "Review ") + agentName(partner(k)) }), action(tr("Quitar y volver", "Remove and go back"), () => { removeReview(c); paint(w, true); })), details(tr("Material para revisar", "Material to review"), c.review));
    }
    else {
        const modes = row();
        modes.classList.add("da-tabs");
        const option = (mode, title) => {
            const b = action(title, () => { c.mode = mode; c.error = ""; if (mode === "change" && !w.files)
                void files(w);
            else
                paint(w, true); });
            b.dataset.mode = mode;
            b.setAttribute("aria-pressed", String(mode === c.mode));
            modes.append(b);
        };
        option("ask", tr("Preguntar", "Ask"));
        option("app", tr("Crear un HTML", "Build an HTML app"));
        if (w.pid)
            option("change", tr("Proponer cambio", "Suggest an edit"));
        box.append(modes);
    }
    const input = el("textarea", { id: "da-input", maxlength: "5000", rows: 3,
        "aria-label": tr("Mensaje para ", "Message for ") + label, placeholder: c.mode === "app" ? tr("Ej. Haz una lista de la compra con categorías y un contador.", "Try a shopping list with categories and a counter.") : c.mode === "change" ? tr("¿Qué quieres cambiar de este archivo?", "What would you like to change in this file?") :
            tr("Escribe a ", "Message ") + label + "…" });
    input.value = c.text;
    const sendCurrent = () => {
        if (!input.isConnected || w !== here || w.who !== k || w.channels[k] !== c)
            return;
        c.text = input.value;
        void submit(w, k);
    };
    const send = action("", sendCurrent, true);
    send.id = "da-send";
    const history = memory(c);
    const update = () => {
        send.disabled = !!c.reading || (!c.text.trim() && (!!c.review || !c.photos.length)) || w.checking || (c.mode === "change" && !c.file);
        send.textContent = (c.photos.length || c.file || c.review || (c.context && history.length) || c.mode !== "ask")
            ? tr("Revisar envío", "Review request") : tr("Enviar a ", "Send to ") + label;
    };
    input.addEventListener("input", () => {
        if (input.isConnected && w === here && w.who === k && w.channels[k] === c) {
            c.text = input.value;
            update();
        }
    });
    input.addEventListener("keydown", ev => {
        if (ev.key === "Enter" && !ev.shiftKey && !ev.isComposing && !send.disabled) {
            ev.preventDefault();
            sendCurrent();
        }
    });
    box.append(input);
    if (!c.review)
        addPhotos(box, input, c, update, photoBytes, () => keep(w) && w.channels[k] === c);
    if (w.pid && !c.review) {
        if (w.files) {
            const pick = el("select", { id: "da-file", "aria-label": tr("Adjuntar archivo", "Attach file") }, [
                el("option", { value: "", text: c.mode === "change" ? tr("Elige un archivo", "Select a file") : tr("Sin archivo", "No attachment") }),
                ...w.files.map(p => el("option", { value: p, text: revealText(p) })),
            ]);
            pick.value = c.file;
            pick.addEventListener("change", () => { c.file = pick.value; update(); });
            box.append(row(pick, action(tr("Actualizar lista", "Refresh files"), () => void files(w))), note(tr("Se admiten archivos de texto de hasta 8.000 caracteres y 200 líneas. Se excluyen archivos sensibles o incompletos.", "Text files up to 8,000 characters and 200 lines. Sensitive and incomplete files are excluded.")));
            if (w.partial)
                box.append(note(tr("La lista es parcial.", "This is a partial list.")));
            if (!w.files.length)
                box.append(note(tr("No hay archivos aptos en esta carpeta.", "No eligible files in this folder.")));
        }
        else
            box.append(action(w.loading ? tr("Buscando…", "Looking…") : tr("Adjuntar archivo del proyecto", "Attach project file"), () => void files(w)));
    }
    if (history.length) {
        const check = el("input", { type: "checkbox", id: "da-context", checked: c.context });
        check.addEventListener("change", () => { c.context = check.checked; update(); });
        box.append(el("label", { className: "da-check" }, [check, tr("Incluir mensajes anteriores", "Include previous exchanges") + " (" + history.length + ")"]));
    }
    else if (c.history.length && !c.review)
        box.append(note(tr("Se enviará sin mensajes anteriores.", "This message won’t include previous exchanges.")));
    update();
    const footer = row(note(tr("Usa cuota de ", "Uses your ") + name(k) + tr(" · Sin OpenRouter", " plan · No OpenRouter")), send);
    footer.classList.add("da-foot");
    box.append(footer);
    return box;
}
function quotaHint(w, k) {
    const v = lowQuota(k);
    if (!v)
        return;
    const other = partner(k);
    const title = v.key === "session" ? tr("de sesión", "session") : tr("semanal", "weekly");
    const time = new Date(v.at).toLocaleTimeString(tr("es-ES", "en-US"), { hour: "2-digit", minute: "2-digit" });
    const text = tr("A las " + time + " quedaba un " + v.left.toLocaleString("es-ES") + " % de la cuota " + title + " de " + agentName(k) + ".", "At " + time + ", " + agentName(k) + " had " + v.left + "% of its " + title + " allowance left.");
    const content = el("aside", { className: "da-quota", id: "da-quota" }, [el("span", { text })]);
    const a = w.channels[k], b = w.channels[other];
    if (a.review || b.review || b.text || b.file || b.reading || b.photos.length || b.preview || b.activity || w.accounts?.[other] !== "ready" || lowQuota(other)?.left === 0)
        return content;
    const pass = action(tr("Seguir en ", "Continue in ") + agentName(other), () => {
        if (b.activity || b.text || b.file || b.reading || b.photos.length || b.review || b.preview || a.activity || a.review || a.preview)
            return;
        const draft = a.text;
        if (draft.trim()) {
            b.text = draft;
            b.mode = a.mode === "app" ? "app" : "ask";
            b.context = false;
        }
        w.who = other;
        paint(w, true);
        if (draft.trim())
            announce("pg-status", tr("Borrador copiado. Aún no se ha enviado.", "Draft copied. Nothing was sent."));
    });
    pass.id = "da-other-plan";
    content.append(pass, el("small", { text: tr("Solo copia el texto del borrador. Sin historial, adjuntos ni envío automático.", "Copies draft text only. No history, attachments or automatic sending.") }));
    return content;
}
function draw(w) {
    const root = host();
    const old = root.scrollTop;
    const k = w.who;
    const c = w.channels[k];
    const title = el("h1", { tabindex: "-1", text: tr("Usa tu plan", "Use your plan") });
    const refresh = action(w.checking ? tr("Comprobando…", "Checking…") : tr("Comprobar", "Check"), () => void check(w));
    refresh.id = "da-check";
    refresh.disabled = w.checking;
    const panel = el("div", { className: "da-wrap" });
    const intro = el("header", { className: "da-head" }, [title, row(link(tr("Ver límites", "View limits"), "#/uso" + (w.pid ? "/" + w.pid : "")), refresh)]);
    if (w.pid) {
        const p = knownProject(w.pid);
        const source = returnToGuardian;
        if (source?.pid === w.pid) {
            const back = action(tr("← Volver a Guardián", "← Back to Guardian"), source.open);
            back.id = "da-guardian";
            panel.append(back);
        }
        else
            panel.append(link("← " + (p ? revealText(p.name) : tr("Volver al proyecto", "Back to project")), "#/p/" + w.pid));
    }
    panel.append(intro, note(tr("Trabaja con la sesión de tu cliente oficial. Cada plan conserva su cuota. El acceso por API se configura por separado.", "Use your official client session. Your plan limits apply. API access is configured separately.")));
    const selectors = el("div", { className: "da-choices", role: "group", "aria-label": tr("Mis cuentas", "My accounts") });
    for (const key of names) {
        const a = w.accounts?.[key];
        const b = el("button", { type: "button", className: "da-account", id: "da-" + key, dataset: { who: key, state: a ?? "unknown" }, "aria-pressed": String(key === k) }, [
            el("span", { className: "da-mark", "aria-hidden": "true", text: key === "codex" ? ">_" : "✳" }),
            el("span", { className: "da-id" }, [el("strong", { text: name(key) }), el("small", { text: agentName(key) })]),
            el("span", { className: "da-pill", text: accountBadge(w, key) }),
        ]);
        b.addEventListener("click", () => { w.who = key; paint(w); if (!w.checking && w.accounts?.[key] === "ready")
            go();
        else
            host().querySelector("#da-" + key)?.focus(); });
        selectors.append(b);
    }
    if (w.clients)
        panel.append(w.clients.view(), note(tr("Para usar Grok o Gemini, abre una carpeta y elige su nombre sobre el cuadro de texto.", "To use Grok or Gemini, open a folder and select the agent above the text box.")));
    panel.append(selectors);
    if (w.failed)
        panel.append(el("p", { className: "da-warning", role: "alert", text: w.pid ?
                tr("Vuelve a abrir la carpeta o entra sin adjuntar archivos.", "Reopen the project or use the tools without attaching files.") : offline() }));
    if (w.failed && w.pid)
        panel.append(link(tr("Usar sin carpeta", "Use without a folder"), "#/cuentas"));
    const value = w.accounts?.[k];
    if (value === "ready" && !c.activity && !c.preview && !w.checking) {
        const alert = quotaHint(w, k);
        if (alert)
            panel.append(alert);
    }
    if (c.history.length) {
        const tools = row(el("span", { className: "da-note", text: tr("Solo en esta pestaña · Últimos 24 turnos", "This tab only · Last 24 exchanges") }), action(tr("Nueva conversación", "New conversation"), () => { if (!c.activity) {
            reset(c);
            w.channels[k] = empty();
            paint(w, true);
        } }));
        tools.classList.add("da-foot");
        const transcript = el("section", { className: "da-thread", "aria-label": tr("Conversación con ", "Conversation with ") + name(k) }, [
            ...c.history.map(t => message(k, t, text => handoff(w, k, text))),
        ]);
        panel.append(tools, transcript);
    }
    if (c.error)
        panel.append(el("p", { className: "da-warning", role: "alert", text: c.error }));
    if (c.activity) {
        const pause = action(tr("Detener", "Stop"), () => {
            const running = c.activity === "sending";
            reset(c);
            c.error = running ? tr("Petición detenida. El uso ya realizado puede contar en tu plan.", "Request stopped. Usage so far may count toward your plan.") : "";
            paint(w, true);
        });
        pause.id = "da-stop";
        const wait = row(el("span", { role: "status", id: "da-progress", text: progress(c, k) }), pause);
        wait.classList.add("da-wait");
        if (c.activity !== "signing")
            panel.append(el("p", { className: "da-question", text: c.text }));
        panel.append(wait);
    }
    else if (w.checking)
        panel.append(el("p", { role: "status", text: tr("Comprobando las cuentas…", "Checking accounts…") }));
    else if (value === "ready")
        panel.append(composer(w, k));
    else if (value) {
        if (c.review)
            panel.append(note(tr("Ya tienes una revisión preparada. Conecta la cuenta para ver el borrador.", "A review is ready. Sign in to see the draft.")));
        panel.append(instructions(k, value, () => start(w, k, true), () => void check(w)));
    }
    panel.append(el("details", { className: "da-help" }, [
        el("summary", { text: tr("Qué se envía y cuánto cuesta", "What is shared and how billing works") }),
        note(tr("La herramienta procesa tokens y aplica los límites o extras de tu plan. Comprueba los ajustes de facturación de tu cuenta. Este chat no usa claves de API de Freevibe ni cambia de proveedor si falla.", "The tool uses tokens and your plan’s limits or extras apply. Check your account billing settings. This chat does not use Freevibe API keys and won’t switch providers on failure.")),
        note(tr("Cada mensaje abre el programa en una carpeta temporal vacía. Solo se adjunta el contexto que ves al enviar. Las respuestas y los borradores se olvidan al recargar la pestaña. Tu proveedor aplica sus condiciones de conservación.", "Each request starts the program in an empty temporary folder. Only the context you review is included. This tab forgets replies and drafts on reload. Your provider’s retention policy applies.")),
        note(tr("Los modelos del chat normal y los revisores de Guardián se configuran aparte. Si quieres crear algo sin consumir cuota de IA, usa las plantillas.", "Regular chat models and Guardian reviewers have separate settings. Use templates to build something without AI usage.")),
        link(tr("Crear una app gratis", "Build a free app"), "#/crear"),
    ]));
    root.replaceChildren(panel);
    root.scrollTop = old;
}
export function showAccounts(visible, pid) {
    if (!visible) {
        if (here)
            returnToGuardian = undefined;
        here = undefined;
        host().replaceChildren();
        return;
    }
    if (!hasAppSession()) {
        host().replaceChildren(el("div", { className: "da-wrap" }, [el("h1", { tabindex: "-1", text: tr("Mis cuentas", "My accounts") }),
            note(tr("Abre la aplicación local para conectar tus herramientas.", "Open the local app to connect your tools.")), link(tr("Abrir Freevibe", "Open Freevibe"), "#/entrar")]));
        return;
    }
    const key = pid ?? "";
    let w = sessions.get(key);
    if (!w) {
        w = { pid, who: "codex", channels: { codex: empty(), claude: empty() }, checking: false, loading: false, failed: false };
        sessions.set(key, w);
    }
    const changed = here !== w;
    const selected = requested;
    if (selected)
        w.who = selected;
    requested = undefined;
    here = w;
    if (changed && !w.checking)
        void check(w, !selected && !w.accounts);
    else
        paint(w);
}
