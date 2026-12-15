/**
 * Shows the page for `location.hash` (§5.1). Old dashboard hashes are replaced by their new homes. A route
 * load only names the page and never changes state (F14). Pages that need `freevibe web` show the
 * re-entry screen in place, keeping the hash, so signing in lands where the user was going.
 */
import { inviteAfterUse } from "./star.js";
import { selectAccount, showAccounts } from "./direct/page.js";
import { showUsage } from "./direct/panel.js";
import { leaveCreator, showCreator } from "./create/creator.js";
import { hasAppSession, onSessionLost } from "./api.js";
import { byId, closestFrom } from "./dom.js";
import { showTeam } from "./project/team.js";
import { guardLab } from "./project/guard-lab.js";
import { startWatchingFolder } from "./project/picker.js";
import { lang, onLangChange, renderDocTitle, setDocTitlePart, t } from "./i18n.js";
import { hubCardHoldsFocus, startHub, stopHub } from "./project/hub.js";
import { leaveProject, showProject } from "./project/page.js";
import { leaveArena, showArena } from "./arena/page.js";
import { onHeader } from "./project/page-state.js";
import { launchCode, parseHash } from "./route-parse.js";
import { refreshIdlePanes } from "./views/compare-panes.js";
import { dockComposer, focusComposer } from "./views/composer.js";
import { renderEntry } from "./views/entry.js";
import { closeModelMenu } from "./views/models.js";
import { isCanonicalOrigin, isForeignOrigin, needsEntry } from "./views/session.js";
import { isBuiltSettings, showSettings } from "./views/settings.js";
import { closeDrawer } from "./views/shell.js";
const TITLES = {
    home: "navHome",
    chat: "navQuickChat",
    comparar: "navCompareModels",
    proveedores: "navProviders",
    ajustes: "navSettings",
    entrar: "entryShort",
    project: "projects",
    bienvenida: "welcomeTitle",
    arena: "navArena",
    crear: "createApp",
    uso: "usagePanel",
    cuentas: "myAccounts",
    guardian: "guardName",
    equipo: "guardTeam",
};
/** S8: pages that load their data when shown (Proveedores, onboarding). */
const pageListeners = [];
export function onPageShown(listener) {
    pageListeners.push(listener);
}
let currentPage = "home";
let signInWithCode = () => Promise.resolve();
let currentRoute = { name: "home" };
/** The page a route shows. */
function pageOf(route) {
    if (isForeignOrigin())
        return "chat";
    if (route.name !== "entrar" && needsEntry())
        return "entrar";
    return route.name;
}
function headingOf(page, route) {
    if (page === "ajustes" && route.name === "ajustes")
        return showSettings(route.page);
    if (page === "project")
        return byId("proj-h1", HTMLElement);
    return document.querySelector(`[data-page="${page}"] h1`);
}
/** The project features need an app session (§2.2): the hub stream, the picker, [Abrir carpeta…]. */
function syncSessionParts() {
    const session = hasAppSession() && !isForeignOrigin();
    byId("picker", HTMLElement).hidden = !session;
    for (const node of document.querySelectorAll("[data-direct-entry]"))
        node.hidden = !session;
    const teamLink = document.querySelector('a[data-route="equipo"]');
    if (teamLink?.parentElement)
        teamLink.parentElement.hidden = !session;
    byId("open-folder", HTMLElement).hidden = !session;
    byId("quick-open", HTMLElement).hidden = !session;
    if (session)
        startHub();
    else
        stopHub();
}
/** The page's own name (a2#9): a project is named by its folder, as its h1 shows it; the rest by their title. */
function pageTitle() {
    const project = currentPage === "project" ? byId("proj-h1", HTMLElement).textContent.trim() : "";
    return project !== "" ? project : t(TITLES[currentPage]);
}
/** The top bar and the browser tab say the same thing. */
function renderTitles() {
    byId("top-title", HTMLElement).textContent = pageTitle();
    renderDocTitle();
}
function creatorPage() {
    const host = byId("crear", HTMLElement);
    if (currentPage === "crear")
        showCreator(host, lang(), inviteAfterUse);
    else if (host.firstChild)
        leaveCreator(host);
}
function showGuardian() {
    const host = byId("guardian", HTMLElement);
    if (currentPage !== "guardian") {
        if (host.firstChild)
            host.replaceChildren();
        return;
    }
    if (host.firstChild && host.lang === lang())
        return;
    host.lang = lang();
    host.replaceChildren(guardLab(lang(), hasAppSession() ? (writer) => {
        window.location.hash = "#/";
        startWatchingFolder(writer);
    } : undefined, host));
}
function show(route, moveFocus) {
    currentRoute = route;
    const page = pageOf(route);
    currentPage = page;
    syncSessionParts();
    showGuardian();
    creatorPage();
    showTeam(page === "equipo");
    showUsage(page === "uso", selectAccount, route.name === "uso" ? route.pid : undefined);
    showAccounts(page === "cuentas", route.name === "cuentas" ? route.pid : undefined);
    if (page === "project" && route.name === "project")
        showProject(route);
    else
        leaveProject();
    if (page === "arena" && route.name === "arena") {
        if (route.runId)
            showArena({ view: "run", runId: route.runId, blind: route.blind });
        else if (route.history)
            showArena({ view: "history" });
        else
            showArena({ view: "new", code: route.code });
    }
    else
        leaveArena();
    for (const node of document.querySelectorAll("[data-page]"))
        node.hidden = node.dataset.page !== page;
    if (page === "comparar" || page === "proveedores")
        byId("nav-more", HTMLDetailsElement).open = true;
    for (const link of document.querySelectorAll(".nav a[data-route]")) {
        if (link.dataset.route === page)
            link.setAttribute("aria-current", "page");
        else
            link.removeAttribute("aria-current");
    }
    const isChat = page === "chat";
    byId("model-wrap", HTMLElement).hidden = !isChat;
    byId("top-title", HTMLElement).hidden = isChat;
    renderTitles();
    closeModelMenu(false);
    // One composer, docked in whichever page sends prompts.
    if (page === "comparar") {
        dockComposer("compare");
        refreshIdlePanes();
    }
    else if (isChat)
        dockComposer("chat");
    if (page === "entrar")
        renderEntry();
    for (const listener of pageListeners)
        listener(page);
    const heading = headingOf(page, route);
    closeDrawer(false);
    // The hub card shows on every page: a question it holds focus for keeps it (polish F2, a first run's redirect).
    if (!moveFocus || hubCardHoldsFocus())
        return;
    if (isChat || page === "comparar")
        focusComposer();
    else
        heading?.focus();
}
/** Applies `location.hash`, replacing old or non-canonical spellings without a history entry. */
export function route(moveFocus) {
    // A launch code arriving in an open page (SC-1): out of the address bar first, then exchanged.
    const code = isCanonicalOrigin() ? launchCode(window.location.hash) : undefined;
    if (code !== undefined) {
        window.history.replaceState(null, "", "/#/");
        void signInWithCode(code).then(() => route(false));
        return;
    }
    const parsed = parseHash(window.location.hash);
    let next = parsed.route;
    let redirect = parsed.redirect;
    if (next.name === "ajustes" && !isBuiltSettings(next.page)) {
        next = { name: "ajustes", page: "general" };
        redirect = "#/ajustes/general";
    }
    if (isForeignOrigin() && next.name !== "chat")
        redirect = "#/chat";
    if (redirect !== undefined)
        window.history.replaceState(null, "", redirect);
    show(next, moveFocus);
}
/** Focus sits on nothing, or on an element the page just hid (a pane swapped out). */
function focusLost() {
    const active = document.activeElement;
    return active === null || active === document.body || active.closest("[hidden]") !== null;
}
/**
 * Shows the current route again (the session changed). Focus stays where it is, unless the change swapped
 * the page and left focus on nothing: after "Cerrar sesión del panel" the re-entry screen replaces
 * Sistema, so its heading takes focus instead of <body> (S4-R2-07). A page that stays keeps its focus, even
 * on <body> (no composer focus, and no phone keyboard, from a session lost in the background).
 */
