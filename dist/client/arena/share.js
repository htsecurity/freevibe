import { el } from "../dom.js";
import { t } from "../i18n.js";
import { copyText } from "../views/clipboard.js";
import { printCard } from "./art.js";
import { challengeByCode } from "./deck.js";
export function option(index) {
    return String.fromCharCode(65 + index);
}
/** Deliberately narrow input. No arbitrary prompt, model ID, URL, path, cost or run identifier. */
export function shareTools(index, count, code) {
    const o = option(index);
    const known = code && challengeByCode(code, "en");
    const heading = t("arGeneric");
    const id = known ? known.code : "";
    const text = [t("arShare", { o, n: count }), id ? "freevibe challenge " + id : "", "https://github.com/htsecurity/freevibe"].filter(Boolean).join("\n");
    const status = el("span", { className: "ar-muted", role: "status" });
    const save = el("button", { className: "btn", type: "button", text: t("arSavePoster") });
    const copy = el("button", { className: "btn", type: "button", text: t("arShareCopy") });
    copy.addEventListener("click", () => void copyText(text).then((ok) => { status.textContent = t(ok ? "copied" : "copyFailed"); }));
    save.addEventListener("click", () => {
        try {
            const card = el("canvas");
            printCard(card, index, heading, t("arShareTitle") + "  " + o, t("arShareSub", { n: count }), id || "A / B");
            const link = el("a", { download: "freevibe-" + (id || "arena") + "-" + o + ".png", href: card.toDataURL("image/png") });
            link.click();
        }
        catch {
            status.textContent = t("arPhotoError");
        }
    });
    return el("div", { className: "duel-share" }, [
        el("div", { className: "ar-actions" }, [save, copy, status]),
        el("p", { className: "ar-muted", text: t("arCardPrivacy") }),
    ]);
}
