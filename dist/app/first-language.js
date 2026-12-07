import { updateConfig } from "../lib/config.js";
import { getLang, isLangExplicit, setLang } from "../lib/lang.js";
import { languagePrompt } from "./views/first-run.js";
/**
 * When the user never chose a language (no flag, FREEVIBE_LANG or saved config), ask once:
 * Español / English, saved to the config so it is never asked again. Esc keeps the detected one.
 */
export async function chooseFirstLanguage(screen, save = (lang) => updateConfig({ lang })) {
    if (isLangExplicit())
        return;
    const choice = await screen.choose(languagePrompt(getLang()));
    if (choice === "skip")
        return;
    setLang(choice);
    await save(choice);
}
