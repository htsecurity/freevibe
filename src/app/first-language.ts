import { updateConfig } from "../lib/config.js";
import { getLang, isLangExplicit, setLang, type Lang } from "../lib/lang.js";
import type { Screen } from "../tui/screen.js";
import { languagePrompt } from "./views/first-run.js";

/**
 * When the user never chose a language (no flag, FREEVIBE_LANG or saved config), ask once:
 * Español / English, saved to the config so it is never asked again. Esc keeps the detected one.
 * False when the user pressed Ctrl+C: nothing is saved and the app should close.
 */
export async function chooseFirstLanguage(
  screen: Pick<Screen, "choose">,
  save: (lang: Lang) => Promise<unknown> = (lang) => updateConfig({ lang }),
): Promise<boolean> {
  if (isLangExplicit()) return true;
  const choice = await screen.choose(languagePrompt(getLang()));
  if (choice === "quit") return false;
  if (choice === "skip") return true;
  setLang(choice);
  await save(choice);
  return true;
}
