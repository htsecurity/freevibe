/**
 * The URLs the CLI opens or prints for the app (web spec SC-1, SC-23, D29), always on the canonical
 * origin. Each carries a per-launch query `?l=<16 random bytes>`, so the navigation is never answered
 * from an HTTP cache entry; the launch code travels only in the fragment, which reaches neither the
 * server log nor a Referer.
 */
import { randomToken } from "../auth.js";

/** `{appOrigin}/?l=<nonce>#k=<code>`: the page posts the code to /app/auth/exchange and removes it. */
export function launchUrl(appOrigin: string, code: string, nonce: string = randomToken(16)): string {
  return `${appOrigin}/?l=${nonce}#k=${code}`;
}

/** `{appOrigin}/?l=<nonce>#/entrar`: the re-entry screen where `freevibe web --code`'s code is pasted. */
export function codeEntryUrl(appOrigin: string, nonce: string = randomToken(16)): string {
  return `${appOrigin}/?l=${nonce}#/entrar`;
}
