import { stat } from "node:fs/promises";
import type { Localized } from "../catalog/schema.js";
import { applyFiles, isUnchanged } from "../configure/apply.js";
import { detectTarget } from "../configure/detect.js";
import { defaultShell, exportLine, isShellKind, openAiEnv, SHELLS } from "../configure/env.js";
import { TARGETS, findTarget } from "../configure/registry.js";
import { printEnv, printNotes, printOutcomes, printPlan, printSnippet, runLine } from "../configure/render.js";
import { machineContext, planContext, planTarget } from "../configure/run.js";
import { MODEL_ALIASES, isModelAlias, type ModelAlias, type Plan, type Target, type TargetKind, type TargetMode } from "../configure/types.js";
import { gatewayBaseUrl, loadConfig, type UserConfig } from "../lib/config.js";
import { tr } from "../lib/lang.js";
import { c, choose, confirm, isInteractive, out, table } from "../lib/term.js";
import { probeGateway } from "./gateway.js";
import { flagBool, flagString, type Command, type Flags } from "./types.js";

const KIND_LABEL: Readonly<Record<TargetKind, Localized>> = {
  "agent-cli": { en: "agent (terminal)", es: "agente (terminal)" },
  editor: { en: "editor", es: "editor" },
  extension: { en: "extension", es: "extensión" },
};

const MODE_LABEL: Readonly<Record<TargetMode, Localized>> = {
  writes: { en: "writes config", es: "escribe la config" },
  "print-only": { en: "shows steps", es: "muestra los pasos" },
  unsupported: { en: "not possible", es: "no es posible" },
};

