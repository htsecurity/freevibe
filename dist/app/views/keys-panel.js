import { joinSafe, ui, uiFormat } from "../../lib/safe-text.js";
import { dotted, heading, indented, label, localized, stateText, unreachable } from "./format.js";
function sourceText(source) {
    switch (source) {
        case "env":
            return ui({ en: "from the environment", es: "del entorno" });
        case "file":
            return ui({ en: "~/.freevibe/keys.env", es: "~/.freevibe/keys.env" });
        case undefined:
            return undefined;
        default:
            return unreachable(source);
    }
}
function valueText(row, ctx) {
    if (row.masked !== undefined)
        return ctx.theme.style.green(label(row.masked, 40));
    return ctx.theme.style.dim(row.optional ? ui({ en: "not set (optional, works without)", es: "sin definir (opcional, funciona sin ella)" }) : ui({ en: "not set", es: "sin definir" }));
}
function rowOption(row, ctx) {
    return {
        label: joinSafe([ctx.theme.style.bold(label(row.provider)), ui({ en: "  ", es: "  " }), label(row.envName, 60)]),
        value: { kind: "details", provider: row.providerId },
        detail: dotted([valueText(row, ctx), sourceText(row.source), row.state ? stateText(row.state, ctx) : undefined]),
    };
}
export function keysPanelPrompt(rows, ctx) {
    const body = rows.length === 0 ? [ui({ en: "No provider in the catalog needs a key.", es: "Ningún proveedor del catálogo necesita clave." })] : [ui({ en: "Keys are stored in ~/.freevibe/keys.env (only you can read it).", es: "Las claves se guardan en ~/.freevibe/keys.env (solo tú puedes leerlo)." })];
    return {
        title: ui({ en: "Provider keys", es: "Claves de proveedores" }),
        body,
        options: rows.map((row) => rowOption(row, ctx)),
        initialIndex: 0,
        cancelValue: { kind: "close" },
        tone: "normal",
        extraKeys: { a: { kind: "add" }, x: { kind: "remove" } },
        hint: ui({ en: "Enter details · a add · x remove · Esc close", es: "Enter detalles · a añadir · x quitar · Esc cerrar" }),
    };
}
/** Enter on a row: what the provider gives, its limits and privacy, and where to sign up. */
export function keyDetailPrompt(provider) {
    const body = [
        localized(provider.summary),
        uiFormat({ en: "Limits: {l}", es: "Límites: {l}" }, { l: localized(provider.limits) }),
        uiFormat({ en: "Privacy: {p}", es: "Privacidad: {p}" }, { p: localized(provider.privacy.note) }),
        uiFormat({ en: "Sign up: {u}", es: "Registro: {u}" }, { u: label(provider.urls.signup, 200) }),
        uiFormat({ en: "Keys: {u}", es: "Claves: {u}" }, { u: label(provider.urls.keys, 200) }),
    ];
    return {
        title: label(provider.name),
        body,
        options: [
            { label: ui({ en: "Open the sign-up page", es: "Abrir la página de registro" }), value: "open" },
            { label: ui({ en: "Add the key now", es: "Añadir la clave ahora" }), value: "add" },
            { label: ui({ en: "Back", es: "Volver" }), value: "back" },
        ],
        initialIndex: 0,
        cancelValue: "back",
        tone: "normal",
        extraKeys: { o: "open" },
    };
}
/** Line-mode listing (and the text before a suspend): one line per key. */
export function keysPanelLines(rows, ctx) {
    return [
        ...heading(ui({ en: "Provider keys", es: "Claves de proveedores" }), ctx),
        ...rows.flatMap((row) => indented(dotted([joinSafe([label(row.provider), ui({ en: " ", es: " " }), label(row.envName, 60)]), valueText(row, ctx), sourceText(row.source)]), ctx)),
    ];
}
