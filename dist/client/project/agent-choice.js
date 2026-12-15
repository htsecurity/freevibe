import { byId, el, iconSpan } from "../dom.js";
import { planePost } from "../api.js";
import { report } from "../direct/clients.js";
import { statusOf } from "../direct/wire.js";
import { lang } from "../i18n.js";
import { glyph } from "./thread-identity.js";
import { owner } from "./work-model.js";
const providers = {
    freevibe: ["Modelos locales, gratuitos o por API", "Local, free or API models"],
    claude: ["Tu sesión de Claude Code", "Your Claude Code session"],
    codex: ["Tu sesión de Codex con ChatGPT", "Your Codex session with ChatGPT"],
    agy: ["Gemini con tu sesión de Google", "Gemini with your Google session"],
    grok: ["Tu sesión de Grok Build", "Your Grok Build session"],
    opencode: ["Proveedor y facturación de OpenCode", "Provider and billing in OpenCode"],
    muse: ["Sesión de Muse · Experimental", "Muse session · Experimental"],
};
const name = (value) => value === "agy" ? "Google Antigravity" : owner[value];
export function initAgentChoice(choices) {
    const trigger = byId("agent-trigger", HTMLButtonElement);
    const list = byId("agent-choices", HTMLElement);
    const group = trigger.parentElement;
    if (!group)
        throw new Error("Missing agent selector container");
    const buttons = choices.map(id => byId("proj-agent-" + id, HTMLButtonElement));
    const footer = el("div", { className: "choice-links" });
    list.append(footer);
    let last = "", project = "", limited = false, epoch = 0;
    const states = new Map();
    // Only after the menu is opened. Never obtain a model, start a login or send the draft.
    async function check(stamp, pid) {
        const es = lang() === "es";
        const words = es
            ? { ready: "Conectado", missing: "Falta instalar", api: "Clave API", disabled: "Desactivado", "signed-out": "Sin sesión", unknown: "Sin confirmar" }
            : { ready: "Connected", missing: "Install first", api: "API key", disabled: "Disabled", "signed-out": "Signed out", unknown: "Unverified" };
        const show = (id, state) => {
            if (stamp !== epoch || list.hidden || pid !== project)
                return;
            if (state)
                states.set(id, state);
            else
                states.delete(id);
            const tag = list.querySelector("#proj-agent-" + id + " .choice-state");
            if (!tag)
                return;
            const installed = state === "ready" && (id === "opencode" || id === "muse");
            tag.dataset.checked = installed ? "installed" : state ?? "checking";
            tag.textContent = installed ? (es ? "Instalado" : "Installed") : state ? words[state] : es ? "Comprobando…" : "Checking…";
        };
        for (const id of choices)
            show(id);
        const accounts = planePost("/app/api/direct", { action: "status", pid }, statusOf).then(result => {
            for (const id of ["codex", "claude"])
                show(id, result.ok ? result.data[id] : "unknown");
        });
        if (!limited)
            for (const who of ["agy", "grok", "opencode", "muse"]) {
                if (stamp !== epoch || pid !== project)
                    break;
                const result = await planePost("/app/api/panel", { action: "client", who, statusOnly: true }, report);
                show(who, result.ok ? result.data.status : "unknown");
            }
        await accounts;
    }
    function close(focus = false) {
        if (list.hidden)
            return;
        epoch++;
        list.hidden = true;
        trigger.setAttribute("aria-expanded", "false");
        if (focus)
            trigger.focus({ preventScroll: true });
    }
    function open() {
        if (trigger.disabled || !project)
            return;
        list.hidden = false;
        list.scrollTop = 0;
        void check(++epoch, project);
        trigger.setAttribute("aria-expanded", "true");
        const active = buttons.find(b => b.getAttribute("aria-pressed") === "true" && !b.hidden);
        (active ?? buttons[0])?.focus({ preventScroll: true });
        active?.scrollIntoView({ block: "nearest" });
    }
    trigger.addEventListener("click", () => list.hidden ? open() : close(true));
    document.addEventListener("pointerdown", e => { if (!list.hidden && e.target instanceof Node && !group.contains(e.target))
        close(); }, true);
    document.addEventListener("focusin", e => { if (!list.hidden && e.target instanceof Node && !group.contains(e.target))
        close(); });
    // WebKit can move focus to <main> between mousedown and click, dismissing the
    // chooser before the pointer is released. Keep focus on the intended control.
    group.addEventListener("mousedown", event => {
        if (list.hidden || event.button !== 0 || !(event.target instanceof Element))
            return;
        const control = event.target.closest("button:enabled,a[href]");
        if (!control || !group.contains(control))
            return;
        event.preventDefault();
        control.focus({ preventScroll: true });
    });
    group.addEventListener("keydown", event => {
        if (event.key === "Escape" && !list.hidden) {
            event.preventDefault();
            event.stopPropagation();
            close(true);
            return;
        }
        if (event.key === "ArrowUp" || event.key === "ArrowDown" || event.key === "Home" || event.key === "End") {
            event.preventDefault();
            if (list.hidden)
                return open();
            const available = buttons.filter(b => !b.hidden && !b.disabled);
            const n = available.length, at = available.findIndex(b => b === document.activeElement);
            const next = event.key === "Home" ? 0 : event.key === "End" ? n - 1 : (at + (event.key === "ArrowDown" ? 1 : n - 1)) % n;
            available[next]?.focus();
        }
    });
    function render(who, copy, setup, pid) {
        const es = lang() === "es";
        const key = [who, copy, es, pid, setup].join("/");
        if (last === key)
            return;
        close();
        last = key;
        project = pid;
        limited = copy;
        footer.replaceChildren(el("a", { href: "#/cuentas/" + pid, text: es ? "Mis cuentas" : "My accounts" }), el("a", { href: "#/crear", text: es ? "Plantillas sin cuenta" : "Templates · no account" }));
        const label = name(who);
        trigger.replaceChildren(glyph(who), el("span", { text: setup ? (es ? "Elegir mi IA" : "Choose my AI") : who === "agy" ? "Gemini" : who === "grok" ? "Grok" : who === "claude" ? "Claude" : label }), iconSpan("chevron"));
        trigger.title = setup ? (es ? "Elegir mi IA" : "Choose my AI") : es ? "Elegir agente · " + label : "Choose agent · " + label;
        trigger.setAttribute("aria-label", trigger.title);
        for (const id of choices) {
            const option = byId("proj-agent-" + id, HTMLButtonElement);
            option.hidden = copy && id !== "freevibe" && id !== "codex" && id !== "claude";
            option.setAttribute("aria-pressed", String(!setup && who === id));
            option.replaceChildren(glyph(id), el("span", {}, [el("span", { className: "choice-name" }, [el("strong", { text: id === "freevibe" ? (es ? "Elegir modelo" : "Choose model") : name(id) }), id === "freevibe" ? null : el("span", { className: "choice-state" })]), el("small", { text: providers[id][es ? 0 : 1] })]), iconSpan("check"));
        }
    }
    return { render, open, close, access: (id) => states.get(id) };
}
/** One route per account control. On phones the usage shortcut follows the current project into its header. */
export function initUsageAccess() {
    const compact = matchMedia("(max-width:899px)");
    const usage = byId("proj-agent-usage", HTMLAnchorElement);
    const update = () => {
        const project = !byId("page-project", HTMLElement).hidden;
        const parent = byId(compact.matches && project ? "phone-usage" : "nav-usage", HTMLElement);
        if (usage.parentElement !== parent)
            parent.append(usage);
        if (!project) {
            usage.href = "#/uso";
            byId("proj-direct", HTMLAnchorElement).href = "#/cuentas";
        }
    };
    compact.addEventListener("change", update);
    new MutationObserver(update).observe(byId("page-project", HTMLElement), { attributes: true, attributeFilter: ["hidden"] });
    update();
}
