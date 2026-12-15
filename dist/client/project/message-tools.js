import { el, iconSpan } from "../dom.js";
import { lang, t } from "../i18n.js";
export function quoteButton() {
    const quote = el("button", { type: "button", className: "ai-quote",
        title: lang() === "es" ? "Citar el fragmento seleccionado o la respuesta completa" : "Quote the selection or the full reply" }, [iconSpan("quote"), el("span", { dataset: { i18n: "quoteAnswer" }, text: t("quoteAnswer") })]);
    // A mouse click would otherwise collapse a selection before it could be quoted.
    quote.addEventListener("mousedown", event => event.preventDefault());
    return quote;
}
export function messageContent(body, n, k) {
    const es = lang() === "es";
    const label = [n ? n + " " + (es ? n === 1 ? "imagen" : "imágenes" : n === 1 ? "image" : "images") : "",
        k ? k + " " + (es ? k === 1 ? "bloque" : "bloques" : k === 1 ? "block" : "blocks") : ""].filter(Boolean).join(" · ");
    const text = label && /^\[(?:Imagen adjunta|Texto adjunto|Attached image|Attached text)\]$/u.test(body) ? "" : body;
    const receipt = label ? el("small", { className: "sent-media" }, [iconSpan("paperclip"), label]) : null;
    return { text, receipt };
}
