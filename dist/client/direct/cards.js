import { el } from "../dom.js";
import { lang } from "../i18n.js";
import { advice, boundaryNote, partner } from "../guardian/protocol.js";
import { renderRich } from "../md.js";
import { action, tr } from "../project/pair-ui.js";
import { agentName } from "../project/pair-demo.js";
import { revealDiffText, revealText } from "../project/reveal.js";
import { copyText } from "../views/clipboard.js";
import { installer } from "./install-client.js";
export const name = (who) => who === "codex" ? "ChatGPT" : "Claude";
export const note = (text) => el("p", { className: "da-note", text });
export const link = (text, href) => el("a", { text, href, className: "da-link" });
export const row = (...children) => el("div", { className: "da-row" }, children);
export const copy = (value, title = tr("Copiar", "Copy")) => {
    const b = action(title, () => void copyText(value).then(ok => {
        b.textContent = ok ? tr("Copiado", "Copied") : tr("Selecciona el texto y cópialo", "Select and copy the text");
    }));
    return b;
};
export function details(label, text, open = false, patch = false) {
    const area = el("pre", { tabindex: "0", text: text.split("\n").map(patch ? revealDiffText : revealText).join("\n") });
    return el("details", { className: "da-detail", open }, [el("summary", { text: label }), area]);
}
export { badge } from "./badge.js";
export function instructions(who, value, connect, refresh) {
    const codex = who === "codex";
    const agent = agentName(who);
    const title = name(who);
    const command = codex ? "codex login" : "claude auth login --claudeai";
    const instructions = el("section", { className: "da-guide" });
    if (value === "disabled") {
        instructions.append(el("h2", { text: tr("Las herramientas están desactivadas", "Tools are disabled") }), note(tr("Para usar los programas de este ordenador, activa los comandos web en Ajustes › Agente.", "Enable web commands in Settings › Agent to use the programs on this computer.")), link(tr("Revisar ajustes", "Review settings"), "#/ajustes/agente"));
        return instructions;
    }
    const install = value === "missing";
    const api = value === "api";
    instructions.append(el("h2", { text: install ? tr("Instala ", "Install ") + agent : api ? tr("Esa sesión podría cobrar por uso", "That session may bill by usage") :
            tr("Entra con ", "Sign in with ") + title }));
    if (install)
        instructions.append(note(tr("Usa el instalador oficial de ", "Use the official installer for ") + agent +
            tr(" en este ordenador. Después, vuelve y comprueba la conexión.", " on this computer. Come back here and check the connection.")));
    else if (api)
        instructions.append(note(tr("Freevibe ha bloqueado el envío. Elige la sesión del plan en ", "Freevibe blocked the request. Select your plan’s login in ") + agent +
            tr(" si quieres usarla aquí. Tu configuración actual sigue intacta.", " if you want to use it here. Your current configuration is unchanged.")));
    else if (value === "unknown")
        instructions.append(note(tr("El programa no confirma cómo se factura. Actualízalo, comprueba la sesión y vuelve a intentarlo.", "The tool could not confirm billing. Update it, check your sign-in and retry.")));
    else
        instructions.append(note(tr("Se abrirá el acceso oficial de ", "This opens the official sign-in for ") + title +
            tr(" en tu navegador. No pegues contraseñas ni claves en Freevibe.", " in your browser. Never paste passwords or keys into Freevibe.")));
    const buttons = row();
    if (value === "signed-out") {
        const sign = action(tr("Iniciar sesión con ", "Sign in with ") + title, connect, true);
        sign.id = "da-login";
        buttons.append(sign);
    }
    const local = install ? installer(who, refresh) : undefined;
    if (local)
        instructions.append(local);
    if (install || value === "unknown") {
        const guide = link(tr("Guía oficial de ", "Official guide for ") + agent, codex ? "https://developers.openai.com/codex/cli/" : "https://code.claude.com/docs/en/setup");
        guide.target = "_blank";
        guide.rel = "noopener noreferrer";
        buttons.append(guide);
    }
    buttons.append(action(tr("Ya he iniciado sesión", "I’ve signed in"), refresh));
    instructions.append(buttons);
    const help = el("details", { className: "da-help", open: api }, [
        el("summary", { text: tr("Conectar desde la terminal", "Connect in Terminal") }),
        note(tr("Ejecuta este comando en la terminal y elige ", "Run this in your terminal and choose ") + title + "."),
        row(el("code", { text: command }), copy(command, tr("Copiar comando", "Copy command"))),
        note(tr("Vuelve a Freevibe y pulsa «Comprobar». Las instalaciones personalizadas pueden no detectarse.", "Come back to Freevibe and select Check. Custom installations may not be detected.")),
    ]);
    instructions.append(help);
    return instructions;
}
function download(file, content) {
    const blob = new Blob([content], { type: "application/octet-stream" });
    const url = URL.createObjectURL(blob);
    const a = el("a", { href: url, download: file });
    document.body.append(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
function artifactCard(a) {
    const card = el("div", { className: "da-result" });
    const n = a.report.findings.length;
    card.append(el("strong", { text: tr("Guardián · ", "Guardian · ") + (n ? String(n) + tr(" avisos", " alerts") : tr("Sin avisos en la muestra", "No flags in the sample")) }), note((a.report.partial ? tr("Revisión parcial. ", "Partial review. ") : "") +
        tr("Comprobación de texto. Revisa el código antes de abrirlo. No se ha ejecutado ni se ha tocado el original.", "Text checks only. Inspect the code before opening it. Nothing ran or changed your original.")));
    for (const finding of a.report.findings.slice(0, 8)) {
        card.append(el("p", { className: "da-warning", text: (finding.line ? tr("Línea ", "Line ") + finding.line + " · " : "") + advice[finding.rule][lang()] +
                (finding.proof ? " " + boundaryNote(finding.proof, lang()) : "") }));
    }
    if (a.patch)
        card.append(details(tr("Ver cambios", "See changes"), a.patch, true, true));
    card.append(details(revealText(a.file), a.contents));
    const filename = a.file.split("/").at(-1) ?? "archivo.txt";
    const buttons = row(action(a.patch ? tr("Descargar copia", "Download copy") : tr("Descargar HTML", "Download HTML"), () => download(filename, a.contents), true), copy(a.contents, tr("Copiar código", "Copy code")));
    const patch = a.patch;
    if (patch)
        buttons.append(action(tr("Guardar parche", "Save patch"), () => download(filename + ".patch", patch)));
    card.append(buttons);
    return card;
}
export function message(who, turn, hand) {
    const q = el("div", { className: "da-question", text: turn.question });
    const reply = el("div", { className: "da-reply" });
    const r = turn.answer;
    reply.append(el("strong", { text: agentName(who) }));
    if (turn.file)
        q.prepend(el("small", { text: revealText(turn.file) }));
    if (r.unusable)
        reply.append(note(tr("El formato no permite descargar un archivo fiable. Puedes revisar el texto recibido.", "The format did not produce a reliable download. You can inspect the response text.")), details(tr("Respuesta", "Reply"), r.text));
    else if (!r.artifact || r.artifact.patch) {
        const body = el("div", { className: "rich da-text" });
        renderRich(body, r.text);
        reply.append(body);
    }
    if (r.artifact)
        reply.append(artifactCard(r.artifact));
    const buttons = row();
    const data = r.artifact?.patch ?? r.artifact?.contents ?? r.text;
    if (!r.artifact)
        buttons.append(copy(r.text));
    if (data.length <= 32_000)
        buttons.append(action(tr("Pedir revisión a ", "Ask for a review from ") + agentName(partner(who)), () => hand(data)));
    reply.append(buttons);
    if (turn.stats) {
        const s = turn.stats;
        reply.append(el("small", { className: "da-note", text: tr("Tokens informados por la herramienta · Entrada ", "Tokens reported by the tool · Input ") + s.input +
                tr(" · Salida ", " · Output ") + s.output + (s.cached ? tr(" · En caché ", " · Cached ") + s.cached : "") }));
    }
    return el("article", { className: "da-turn" }, [q, reply]);
}
