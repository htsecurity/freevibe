/**
 * Ajustes › Modelos "Actualizar catálogo de modelos gratis" (web spec §2.6, P29, P100): asks
 * `confirm/catalog-update` on the server and draws its card here; after "Sí" the server has downloaded and
 * checked the catalog (the answer waits for it) and the page shows the versions or the reason it failed.
 */
import { planeGet, planePost } from "../api.js";
import { byId } from "../dom.js";
import { checks } from "../envelope.js";
import { localized, t } from "../i18n.js";
import { showInlineConsent } from "./inline-consent.js";
import { catalogOf } from "./settings-data.js";
function say(text, tone) {
    const node = byId("catalog-note", HTMLElement);
    node.textContent = text;
    if (tone === undefined)
        delete node.dataset.tone;
    else
        node.dataset.tone = tone;
}
async function showOutcome() {
    const result = await planeGet("/app/api/system/catalog-update", catalogOf);
    const last = result.ok ? result.data.last : undefined;
    if (last === undefined)
        return say(t("catalogFailed"), "error");
    if (!last.ok)
        return say(localized(last.reason), "error");
    const done = t("catalogDone", { from: last.previous ?? t("catalogNone"), to: last.next });
    say(last.active !== undefined && last.active !== last.next ? `${done} ${t("catalogNewer", { d: last.active })}` : done);
}
async function ask() {
    const button = byId("catalog-update", HTMLButtonElement);
    button.disabled = true;
    say("");
    const result = await planePost("/app/api/system/catalog-update", {}, checks.consent);
    if (!result.ok) {
        button.disabled = false;
        return say(t("catalogFailed"), "error");
    }
    showInlineConsent(byId("catalog-card", HTMLElement), "catalog-card-title", result.data, (value, ok) => {
        button.disabled = false;
        if (!ok)
            return say(t("catalogFailed"), "error");
        if (value === "yes")
            void showOutcome();
        else
            button.focus();
    });
}
export function initCatalog() {
    byId("catalog-update", HTMLButtonElement).addEventListener("click", () => void ask());
}
