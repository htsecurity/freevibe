import { spawn } from "node:child_process";
import { EDITOR_IDS, EDITORS, isEditorId, locateEditorCli, spawnPlanFor, type EditorSpec, type SpawnPlan } from "../configure/ide/editors.js";
import { EXTENSION_KEYS, EXTENSIONS, isExtensionKey, type ExtensionSpec } from "../configure/ide/extensions.js";
import { machineContext, planContext } from "../configure/run.js";
import { copilotCustomEndpoint, copilotSteps } from "../configure/targets/vscode-copilot.js";
import type { DetectContext, PlanContext } from "../configure/types.js";
import { loadConfig } from "../lib/config.js";
import { tr } from "../lib/lang.js";
import { c, confirm, insideApp, isInteractive, out, wrapWidth, wrapWords } from "../lib/term.js";
import { flagBool, flagString, type Command, type Flags } from "./types.js";

/** Testing aid: install into throwaway folders instead of the editor's real profile. */
export const EXTENSIONS_DIR_ENV = "FREEVIBE_VSCODE_EXTENSIONS_DIR";
export const USER_DATA_DIR_ENV = "FREEVIBE_VSCODE_USER_DATA_DIR";

/** `<cli> [--extensions-dir X] [--user-data-dir Y] --install-extension <id>` */
export function installArgs(extensionId: string, env: Readonly<Record<string, string | undefined>>): string[] {
  const extensionsDir = env[EXTENSIONS_DIR_ENV];
  const userDataDir = env[USER_DATA_DIR_ENV];
  return [
    ...(extensionsDir ? ["--extensions-dir", extensionsDir] : []),
    ...(userDataDir ? ["--user-data-dir", userDataDir] : []),
    "--install-extension",
    extensionId,
  ];
}

function runInstall(plan: SpawnPlan): Promise<number> {
  return new Promise((resolve) => {
    const child = spawn(plan.command, plan.args, { stdio: "inherit", shell: false, env: { ...process.env, ...plan.env } });
    child.once("error", (error) => {
      out.fail(tr({ en: `Could not start the editor CLI: ${error.message}`, es: `No se ha podido abrir la CLI del editor: ${error.message}` }));
      resolve(1);
    });
    child.once("exit", (code) => resolve(code ?? 1));
  });
}

type EditorPick = { ok: true; spec: EditorSpec; cli: string | undefined } | { ok: false; code: number };

async function pickEditor(flags: Flags, machine: DetectContext): Promise<EditorPick> {
  const requested = flagString(flags, "editor");
  if (requested !== undefined) {
    if (!isEditorId(requested)) {
      out.error(tr({ en: `Unknown editor "${requested}". Use one of: ${EDITOR_IDS.join(", ")}.`, es: `Editor desconocido "${requested}". Usa uno de estos: ${EDITOR_IDS.join(", ")}.` }));
      return { ok: false, code: 2 };
    }
    const spec = EDITORS[requested];
    return { ok: true, spec, cli: await locateEditorCli(spec, machine) };
  }
  for (const id of EDITOR_IDS) {
    const cli = await locateEditorCli(EDITORS[id], machine);
    if (cli) return { ok: true, spec: EDITORS[id], cli };
  }
  out.fail(
    tr({
      en: `No supported editor found. Install VS Code or VSCodium, or pass --editor ${EDITOR_IDS.join("|")}.`,
      es: `No se ha encontrado ningún editor compatible. Instala VS Code o VSCodium, o usa --editor ${EDITOR_IDS.join("|")}.`,
    }),
  );
  return { ok: false, code: 1 };
}

function pickExtension(flags: Flags): ExtensionSpec | undefined {
  const requested = flagString(flags, "extension") ?? "kilo";
  if (isExtensionKey(requested)) return EXTENSIONS[requested];
  out.error(tr({ en: `Unknown extension "${requested}". Use one of: ${EXTENSION_KEYS.join(", ")}.`, es: `Extensión desconocida "${requested}". Usa una de estas: ${EXTENSION_KEYS.join(", ")}.` }));
  return undefined;
}

/** Prints `lead + text` through `print`, wrapped between words; later rows hang under the text. */
function wrapped(lead: string, text: string, print: (row: string) => void): void {
  const [first = "", ...rest] = wrapWords(`${lead}${text}`, wrapWidth() - 4);
  print(first);
  for (const row of rest) out.line(`    ${" ".repeat(lead.length)}${row}`);
}

function printSteps(spec: EditorSpec, extension: ExtensionSpec, ctx: PlanContext): void {
  out.line();
  wrapped("", tr({ en: `Then, inside ${spec.name}, point ${extension.name} at freevibe:`, es: `Después, dentro de ${spec.name}, apunta ${extension.name} a freevibe:` }), out.info);
  extension.steps(ctx).forEach((step, index) => {
    const [first = "", ...rest] = wrapWords(tr(step), wrapWidth() - 7);
    out.line(`    ${c.bold(String(index + 1))}. ${first}`);
    for (const row of rest) out.line(`       ${row}`);
  });
  if (spec.id !== "code") return;
  out.line();
  wrapped("", tr({ en: "Optional, VS Code's own Copilot chat (Custom Endpoint):", es: "Opcional, el chat de Copilot de VS Code (Custom Endpoint):" }), out.info);
  // The JSON is printed as it is: it is meant to be copied.
  for (const line of copilotCustomEndpoint(ctx).trimEnd().split("\n")) out.line(`    ${line}`);
  for (const step of copilotSteps(ctx)) wrapped("• ", tr(step), out.hint);
}

