import { announce, byId, el } from "./dom.js";
import { lang, t } from "./i18n.js";
import { inviteAfterUse } from "./star.js";
/** Only change the language constant. The same bytes ship to every project and account. */
export async function downloadPortable() {
    const button = byId("portable", HTMLButtonElement);
    if (button.getAttribute("aria-busy") === "true")
        return;
    const notice = byId("portable-error", HTMLElement);
    notice.hidden = true;
    button.setAttribute("aria-busy", "true");
    try {
        const { documentSource } = await import("./portable-file.js");
        if (!documentSource.startsWith('<!doctype html>\n<html lang="es"'))
            throw Error("Incomplete download");
        const html = lang() === "en" ? documentSource.replace('<html lang="es"', '<html lang="en"') : documentSource;
        const url = URL.createObjectURL(new Blob([html], { type: "text/html;charset=utf-8" }));
        const anchor = el("a", { href: url, download: "Freevibe.html" });
        document.body.append(anchor);
        try {
            anchor.click();
        }
        finally {
            anchor.remove();
            window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
        }
        announce("pg-status", t("portableStarted"));
        inviteAfterUse();
    }
    catch {
        notice.hidden = false;
    }
    finally {
        button.removeAttribute("aria-busy");
    }
}
export function initPortable() {
    byId("portable", HTMLButtonElement).addEventListener("click", () => void downloadPortable());
    byId("portable-dismiss", HTMLButtonElement).addEventListener("click", () => {
        byId("portable-error", HTMLElement).hidden = true;
        byId("main", HTMLElement).focus({ preventScroll: true });
    });
}
