/** Lines for work another freevibe process (a terminal or the web panel) holds, RF-5 and RF-6, or a sandbox that is busy. */
import { ui, type SafeText } from "../../lib/safe-text.js";

/** RF-6: /reanudar, /continuar and -c refuse a session another freevibe process is writing. */
export function sessionInOtherProcess(): SafeText {
  return ui({
    en: "That session is open in another freevibe window (the terminal or the web panel). Close it there, or pick another one.",
    es: "Esa sesión está abierta en otra ventana de freevibe (la terminal o el panel web). Ciérrala allí o elige otra.",
  });
}

/** RF-5: entering a project's sandbox that another freevibe window has open (spec §5.8 `sandbox.inUse`). */
export function sandboxInUse(): SafeText {
  return ui({
    en: "This project's sandbox is in use by another freevibe window.",
    es: "El sandbox de este proyecto lo está usando otra ventana de freevibe.",
  });
}

/**
 * S1 review R2-01: /sandbox cambios and /sandbox aplicar read the copy only while nothing runs in the
 * sandbox; a command is running, or the engine could not confirm none is.
 */
export function sandboxBusy(): SafeText {
  return ui({
    en: "Could not confirm that nothing is running in the sandbox. Wait for the current command to finish (or stop it) and try again.",
    es: "No se pudo confirmar que no hay nada ejecutándose en el sandbox. Espera a que termine el comando en curso (o detenlo) y vuelve a intentarlo.",
  });
}