/** --model coder|fast|reasoning (also accepts "freevibe/coder"). Throws a friendly error otherwise. */
export function parseAlias(flags: Flags): ModelAlias {
  const raw = flags.model;
  if (raw === undefined) return "coder";
  const value = typeof raw === "string" ? raw.toLowerCase().replace(/^freevibe\//, "") : "";
  if (isModelAlias(value)) return value;
  throw new Error(
    tr({
      en: `Unknown model "${String(raw)}". Use one of: ${MODEL_ALIASES.join(", ")}.`,
      es: `Modelo desconocido "${String(raw)}". Usa uno de estos: ${MODEL_ALIASES.join(", ")}.`,
    }),
  );
}

function modeCell(mode: TargetMode): string {
  const label = tr(MODE_LABEL[mode]);
  return mode === "writes" ? c.green(label) : mode === "print-only" ? c.yellow(label) : c.gray(label);
}

async function listTargets(flags: Flags): Promise<number> {
  const machine = machineContext();
  const detections = await Promise.all(TARGETS.map((target) => detectTarget(target, machine)));
  out.title(tr({ en: "Tools freevibe can set up", es: "Herramientas que freevibe puede configurar" }));
  const head = [{ en: "Id", es: "Id" }, { en: "Tool", es: "Herramienta" }, { en: "Type", es: "Tipo" }, { en: "Installed", es: "Instalada" }, { en: "What it does", es: "Qué hace" }, { en: "Tested end-to-end", es: "Probado de punta a punta" }];
  const rows = TARGETS.map((target, index) => [
    c.cyan(target.id),
    c.bold(target.name),
    tr(KIND_LABEL[target.kind]),
    detections[index]?.installed ? c.green(tr({ en: "yes", es: "sí" })) : c.gray("no"),
    modeCell(target.mode),
    target.verifiedEndToEnd ? c.green(tr({ en: "yes", es: "sí" })) : c.gray("no"),
  ]);
  out.line(table([head.map((cell) => c.gray(tr(cell))), ...rows]));
  out.line();
  out.hint(tr({ en: "freevibe configure <id> [--model coder|fast|reasoning] [--default] [--print] [--yes]", es: "freevibe configure <id> [--model coder|fast|reasoning] [--default] [--print] [--yes]" }));
  out.hint(tr({ en: "freevibe configure env   (variables for any OpenAI-compatible tool)", es: "freevibe configure env   (variables para cualquier herramienta compatible con OpenAI)" }));
  if (!isInteractive()) return 0;
  const options = [...TARGETS.map((target) => `${target.name} ${c.gray(`(${target.id})`)}`), tr({ en: "Nothing, exit", es: "Nada, salir" })];
  const picked = await choose(tr({ en: "Which one do you want to set up?", es: "¿Cuál quieres configurar?" }), options, options.length - 1);
  const target = TARGETS[picked];
  return target ? configureTarget(target, flags) : 0;
}

function printEnvCommand(flags: Flags, config: UserConfig): number {
  const requested = flagString(flags, "shell");
  if (requested !== undefined && !isShellKind(requested)) {
    out.error(tr({ en: `Unknown shell "${requested}". Use one of: ${SHELLS.join(", ")}.`, es: `Shell desconocida "${requested}". Usa una de estas: ${SHELLS.join(", ")}.` }));
    return 2;
  }
  const shell = requested ?? defaultShell(process.env, process.platform);
  for (const item of openAiEnv(gatewayBaseUrl(config), config.token)) out.line(exportLine(shell, item));
  return 0;
}

/** When the tool was found only at an install location (e.g. a CLI bundled in an app), its command is not on PATH. */
async function printOffPathHint(target: Target): Promise<void> {
  const [command] = target.executables;
  if (command === undefined) return;
  const detection = await detectTarget(target, machineContext());
  if (detection.via !== "known" || detection.where === undefined) return;
  const isFile = await stat(detection.where).then((info) => info.isFile(), () => false);
  if (!isFile) return;
  out.hint(
    tr({
      en: `"${command}" is not on your PATH, but ${target.name} ships its command line at ${detection.where}. Use that path in place of "${command}".`,
      es: `"${command}" no está en tu PATH, pero ${target.name} trae su línea de comandos en ${detection.where}. Usa esa ruta en lugar de "${command}".`,
    }),
  );
}

async function printRun(target: Target, plan: Plan, label: Localized): Promise<void> {
  const line = runLine(plan);
  if (!line) return;
  out.line();
  out.info(`${tr(label)} ${c.bold(line)}`);
  await printOffPathHint(target);
}

async function printAfterWrite(target: Target, plan: Plan, config: UserConfig): Promise<void> {
  out.line();
  const running = await probeGateway(config);
  if (running) out.ok(tr({ en: `The freevibe gateway is running (v${running}).`, es: `El gateway de freevibe está funcionando (v${running}).` }));
  else out.warn(tr({ en: "The freevibe gateway is not running. Start it with: freevibe start", es: "El gateway de freevibe no está funcionando. Arráncalo con: freevibe start" }));
  printEnv(plan.env);
  await printRun(target, plan, { en: "Run it:", es: "Para usarlo:" });
  printNotes(plan);
}

/** Snippet, exports and run hint. Print-only plans show their notes first: they explain why. */
async function printManual(target: Target, plan: Plan, token: string, notesFirst = false): Promise<void> {
  if (notesFirst) printNotes(plan);
  printSnippet(plan, token);
  printEnv(plan.env);
  await printRun(target, plan, { en: "Then run:", es: "Después:" });
  if (!notesFirst) printNotes(plan);
}

async function configureTarget(target: Target, flags: Flags): Promise<number> {
  const alias = parseAlias(flags);
  const config = await loadConfig();
  const ctx = planContext(machineContext(), config, alias, flagBool(flags, "default"));
  const plan = await planTarget(target, ctx);
  out.title(tr({ en: `Set up ${target.name} with freevibe`, es: `Configurar ${target.name} con freevibe` }));

  if (plan.status === "unsupported") {
    printNotes(plan);
    return 1;
  }
  if (plan.status === "print-only") {
    out.info(tr({ en: "freevibe cannot write this config safely, so here are the steps.", es: "freevibe no puede escribir esta configuración con seguridad, así que aquí tienes los pasos." }));
    await printManual(target, plan, config.token, true);
    return 0;
  }

  printPlan(plan, config.token);
  if (plan.files.every(isUnchanged)) {
    await printAfterWrite(target, plan, config);
    return 0;
  }
  if (flagBool(flags, "print")) {
    out.line();
    out.info(tr({ en: "--print: nothing was written.", es: "--print: no se ha escrito nada." }));
    await printManual(target, plan, config.token);
    return 0;
  }
  if (!flagBool(flags, "yes")) {
    if (!isInteractive()) {
      out.line();
      out.warn(tr({ en: `Nothing was written. To apply it, run: freevibe configure ${target.id} --yes`, es: `No se ha escrito nada. Para aplicarlo, ejecuta: freevibe configure ${target.id} --yes` }));
      await printManual(target, plan, config.token);
      return 0;
    }
    if (!(await confirm(tr({ en: "Write these changes?", es: "¿Escribo estos cambios?" }), true))) {
      out.info(tr({ en: "Cancelled. Nothing was written.", es: "Cancelado. No se ha escrito nada." }));
      return 0;
    }
  }
  try {
    printOutcomes(await applyFiles(plan.files));
  } catch (error: unknown) {
    const reason = error instanceof Error ? error.message : String(error);
    out.fail(tr({ en: `Could not write the config: ${reason}`, es: `No se ha podido escribir la configuración: ${reason}` }));
    return 1;
  }
  await printAfterWrite(target, plan, config);
  return 0;
}

export const configureCommand: Command = {
  name: "configure",
  summary: { en: "Write the config for an IDE or coding agent", es: "Escribe la configuración de un IDE o agente de código" },
  usage: "freevibe configure [<tool>|env] [--model coder|fast|reasoning] [--default] [--print] [--yes] [--shell posix|fish|powershell]",
  run: async ({ args, flags }) => {
    const id = args[0];
    if (!id) return listTargets(flags);
    if (id === "env") return printEnvCommand(flags, await loadConfig());
    const target = findTarget(id);
    if (!target) {
      out.error(tr({ en: `Unknown tool "${id}". Known: ${TARGETS.map((item) => item.id).join(", ")}.`, es: `Herramienta desconocida "${id}". Disponibles: ${TARGETS.map((item) => item.id).join(", ")}.` }));
      return 2;
    }
    try {
      return await configureTarget(target, flags);
    } catch (error: unknown) {
      out.error(error instanceof Error ? error.message : String(error));
      return 2;
    }
  },
};
