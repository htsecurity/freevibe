/**
 * `--allow-web` for `freevibe -p` (host and sandbox alike): absent, web_fetch reaches only the docs
 * allowlist; bare, any public host (with a warning on stderr); `=<host,host>`, the allowlist plus
 * exactly those hosts. Before, the host-list form read as false and silently turned the web tools off;
 * `=true`/`=1` keep meaning bare (as flagBool read them) and `=false`/`=0` are an error.
 */
import { isPrivateHost } from "../agent/tools/web.js";
import { parseAllowWebHosts } from "../agent/tools/web-hosts.js";
import { safeLabel } from "../lib/sanitize.js";
import { ui, uiFormat, type SafeText } from "../lib/safe-text.js";

export type WebAccessFlag =
  | { readonly ok: true; readonly allowWeb: boolean; readonly allowWebHosts?: readonly string[]; readonly warning?: SafeText }
  | { readonly ok: false; readonly error: SafeText };

const ANY_HOST_WARNING = {
  en: "--allow-web: web_fetch may open any public address; a page the AI reads can make it send project data there.",
  es: "--allow-web: web_fetch puede abrir cualquier dirección pública; una página que lea la IA puede hacer que envíe allí datos del proyecto.",
} as const;

const BAD_HOSTS = {
  en: "--allow-web=<hosts> takes host names separated by commas (e.g. --allow-web=api.example.com,docs.example.org). Not a public host name: {h}",
  es: "--allow-web=<webs> admite nombres de host separados por comas (ej. --allow-web=api.example.com,docs.example.org). No es un nombre de host público: {h}",
} as const;

const NO_FALSE = {
  en: "--allow-web takes no false value: leave it out to fetch documentation sites only.",
  es: "--allow-web no admite el valor false: quítalo para descargar solo webs de documentación.",
} as const;

/** Values a boolean flag read as on or off before --allow-web took host lists (commands/types.ts flagBool). */
const TRUE_VALUES: ReadonlySet<string> = new Set(["true", "1"]);
const FALSE_VALUES: ReadonlySet<string> = new Set(["false", "0"]);

/**
 * A host web_fetch could never reach: a single label (`localhost`, `intranet`), a form the URL parser
 * rewrites or rejects (`1.2.3`, `999.999.999.999`), or a local name or private address.
 */
function unreachableHost(host: string): boolean {
  if (!host.includes(".")) return true;
  try {
    return new URL(`https://${host}/`).hostname !== host || isPrivateHost(host);
  } catch {
    return true;
  }
}

export function webAccessFlag(value: string | boolean | undefined): WebAccessFlag {
  if (value === undefined || value === false) return { ok: true, allowWeb: false };
  if (value === true) return { ok: true, allowWeb: true, warning: ui(ANY_HOST_WARNING) };
  const word = value.trim().toLowerCase();
  if (TRUE_VALUES.has(word)) return { ok: true, allowWeb: true, warning: ui(ANY_HOST_WARNING) };
  if (FALSE_VALUES.has(word)) return { ok: false, error: ui(NO_FALSE) };
  const parsed = parseAllowWebHosts(value);
  if (!parsed.ok) return badHost(parsed.bad);
  const unreachable = parsed.hosts.find(unreachableHost);
  if (unreachable !== undefined) return badHost(unreachable);
  return { ok: true, allowWeb: false, allowWebHosts: parsed.hosts };
}

/**
 * Every --allow-web occurrence, in order (review D-R3-2: the last one used to win silently). Each is
 * checked alone and the first bad one is the error; bare (or =true) anywhere means any host; otherwise
 * the host lists add up, in order, without duplicates.
 */
export function webAccessFlags(values: readonly (string | boolean)[]): WebAccessFlag {
  const flags = values.map(webAccessFlag);
  const firstBadOrAnyHost = flags.find((flag) => !flag.ok) ?? flags.find((flag) => flag.ok && flag.allowWeb);
  if (firstBadOrAnyHost !== undefined) return firstBadOrAnyHost;
  const hosts = [...new Set(flags.flatMap((flag) => (flag.ok ? flag.allowWebHosts ?? [] : [])))];
  return hosts.length > 0 ? { ok: true, allowWeb: false, allowWebHosts: hosts } : webAccessFlag(undefined);
}

function badHost(item: string): WebAccessFlag {
  return { ok: false, error: uiFormat(BAD_HOSTS, { h: safeLabel(item === "" ? "(empty)" : item, 200) }) };
}
