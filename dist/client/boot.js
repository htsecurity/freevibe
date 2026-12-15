/**
 * The page's entry point (§2.2, §5, SC-1, D29). Order matters:
 *  1. On a loopback origin other than the canonical one, move there (fragment kept), unless this origin
 *     holds Chat rápido history; then stay on Chat rápido with a banner (read-only without the token).
 *  2. A `#k=<code>` fragment leaves the address bar before anything else runs, then is exchanged.
 *  3. The `?l=` launch query is dropped from the address bar (the server already purged the cache), after
 *     its `lang=` (`freevibe web --lang`) is kept for this tab.
 *  4. Language, views, router, status polling.
 */
import { initSwitcher } from "./project/switcher.js";
import { exchangeCode, hasAppSession, onSessionLost, planeGet } from "./api.js";
import { CHATS_KEY, parseChats } from "./chat-store.js";
import { byId, hydrateIcons } from "./dom.js";
import { checks } from "./envelope.js";
import { appOrigin, forgetGatewayToken } from "./gateway.js";
import { adoptServerLang, applyStaticText, initLang, noteLaunchLang, onLangChange } from "./i18n.js";
import { initHub } from "./project/hub.js";
import { expectLaunch } from "./project/open.js";
import { initProjectPage } from "./project/page.js";
import { initPicker } from "./project/picker.js";
import { launchCode } from "./route-parse.js";
import { initInvitation } from "./star.js";
import { initPortable } from "./portable.js";
import { initRouter, onPageShown, rerender, route, showSignedIn } from "./router.js";
import { hasAdmin, setAdminAvailable, whenAdmin } from "./admin-state.js";
import { initHelp } from "./views/help.js";
import { initOnboarding, maybeStartOnboarding, placeSpanishOffer, showOnboarding } from "./views/onboarding.js";
import { loadProviderRows } from "./views/providers-admin.js";
import { refreshStatus, startPolling } from "./status.js";
import { storageGet } from "./storage.js";
import { initConversationView, readConversationView } from "./project/conversation-view.js";
import { initTheme } from "./theme.js";
import { initCopyButtons } from "./views/clipboard.js";
import { initCompare } from "./views/compare-panes.js";
import { initArena } from "./arena/page.js";
import { initComposer } from "./views/composer.js";
import { hideKey, initConnect } from "./views/connect.js";
import { startTicking } from "./views/countdown.js";
import { initEntry, withOriginLink } from "./views/entry.js";
import { initHeader } from "./views/header.js";
import { initModels } from "./views/models.js";
import { initProviders } from "./views/providers.js";
import { renderConversation } from "./views/chat.js";
import { initRecents } from "./views/recents.js";
import { initRoutes } from "./views/routes.js";
import { canChat, isForeignOrigin, noteLoss } from "./views/session.js";
import { initSettings } from "./views/settings.js";
import { initGuide } from "./project/guide.js";
import { closeDrawer, initShell } from "./views/shell.js";
import { focusComposer } from "./views/composer.js";
/** Step 1 (D29). Returns false when the page is leaving for the canonical origin. */
function settleOrigin() {
    const canonical = appOrigin();
    if (canonical === undefined || canonical === window.location.origin)
        return true;
    if (parseChats(storageGet(CHATS_KEY)).length > 0)
        return true;
    window.location.replace(`${canonical}/${window.location.hash}`);
    return false;
}
/** Steps 2 and 3: the code, if any, with the address bar already clean. */
function takeLaunchCode() {
    const code = launchCode(window.location.hash);
    if (code !== undefined)
        window.history.replaceState(null, "", "/#/");
    else if (window.location.search !== "" || window.location.pathname !== "/")
        window.history.replaceState(null, "", `/${window.location.hash}`);
    return code;
}
function renderOriginBanner() {
    const canonical = appOrigin();
    const banner = byId("origin-banner", HTMLElement);
    if (canonical === undefined || !isForeignOrigin())
        return;
    const writable = canChat();
    banner.hidden = false;
    banner.replaceChildren(...withOriginLink(writable ? "originChats" : "originReadOnly", canonical));
    if (writable)
        return;
    byId("prompt", HTMLTextAreaElement).disabled = true;
    byId("send", HTMLButtonElement).disabled = true;
    byId("chips", HTMLElement).hidden = true;
}
async function signIn(code) {
    const result = await exchangeCode(code);
    if (result.ok) {
        if (result.data.opensFolder)
            expectLaunch(result.data.launchChain);
        noteLoss(undefined);
        forgetGatewayToken();
        void refreshStatus();
        // S8: the new session may reach the admin routes; ask /meta before the page is shown again.
        await followServerLang();
        return;
    }
    window.history.replaceState(null, "", "/#/entrar");
    noteLoss("expired");
}
/** S8: the pasted code signed in: ask /meta (admin routes, language), show the page, then onboarding. */
async function afterCodeSignIn() {
    await followServerLang();
    showSignedIn();
    if (hasAdmin())
        await maybeStartOnboarding();
}
async function followServerLang() {
    if (!hasAppSession())
        return setAdminAvailable(false);
    const meta = await planeGet("/app/api/meta", checks.meta);
    setAdminAvailable(meta.ok && meta.data.admin && !isForeignOrigin());
    if (meta.ok)
        adoptServerLang(meta.data.lang);
    if (hasAdmin())
        await readConversationView();
}
/** [Abrir carpeta…] in the sidebar: the picker on the home page. */
function initOpenFolder() {
    const organize = () => {
        if (document.documentElement.dataset.desktop !== "true")
            return;
        const chat = byId("new-chat", HTMLButtonElement);
        const open = byId("open-folder", HTMLButtonElement);
        const projects = byId("projects-title", HTMLElement).parentElement;
        const tools = byId("tools-title", HTMLElement).parentElement;
        if (tools && projects)
            tools.before(projects);
        chat.before(open);
        open.classList.replace("side-open", "side-new");
        chat.classList.remove("side-new");
        const quick = document.querySelector(".side [data-route=chat]");
        quick?.parentElement?.classList.add("quick-chat-row");
        quick?.after(chat);
    };
    if (document.readyState === "loading")
        document.addEventListener("DOMContentLoaded", organize, { once: true });
    else if (document.documentElement.dataset.desktop === "true")
        organize();
    else
        window.addEventListener("DOMContentLoaded", organize, { once: true });
    byId("open-folder", HTMLButtonElement).addEventListener("click", () => {
        closeDrawer(false);
        if (window.location.hash !== "#/")
            window.location.hash = "#/";
        requestAnimationFrame(() => {
            const pick = byId("pick-choose", HTMLButtonElement);
            pick.focus();
            if (document.documentElement.dataset.desktop === "true" && !pick.disabled)
                pick.click();
        });
    });
}
function initViews() {
    initShell();
    initCopyButtons();
    initHeader();
    initModels();
    initCompare();
    initArena();
    initComposer();
    initRecents(() => {
        closeDrawer(false);
        if (window.location.hash !== "#/chat")
            window.location.hash = "#/chat";
        else
            focusComposer();
    });
    initProviders();
    initRoutes();
    initConnect();
    initSettings();
    initEntry(() => void afterCodeSignIn());
    initHub();
    initPicker();
    initProjectPage();
    initSwitcher();
    initOpenFolder();
    initGuide();
    initRouter(signIn);
    initAdminViews();
}
/** S8: onboarding, Ayuda, and the pages that load when shown. */
function initAdminViews() {
    initOnboarding();
    initHelp();
    onPageShown((page) => {
        placeSpanishOffer(page);
        void whenAdmin().then((available) => {
            if (!available)
                return;
            if (page === "proveedores")
                void loadProviderRows();
            if (page === "bienvenida")
                void showOnboarding();
        });
    });
}
async function boot() {
    // S8-R2-03: the saved Tema first, so nothing is drawn in the other scheme (no inline script: SC-7 CSP).
    initTheme();
    initConversationView();
    hydrateIcons();
    if (!settleOrigin())
        return;
    if (!isForeignOrigin())
        noteLaunchLang(window.location.search);
    const code = isForeignOrigin() ? undefined : takeLaunchCode();
    initLang();
    applyStaticText();
    initInvitation();
    initPortable();
    initViews();
    if (code !== undefined)
        await signIn(code);
    onSessionLost((reason) => {
        noteLoss(reason);
        forgetGatewayToken();
        hideKey();
        rerender();
        void refreshStatus();
    });
    onLangChange(renderOriginBanner);
    renderOriginBanner();
    renderConversation();
    route(false);
    delete byId("app", HTMLElement).dataset.booting;
    startTicking();
    startPolling();
    await followServerLang();
    if (hasAdmin())
        await maybeStartOnboarding();
}
void boot();