function describe(spec: EditorSpec, extension: ExtensionSpec, cli: string): void {
  const store = spec.marketplace === "vs-marketplace" ? "Visual Studio Marketplace" : "Open VSX";
  wrapped("", tr({ en: `Editor: ${spec.name} (${cli})`, es: `Editor: ${spec.name} (${cli})` }), out.info);
  wrapped("", tr({ en: `Extension: ${extension.name} · ${extension.id} · from ${store}`, es: `Extensión: ${extension.name} · ${extension.id} · desde ${store}` }), out.info);
  if (!extension.maintained) {
    out.warn(
      tr({
        en: `${extension.name} is no longer maintained (final release June 2026). Kilo Code is the recommended option: freevibe ide --extension kilo`,
        es: `${extension.name} ya no se mantiene (última versión en junio de 2026). La opción recomendada es Kilo Code: freevibe ide --extension kilo`,
      }),
    );
  }
}

/** What to do once the editor is found: install the extension, only show the manual steps, or stop. */
type InstallChoice = "install" | "manual" | "stop";

async function installChoice(flags: Flags, command: string): Promise<InstallChoice> {
  if (flagBool(flags, "print")) return "manual";
  if (flagBool(flags, "yes")) return "install";
  if (!isInteractive()) {
    out.warn(tr({ en: `Nothing was installed. Run it yourself, or re-run with --yes:\n      ${command}`, es: `No se ha instalado nada. Ejecútalo tú, o vuelve a lanzarlo con --yes:\n      ${command}` }));
    return "manual";
  }
  if (await confirm(tr({ en: "Install it now?", es: "¿Lo instalo ahora?" }), true)) return "install";
  // "No" means no: the long manual instructions (they show the local token) come only when asked for.
  const again = insideApp() ? "/ide" : "freevibe ide";
  wrapped("", tr({ en: `Not installed. Run ${again} again when you want it.`, es: `No se ha instalado. Vuelve a ejecutar ${again} cuando quieras.` }), out.info);
  return await confirm(tr({ en: "Show manual setup?", es: "¿Ver configuración manual?" }), false) ? "manual" : "stop";
}

async function runIde(flags: Flags): Promise<number> {
  const extension = pickExtension(flags);
  if (!extension) return 2;
  const machine = machineContext();
  const editor = await pickEditor(flags, machine);
  if (!editor.ok) return editor.code;
  const config = await loadConfig();
  const ctx = planContext(machine, config, "coder", false);
  out.title(tr({ en: `Free AI in ${editor.spec.name}`, es: `IA gratis en ${editor.spec.name}` }));
  if (!editor.cli) {
    out.fail(tr({ en: `${editor.spec.name} was not found (no "${editor.spec.commands.join('" or "')}" command on PATH or in the usual install folders).`, es: `No se ha encontrado ${editor.spec.name} (no hay comando "${editor.spec.commands.join('" ni "')}" en el PATH ni en las carpetas de instalación habituales).` }));
    printSteps(editor.spec, extension, ctx);
    return 1;
  }
  describe(editor.spec, extension, editor.cli);
  const args = installArgs(extension.id, process.env);
  const spawnPlan = await spawnPlanFor(editor.cli, editor.spec, args, machine);
  const display = `"${editor.cli}" ${args.join(" ")}`;
  if (!spawnPlan) {
    out.warn(tr({ en: `Could not run the editor CLI directly here. Run this yourself:\n      ${display}`, es: `No se puede ejecutar aquí la CLI del editor. Ejecuta esto tú:\n      ${display}` }));
    printSteps(editor.spec, extension, ctx);
    return 0;
  }
  const choice = await installChoice(flags, display);
  if (choice === "stop") return 0;
  if (choice === "install") {
    const code = await runInstall(spawnPlan);
    if (code !== 0) {
      out.fail(tr({ en: `The install failed (exit code ${code}). You can retry with:\n      ${display}`, es: `La instalación ha fallado (código ${code}). Puedes reintentarlo con:\n      ${display}` }));
      return 1;
    }
    out.ok(tr({ en: `${extension.name} is installed.`, es: `${extension.name} está instalada.` }));
  }
  printSteps(editor.spec, extension, ctx);
  return 0;
}

export const ideCommand: Command = {
  name: "ide",
  summary: { en: "Set up VS Code or VSCodium with free AI", es: "Prepara VS Code o VSCodium con IA gratis" },
  usage: `freevibe ide [--editor ${EDITOR_IDS.join("|")}] [--extension ${EXTENSION_KEYS.join("|")}] [--yes] [--print]`,
  run: async ({ flags }) => runIde(flags),
};