export function rerender() {
    const before = currentPage;
    show(currentRoute, false);
    if (currentPage === before || !focusLost())
        return;
    if (currentPage === "chat" || currentPage === "comparar")
        focusComposer();
    else
        headingOf(currentPage, currentRoute)?.focus();
}
/**
 * After the `--code` field signs in (S4-R3-01): the page the user was going to, with focus on it. Only
 * #/entrar itself becomes #/ (its hashchange shows home); any other hash, #/ included, fires no
 * hashchange, so the route is shown here.
 */
export function showSignedIn() {
    if (currentRoute.name === "entrar") {
        window.location.hash = "#/";
        return;
    }
    show(currentRoute, true);
}
export function initRouter(onLaunchCode) {
    signInWithCode = onLaunchCode;
    window.addEventListener("hashchange", () => route(true));
    byId("nav", HTMLElement).addEventListener("click", (event) => {
        const link = closestFrom(event.target, "a[data-route]");
        if (!link || link.dataset.route !== currentPage || ((currentRoute.name === "cuentas" || currentRoute.name === "uso") && currentRoute.pid))
            return;
        // Same page: no hashchange fires, so close the drawer and move focus here.
        event.preventDefault();
        show(currentRoute, true);
    });
    byId("skip", HTMLElement).addEventListener("click", (event) => {
        // The fragment would be read as a page name; move focus without touching the hash.
        event.preventDefault();
        if (currentPage === "chat" || currentPage === "comparar")
            focusComposer();
        else
            headingOf(currentPage, currentRoute)?.focus();
    });
    onLangChange(renderTitles);
    onLangChange(showGuardian);
    onLangChange(creatorPage);
    onLangChange(() => { if (currentPage === "uso" && currentRoute.name === "uso")
        showUsage(true, selectAccount, currentRoute.pid); });
    onLangChange(() => { if (currentPage === "cuentas" && currentRoute.name === "cuentas")
        showAccounts(true, currentRoute.pid); });
    onSessionLost(() => {
        leaveCreator(byId("crear", HTMLElement), true);
        byId("guardian", HTMLElement).replaceChildren();
    });
    onHeader(renderTitles);
    setDocTitlePart(pageTitle);
}
