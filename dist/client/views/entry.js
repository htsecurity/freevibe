/**
 * Entrar, the re-entry screen (§5.5, SC-1, F6): the `freevibe web` instruction, and the `--code` field on
 * the canonical origin only. Any other origin links to the canonical one instead.
 */
import { byId, el } from "../dom.js";
import { exchangeCode } from "../api.js";
import { appOrigin, forgetGatewayToken } from "../gateway.js";
import { localized, onLangChange, t } from "../i18n.js";
import { validAppToken } from "../envelope.js";
import { refreshStatus } from "../status.js";
import { expectLaunch } from "../project/open.js";
import { isCanonicalOrigin, lastSessionLoss, noteLoss } from "./session.js";
const MARK = "\u0001";
let onSignedIn = () => undefined;
/** `key`'s text with its `{origin}` turned into a link to the canonical origin. */
export function withOriginLink(key, origin) {
    const [before = "", after = ""] = t(key, { origin: MARK }).split(MARK);
    return [before, el("a", { href: `${origin}/#/entrar`, text: origin }), after];
}
function whyKey() {
    if (appOrigin() === undefined)
        return "entryNoPanel";
    const loss = lastSessionLoss();
    if (loss === "expired")
        return "entryExpired";
    if (loss === "ended")
        return "entryEnded";
    if (loss === "logout")
        return "entryLoggedOut";
    return undefined;
}
export function renderEntry() {
    const why = byId("entry-why", HTMLElement);
    const key = whyKey();
    why.hidden = key === undefined;
    why.textContent = key === undefined ? "" : t(key);
    const origin = appOrigin();
    const canonical = origin !== undefined && isCanonicalOrigin();
    byId("entry-code", HTMLElement).hidden = !canonical;
    const other = byId("entry-other", HTMLElement);
    other.hidden = origin === undefined || canonical;
    other.replaceChildren(...(origin !== undefined && !canonical ? withOriginLink("entryOther", origin) : []));
}
/**
 * The message is an alert, heard once; the field also points at it (a2#11) so it is read again when the
 * user comes back to the field, until they type or the code is accepted.
 */
function showCodeError(text) {
    const error = byId("code-error", HTMLElement);
    const input = byId("code-input", HTMLInputElement);
    error.hidden = text === "";
    error.textContent = text;
    if (text === "") {
        input.removeAttribute("aria-invalid");
        input.removeAttribute("aria-describedby");
        return;
    }
    input.setAttribute("aria-invalid", "true");
    input.setAttribute("aria-describedby", "code-error");
}
async function submitCode() {
    const input = byId("code-input", HTMLInputElement);
    const button = byId("code-submit", HTMLButtonElement);
    const code = input.value.trim();
    if (code === "")
        return showCodeError(t("entryCodeEmpty"));
    // A launch code has the app token's shape (32 random bytes, base64url).
    if (validAppToken(code) === undefined)
        return showCodeError(t("entryBadCode"));
    button.disabled = true;
    showCodeError("");
    button.textContent = t("entryChecking");
    const result = await exchangeCode(code);
    button.disabled = false;
    button.textContent = t("entrySubmit");
    if (!result.ok)
        return showCodeError(result.message && result.status !== 401 ? localized(result.message) : t("entryBadCode"));
    input.value = "";
    // As boot.ts does for `#k=`: this tab follows the outcome of its own `freevibe web <folder> --code`;
    // a code minted without a folder opens nothing, so it expects nothing (S5-R2-05).
    if (result.data.opensFolder)
        expectLaunch(result.data.launchChain);
    noteLoss(undefined);
    forgetGatewayToken();
    void refreshStatus();
    onSignedIn();
}
/** `signedIn` shows the page after the code field signs in (the router's, kept out of this module). */
export function initEntry(signedIn) {
    onSignedIn = signedIn;
    byId("code-submit", HTMLButtonElement).addEventListener("click", () => void submitCode());
    byId("code-input", HTMLInputElement).addEventListener("input", () => showCodeError(""));
    byId("code-input", HTMLInputElement).addEventListener("keydown", (event) => {
        if (event.key === "Enter" && !event.isComposing) {
            event.preventDefault();
            void submitCode();
        }
    });
    onLangChange(renderEntry);
}
