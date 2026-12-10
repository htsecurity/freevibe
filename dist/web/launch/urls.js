/**
 * The URLs the CLI opens or prints for the app (web spec SC-1, SC-23, D29), always on the canonical
 * origin. Each carries a per-launch query `?l=<16 random bytes>`, so the navigation is never answered
 * from an HTTP cache entry; the launch code travels only in the fragment, which reaches neither the
 * server log nor a Referer. `freevibe web --lang es|en` adds `lang=<es|en>`: the page shows that language
 * for this launch without saving it (web/i18n.ts). Without a language the URLs are exactly as before.
 */
import { randomToken } from "../auth.js";
/** The query word the page reads (web/route-parse.ts `launchLangOf`). */
export const PANEL_LANG_QUERY = "lang";
function langPart(lang, joiner) {
    return lang === undefined ? "" : `${joiner}${PANEL_LANG_QUERY}=${lang}`;
}
/** `{appOrigin}/?l=<nonce>[&lang=<es|en>]#k=<code>`: the page posts the code to /app/auth/exchange and removes it. */
export function launchUrl(appOrigin, code, lang, nonce = randomToken(16)) {
    return `${appOrigin}/?l=${nonce}${langPart(lang, "&")}#k=${code}`;
}
/** `{appOrigin}/?l=<nonce>[&lang=<es|en>]#/entrar`: the re-entry screen where `freevibe web --code`'s code is pasted. */
export function codeEntryUrl(appOrigin, lang, nonce = randomToken(16)) {
    return `${appOrigin}/?l=${nonce}${langPart(lang, "&")}#/entrar`;
}
/** The address `freevibe web` prints: `{appOrigin}/`, or `{appOrigin}/?lang=<es|en>` with `--lang`. */
export function panelAddress(appOrigin, lang) {
    return `${appOrigin}/${langPart(lang, "?")}`;
}
