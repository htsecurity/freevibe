import { byId, el, iconSpan } from "../dom.js";
import { t } from "../i18n.js";
import { closeDrawer } from "../views/shell.js";
import { example, pages } from "./guide-text.js";
import { action } from "./parallel-form.js";
import { tr } from "./pair-ui.js";
function sketch(index) {
    const item = (text, icon) => el("span", { className: "guide-chip" }, [iconSpan(icon), text]);
    const illustration = el("div", { className: "guide-sketch", dataset: { step: String(index + 1) } });
    if (index === 0)
        illustration.append(item(tr("Mi primera app", "My first app"), "folder"));
    if (index === 1)
        illustration.append(item(tr("Elegir mi IA", "Choose my AI"), "fvGlyph"), el("span", { text: "→" }), item(tr("Elegir modelo", "Choose model"), "accounts"));
    if (index === 2)
        illustration.append(el("blockquote", { text: example() }));
    if (index === 3)
        illustration.append(item(tr("Preguntar", "Ask"), "guardian"), el("span", { text: "⇄" }), item("Auto", "check"));
    if (index === 4)
        illustration.append(el("div", { className: "guide-schedule" }, [
            el("strong", { text: tr("Ejemplo · Pista Norte", "Example · North court") }),
            el("div", {}, [el("time", { text: "18:00" }), el("span", { text: tr("Ocupada", "Booked") })]),
            el("div", {}, [el("time", { text: "19:00" }), el("strong", { text: tr("Libre", "Available") })]),
        ]));
    return illustration;
}
export function initGuide() {
    const dialog = byId("app-guide", HTMLDialogElement);
    const local = byId("project-guide", HTMLButtonElement);
    const global = byId("first-guide", HTMLButtonElement);
    const usable = (id) => {
        const target = document.getElementById(id);
        return target instanceof HTMLButtonElement && !target.disabled && !target.closest("[hidden]") && target.getClientRects().length > 0;
    };
    const chat = () => usable("agent-trigger");
    const inProject = () => !byId("page-project", HTMLElement).hidden && !byId("proj-dock", HTMLElement).hidden;
    const close = () => dialog.close();
    function activate(id) {
        const origin = window.location.hash;
        close();
        // Otherwise the guide's own click bubbles to the just-opened menu's outside-click listener.
        requestAnimationFrame(() => {
            if (window.location.hash === origin && !dialog.open && usable(id))
                byId(id, HTMLButtonElement).click();
        });
    }
    function create() {
        if (usable("welcome-new"))
            return activate("welcome-new");
        close();
        const show = () => {
            if (!byId("new-folder", HTMLElement).hidden)
                byId("new-name", HTMLInputElement).focus();
            else if (usable("pick-new"))
                byId("pick-new", HTMLButtonElement).click();
        };
        if (window.location.hash === "#/")
            return show();
        window.addEventListener("hashchange", () => { if (window.location.hash === "#/")
            requestAnimationFrame(show); }, { once: true });
        window.location.hash = "#/";
    }
    const go = (href) => { close(); window.location.hash = href; };
    const permission = () => usable("proj-permissions") ? "proj-permissions" : usable("ctl-mode") ? "ctl-mode" : undefined;
    function contextual(index) {
        const row = el("div", { className: "guide-try" });
        const link = (text, run, key) => { const a = action(text, run); a.id = key; row.append(a); };
        if (index === 0) {
            link(tr("Crear proyecto", "Create project"), create, "guide-create");
            if (usable("welcome-project") || !byId("open-folder", HTMLButtonElement).hidden)
                link(tr("Abrir carpeta", "Open folder"), () => usable("welcome-project") ? activate("welcome-project") : (close(), byId("open-folder", HTMLButtonElement).click()), "guide-open");
            link(t("createApp"), () => go("#/crear"), "guide-offline");
        }
        else if (!inProject())
            link(tr("Abrir un proyecto", "Open a project"), () => show(0), "guide-begin");
        else if (index === 1 && chat())
            link(tr("Elegir mi IA", "Choose my AI"), () => activate("agent-trigger"), "guide-model");
        else if (index === 2 && chat()) {
            link(tr("Añadir el ejemplo al chat", "Add example to chat"), () => {
                const box = byId("proj-prompt", HTMLTextAreaElement);
                if (!chat() || box.disabled)
                    return close();
                const text = example();
                if (!box.value.endsWith(text)) {
                    box.value = box.value.trim() ? box.value + "\n" + text : text;
                    box.dispatchEvent(new Event("input", { bubbles: true }));
                }
                close();
                box.focus();
            }, "guide-insert");
        }
        else if (index === 3 && permission()) {
            link(tr("Ver permisos", "View permissions"), () => {
                const target = permission();
                if (target)
                    activate(target);
                else
                    close();
            }, "guide-modes");
        }
        else if (index === 4 && usable("proj-changes"))
            link(tr("Ver cambios", "View changes"), () => activate("proj-changes"), "guide-changes");
        row.hidden = !row.childElementCount;
        return row;
    }
    function show(index) {
        const steps = pages();
        const content = steps[index];
        if (!content)
            return;
        const title = el("h2", { id: "guide-title", tabindex: -1, text: tr("Tu primera app", "Your first app") });
        const x = action("", close, "fv-x");
        x.setAttribute("aria-label", tr("Cerrar guía", "Close guide"));
        x.append(iconSpan("close"));
        const header = el("header", { className: "fv-dialog-head" }, [title, x]);
        const selectors = el("nav", { className: "guide-steps", "aria-label": tr("Pasos", "Steps") }, steps.map((step, i) => {
            const key = action(i === 3 ? "Auto" : step.name, () => show(i));
            key.dataset.step = String(i + 1);
            key.setAttribute("aria-label", String(i + 1) + ". " + step.name + (i === 3 ? " · Auto" : ""));
            key.setAttribute("aria-current", i === index ? "step" : "false");
            key.prepend(el("span", { "aria-hidden": true, text: String(i + 1) }));
            return key;
        }));
        const heading = el("h3", { id: "guide-heading", text: content.title, tabindex: -1 });
        const body = el("section", { className: "guide-body", "aria-labelledby": heading.id }, [
            heading, el("p", { className: "guide-intro", text: content.lead }), sketch(index), contextual(index),
            ...content.more.map(([label, info], i) => el("details", { className: "guide-more", open: index === 3 && i === 0 }, [
                el("summary", { text: label }), el("p", { text: info }),
            ])),
        ]);
        const final = index === steps.length - 1;
        const next = action(final ? tr("Terminar", "Finish") : tr("Siguiente", "Next"), () => final ? close() : show(index + 1), "fv-primary");
        next.id = "guide-next";
        const bottom = el("div", { className: "fv-actions" }, [
            action(tr("Salir de la guía", "Leave guide"), close, "guide-skip"),
            index > 0 ? action(tr("Atrás", "Back"), () => show(index - 1)) : null, next,
        ]);
        dialog.replaceChildren(header, selectors, body, bottom);
        if (!dialog.open)
            dialog.showModal();
        dialog.scrollTop = 0;
        heading.focus({ preventScroll: true });
    }
    global.addEventListener("click", () => { closeDrawer(false); show(0); });
    local.addEventListener("click", () => show(byId("proj-composer", HTMLElement).hasAttribute("data-setup") ? 1 : 2));
    byId("welcome-guide", HTMLButtonElement).addEventListener("click", () => show(0));
}
