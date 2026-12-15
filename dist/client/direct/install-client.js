import { el } from "../dom.js";
import { tr } from "../project/pair-ui.js";
/** Only supported desktop builds add the native installer. The web app always
 * links to the vendor. A DOM event can refresh status, never enqueue input. */
export function installer(who, refresh) {
    const which = document.documentElement.dataset.clientSetup;
    if (which !== "darwin" && which !== "win32")
        return;
    const mac = which === "darwin";
    const name = who === "claude" ? "Claude Code" : "Codex";
    const size = who === "claude" ? (mac ? 318 : 308) : (mac ? 171 : 202);
    const source = who === "claude" ? "Anthropic" : "OpenAI";
    const caption = tr("Instalar ", "Install ") + name + " · " + size + " MB";
    const button = el("button", { type: "button", text: caption, dataset: { installClient: who } });
    const progress = el("progress", { max: 100, hidden: true, "aria-label": tr("Descarga de ", "Downloading ") + name });
    const label = el("span", { className: "install-caption", role: "status" });
    const meta = source + " · " + (mac ? "Mac" : "Windows") + " · " + tr("Solo para tu usuario. Se comprueba la descarga antes de instalar.", "For your user only. The download is checked before installation.");
    label.textContent = meta;
    const wrap = el("div", { className: "install-local" }, [button, progress, label]);
    const actions = {
        busy: tr("Ya hay una instalación en marcha.", "Another installation is in progress."),
        integrity: tr("No se pudo verificar el archivo. No se instaló nada. Usa la guía oficial.", "We couldn't verify the file. Nothing was installed. Use the official guide."),
        disabled: tr("Usa la guía oficial en este dispositivo.", "Use the official guide on this device."),
        location: tr("Comprueba el espacio y los permisos de tu carpeta de usuario.", "Check free space and access to your user folder."),
        exists: tr("Ya hay una instalación de Freevibe para este cliente. Comprueba el acceso o consulta la guía.", "Freevibe already has a copy of this client. Check access or see the guide."),
        network: tr("No se pudo descargar. Revisa tu conexión o usa la guía oficial.", "Download failed. Check your connection or use the official guide."),
        cancelled: tr("Instalación cancelada.", "Installation cancelled."),
        start: tr("Preparando la descarga…", "Preparing download…"),
        fetch: tr("Descargando de ", "Downloading from ") + source + "…",
        verify: tr("Verificando la descarga…", "Verifying the download…"),
        install: tr("Instalando en tu cuenta de usuario…", "Installing for your user…"),
        installed: tr("Instalado. Comprobando la sesión…", "Installed. Checking sign-in…"),
    };
    button.addEventListener("fv-install", event => {
        let step, value;
        try {
            ({ step, value } = JSON.parse(event.detail));
        }
        catch {
            return;
        }
        const status = Object.hasOwn(actions, step) ? actions[step] : undefined;
        if (status === undefined)
            return;
        const active = ["start", "fetch", "verify", "install"].includes(step);
        button.textContent = active ? tr("Cancelar instalación", "Cancel installation") : caption;
        if (label.textContent !== status)
            label.textContent = status;
        progress.hidden = !active;
        if (step === "fetch" && Number.isInteger(value) && value >= 0 && value <= 100)
            progress.value = value;
        else
            progress.removeAttribute("value");
        if (step === "installed")
            refresh();
    });
    return wrap;
}
