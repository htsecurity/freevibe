import { ui } from "../lib/safe-text.js";
/**
 * `freevibe --accept-all` (spec 2026-12-11) opens the interactive app and shows Accept all's card before the
 * first prompt. It is never for -p (nobody answers a red command there), never with --sandbox (host only),
 * and never next to --mode (two opening modes). Pure.
 */
export function acceptAllFlagError(flags) {
    if (!flags.acceptAll)
        return undefined;
    if (flags.prompt) {
        return ui({
            en: "--accept-all does not work with -p: -p only does what its options permit (--allow-edits, --allow-command, --allow-tests, --allow-web).",
            es: "--accept-all no funciona con -p: -p solo hace lo que permiten sus opciones (--allow-edits, --allow-command, --allow-tests, --allow-web).",
        });
    }
    if (flags.sandbox)
        return ui({ en: "--accept-all is only for your computer: it does not work with --sandbox.", es: "--accept-all es solo para tu ordenador: no funciona con --sandbox." });
    if (flags.mode)
        return ui({ en: "Use --accept-all or --mode, not both.", es: "Usa --accept-all o --mode, no los dos." });
    return undefined;
}
