/** Copy buttons: "Copiado" feedback on the button and a polite announcement for screen readers. */
import { announce, closestFrom, el, setIcon } from "../dom.js";
import { t } from "../i18n.js";
const COPIED_MS = 1600;
/** The clipboard API, or the selection fallback where it is missing or refused. */
export async function copyText(text) {
    try {
        if (window.isSecureContext) {
            await navigator.clipboard.writeText(text);
            return true;
        }
    }
    catch {
        // Fall through to the legacy path.
    }
    const area = el("textarea", { readonly: true, "aria-hidden": "true", className: "sr-only" });
    area.value = text;
    document.body.append(area);
    area.select();
    let ok;
    try {
        ok = document.execCommand("copy");
    }
    catch {
        ok = false;
    }
    area.remove();
    return ok;
}
export async function copyWithFeedback(button, text, what) {
    const ok = await copyText(text);
    button.textContent = ok ? t("copied") : t("copy");
    announce("copy-status", ok ? t("copiedA11y", { what }) : t("copyFailed"));
    window.setTimeout(() => {
        button.textContent = t("copy");
    }, COPIED_MS);
}
export async function copyWithIcon(button, text) {
    const ok = await copyText(text);
    const span = button.querySelector(".ic");
    if (ok)
        setIcon(span, "check");
    announce("copy-status", ok ? t("copiedA11y", { what: t("answerLabel") }) : t("copyFailed"));
    window.setTimeout(() => setIcon(span, "copy"), COPIED_MS);
}
/** `data-copy-text` buttons (commands) and the copy button of every code block. */
export function initCopyButtons() {
    document.addEventListener("click", (event) => {
        const command = closestFrom(event.target, "[data-copy-text]");
        if (command) {
            void copyWithFeedback(command, command.dataset.copyText ?? "", t("commandLabel"));
            return;
        }
        const code = closestFrom(event.target, "[data-copy-code]");
        if (code) {
            const pre = code.closest(".codeblock")?.querySelector("pre");
            void copyWithFeedback(code, pre?.textContent ?? "", t("codeLabel"));
        }
    });
}
