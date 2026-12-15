/** Connect a local client without selecting a broken route or consuming the draft.
 * An explicit sign-in is the only way this dialog can open an authentication flow. */
import { installer } from "../direct/install-client.js";
import { direct, forget } from "../direct/request.js";
import { jobOf, statusOf } from "../direct/wire.js";
import { byId, el } from "../dom.js";
import { tr } from "./pair-ui.js";
import { glyph } from "./thread-identity.js";
export function setupAccount(pid, who, initial, ready, modelError) {
    const claude = who === "claude";
    const name = claude ? "Claude Code" : "Codex";
    const account = claude ? "Claude" : "ChatGPT";
    const url = claude ? "https://code.claude.com/docs/en/setup" : "https://developers.openai.com/codex/cli/";
    const header = el("h2", { id: "client-setup-name", text: name });
    const summary = el("p", { role: "status" });
    const actions = el("div", { className: "connect-actions" });
    const back = el("button", { type: "button", text: tr("Volver al mensaje", "Back to message") });
    const alternative = el("a", { href: "#/crear", text: tr("Plantillas sin cuenta", "Templates without an account") });
    const dialog = el("dialog", { id: "client-setup", className: "fv-dialog", "aria-labelledby": header.id }, [
        el("div", { className: "connect-name" }, [glyph(who), header]), summary, actions,
        el("footer", {}, [back, alternative]),
    ]);
    let timer, ticket, closed = false;
    const close = (focus = true) => {
        if (closed)
            return;
        closed = true;
        clearTimeout(timer);
        if (ticket)
            forget(ticket);
        dialog.close();
        dialog.remove();
        window.removeEventListener("hashchange", leave);
        if (focus)
            byId("proj-prompt", HTMLTextAreaElement).focus({ preventScroll: true });
    };
    const leave = () => close(false);
    back.addEventListener("click", () => close());
    alternative.addEventListener("click", leave);
    dialog.addEventListener("close", () => close());
    window.addEventListener("hashchange", leave);
    document.body.append(dialog);
    dialog.showModal();
    function show(state, error) {
        if (closed || !dialog.open)
            return;
        if (state === "ready" && !error) {
            close(false);
            ready();
            return;
        }
        dialog.dataset.state = state;
        const sign = state === "signed-out", missing = state === "missing";
        const install = missing ? installer(who, () => void check()) : undefined;
        const text = install ? tr("Necesitas el cliente de programación. Instálalo aquí o usa la guía oficial. Tu mensaje sigue sin enviar.", "You need the coding client. Install it here or use the official guide. Your message stays unsent.") : missing ? tr("Instala " + name + " en este ordenador. Después vuelve aquí y pulsa «Comprobar». Tu mensaje sigue en el chat, sin enviar.", "Install " + name + " on this computer, then return and select Check. Your message stays in this chat, unsent.") :
            sign ? tr("Inicia sesión con " + account + " en tu navegador. Usa un plan compatible. Freevibe no recibe tu contraseña ni envía el mensaje.", "Sign in with " + account + " in your browser using a supported plan. Freevibe does not receive your password or send your message.") :
                state === "api" ? tr("El cliente está configurado para usar una clave de API. Para usar tu suscripción, cambia el acceso en " + name + " y vuelve a comprobarlo.", "The client is set to use an API key. To use your subscription, switch the sign-in method in " + name + " and check again.") :
                    state === "disabled" ? tr("Este entorno tiene desactivado el uso de clientes locales. Tu mensaje sigue sin enviar.", "Local clients are turned off in this environment. Your message has not been sent.") :
                        error ?? tr("No se pudo confirmar la sesión de " + name + ". Comprueba la instalación y el acceso de tu cuenta.", "Could not verify your " + name + " session. Check the installation and account sign-in.");
        summary.textContent = text;
        const checkAgain = el("button", { type: "button", text: tr("Comprobar", "Check") });
        checkAgain.addEventListener("click", () => void check());
        const primary = sign ? el("button", { type: "button", text: tr("Iniciar sesión con ", "Sign in with ") + account }) :
            el("a", { href: url, rel: "noreferrer noopener", target: "_blank", text: (missing && !install ? tr("Instalar ", "Install ") : tr("Guía de ", "Guide for ")) + name + " ↗" });
        if (sign)
            primary.addEventListener("click", () => void authenticate());
        actions.replaceChildren(...(install ? [install] : []), ...(state === "disabled" ? [] : [primary]), checkAgain);
        if (document.activeElement === document.body || document.activeElement === dialog)
            back.focus({ preventScroll: true });
    }
    async function check(error) {
        summary.textContent = tr("Comprobando ", "Checking ") + name + "…";
        actions.replaceChildren();
        const res = await direct({ action: "status", pid }, statusOf);
        show(res.ok ? res.data[who] : "unknown", error);
    }
    async function authenticate() {
        if (closed || !dialog.open)
            return;
        if (!ticket) {
            summary.textContent = tr("Completa el acceso en el navegador. No pegues códigos aquí.", "Finish signing in through your browser. Don’t paste codes here.");
            actions.replaceChildren();
        }
        const result = await direct(ticket ? { action: "poll", ticket } : { action: "signin", who, confirm: true }, jobOf);
        if (closed || !dialog.open) {
            if (result.ok)
                forget(result.data.ticket);
            return;
        }
        if (!result.ok || result.data.who !== who || (ticket && ticket !== result.data.ticket)) {
            if (ticket)
                forget(ticket);
            ticket = undefined;
            show("unknown");
            return;
        }
        ticket = result.data.ticket;
        if (result.data.phase === "working") {
            timer = window.setTimeout(() => void authenticate(), 1100);
            return;
        }
        forget(ticket);
        ticket = undefined;
        await check();
    }
    if (initial)
        show(initial);
    else
        void check(modelError);
    return leave;
}
