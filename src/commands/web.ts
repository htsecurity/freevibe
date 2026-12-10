/**
 * `freevibe web [folder] [--port 4141] [--code] [--no-open] [--lang es|en]` (web spec SC-1, SC-2, §6.1): opens the web
 * panel signed in (in the `--lang` language for this launch), starting the background gateway when nothing listens on the port. A folder is
 * realpathed here and bound to the launch code; it never goes into a URL.
 */
import { realpath, stat } from "node:fs/promises";
import type { Localized } from "../catalog/schema.js";
import { loadConfig } from "../lib/config.js";
import { getLang, langOf, tr } from "../lib/lang.js";
import { hasInvisible, revealInvisible } from "../lib/sanitize.js";
import { out } from "../lib/term.js";
import { openWebPanel, type PanelMode } from "../web/launch/panel.js";
import { systemPanelDeps } from "../web/launch/system.js";
import type { WireLang } from "../web/protocol.js";
import { folderPathSchema } from "../web/schemas.js";
import { answersAsFreevibe, probeGateway, spawnDaemon, withPort } from "./gateway.js";
import { flagBool, flagString, type Command, type Flags } from "./types.js";
import { commandHint, commandState, writeCommandHint } from "../lib/command-install.js";

export type FolderResult = { readonly ok: true; readonly folder: string } | { readonly ok: false; readonly message: string };

/**
 * Why `freevibe web` cannot bind this folder (S5-R3-06): its name has invisible or bidi characters, which
 * the launch refuses because a terminal would show them reordered. Both are spelled, never printed raw.
 */
function invisibleRefusal(folder: string): string {
  const shown = revealInvisible(folder);
  return tr({
    en: `Cannot open ${shown} from the terminal: its name has invisible or text-direction characters. Rename the folder, or open it with Browse in the panel.`,
    es: `No se puede abrir ${shown} desde el terminal: su nombre tiene caracteres invisibles o de dirección del texto. Cambia el nombre de la carpeta o ábrela con Explorar en el panel.`,
  });
}

/** The folder's realpath when it is a directory with a path the server accepts. */
export async function resolveWebFolder(input: string): Promise<FolderResult> {
  const shown = revealInvisible(input);
  const notFolder = tr({ en: `Not a folder: ${shown}`, es: `No es una carpeta: ${shown}` });
  try {
    const folder = await realpath(input);
    if (!(await stat(folder)).isDirectory()) return { ok: false, message: notFolder };
    if (hasInvisible(folder)) return { ok: false, message: invisibleRefusal(folder) };
    return folderPathSchema.safeParse(folder).success ? { ok: true, folder } : { ok: false, message: notFolder };
  } catch {
    return { ok: false, message: notFolder };
  }
}

export function webMode(flags: Flags): PanelMode {
  if (flagBool(flags, "code")) return "code";
  return flagBool(flags, "no-open") ? "print" : "open";
}

/**
 * The language of the launch lines: the one cli.ts already resolved (flag > FREEVIBE_LANG > saved > system).
 * Reading the saved one here again would make it beat `--lang` (a6#2).
 */
export function webLaunchLang(): WireLang {
  return getLang();
}

/**
 * The panel's language for this launch: the `--lang` flag only, never FREEVIBE_LANG or the saved language,
 * so a plain `freevibe web` leaves the panel on its own choice (Settings, General, Language). It rides in
 * the URL the command opens and prints; the page shows it without saving it.
 */
export function webPanelLang(flags: Flags): WireLang | undefined {
  return langOf(flagString(flags, "lang"));
}

/** `--lang` sets the terminal lines and, for this launch, the panel (webPanelLang). */
const WEB_USAGE: Localized = {
  en: "freevibe web [folder] [--port 4141] [--code] [--no-open] [--lang es|en]",
  es: "freevibe web [carpeta] [--port 4141] [--code] [--no-open] [--lang es|en]",
};

export const webCommand: Command = {
  name: "web",
  summary: { en: "Open the web panel in your browser", es: "Abre el panel web en el navegador" },
  // A getter: cli.ts prints `usage` as a plain string, and this one is read in the language of that moment.
  get usage(): string { return tr(WEB_USAGE); },
  run: async ({ args, flags }) => {
    const [input] = args;
    const folder = input === undefined ? undefined : await resolveWebFolder(input);
    if (folder !== undefined && !folder.ok) {
      out.fail(folder.message);
      return 1;
    }
    const config = withPort(await loadConfig(), flagString(flags, "port"));
    const ensureDaemon = async (): Promise<boolean> => (await probeGateway(config)) !== undefined || spawnDaemon(config);
    const deps = systemPanelDeps({ ensureDaemon, answersAsFreevibe: answersAsFreevibe(config), lang: webLaunchLang() });
    const mode = webMode(flags);
    const panelLang = webPanelLang(flags);
    const code = await openWebPanel({ config, mode, ...(folder?.ok ? { folder: folder.folder } : {}), ...(panelLang !== undefined ? { panelLang } : {}) }, deps);
    const hint = code === 0 && mode !== "code" ? commandHint(commandState()) : undefined;
    if (hint) writeCommandHint(hint, out, tr);
    return code;
  },
};
