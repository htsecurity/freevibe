import { execFile } from "node:child_process";
import { stat } from "node:fs/promises";
import { totalmem } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { Catalog, LocalModel, Localized, Tool, ToolCategory } from "../catalog/schema.js";
import { findTarget } from "../configure/registry.js";
import { tr } from "../lib/lang.js";
import { freevibePaths } from "../lib/paths.js";
import { loadRuntime, type Runtime } from "../lib/runtime.js";
import { c, out } from "../lib/term.js";
import { exists } from "../lib/fsx.js";
import { findExecutable } from "../providers/executables.js";
import { bytesToGb, catalogEntryFor, listOllamaModels, recommendLocalModel, sameModel } from "../providers/ollama.js";
import { readyProviders } from "../providers/readiness.js";
import { probeGateway } from "./gateway.js";
import type { Command } from "./types.js";
import { addFolderByHand, commandState, INSTALL_COMMAND, pasteHere, pathFixLine, type CommandState } from "../lib/command-install.js";

const MIN_NODE_MAJOR = 22;
const GIT_TIMEOUT_MS = 3_000;
const DIR_MODE = 0o700;
const FILE_MODE = 0o600;

export type CheckStatus = "ok" | "warn" | "fail" | "info";

export interface Check {
  status: CheckStatus;
  /** In the process's language (the CLI prints it). */
  label: string;
  fix?: string;
  /** Both languages, for a client that picks its own (Sistema › Diagnóstico, D28). */
  labelText?: Localized;
  fixText?: Localized;
  /** Marks the gateway line, which a running web daemon answers for itself. */
  id?: "gateway";
  /** The fix is a command to paste: printed alone on its row, without the arrow, so copying the row copies only it. */
  paste?: true;
}

/** A label in the process's language plus both languages (D28). */
const said = (text: Localized): Pick<Check, "label" | "labelText"> => ({ label: tr(text), labelText: text });
const fixed = (text: Localized): Pick<Check, "fix" | "fixText"> => ({ fix: tr(text), fixText: text });

interface KnownProgram {
  bin: string;
  name: string;
  /** macOS app bundle name, for editors installed without their shell command. */
  macApp?: string;
}

export const KNOWN_EDITORS: readonly KnownProgram[] = [
  { bin: "code", name: "VS Code", macApp: "Visual Studio Code.app" },
  { bin: "codium", name: "VSCodium", macApp: "VSCodium.app" },
  { bin: "cursor", name: "Cursor", macApp: "Cursor.app" },
  { bin: "windsurf", name: "Windsurf", macApp: "Windsurf.app" },
  { bin: "devin-desktop", name: "Devin Desktop" },
  { bin: "zed", name: "Zed", macApp: "Zed.app" },
  { bin: "agy", name: "Antigravity", macApp: "Antigravity.app" },
  { bin: "trae", name: "Trae", macApp: "Trae.app" },
  { bin: "kiro", name: "Kiro", macApp: "Kiro.app" },
  { bin: "void", name: "Void", macApp: "Void.app" },
];

export const KNOWN_AGENTS: readonly KnownProgram[] = [
  { bin: "opencode", name: "opencode" },
  { bin: "aider", name: "Aider" },
  { bin: "cline", name: "Cline CLI" },
  { bin: "cn", name: "Continue CLI" },
  { bin: "codex", name: "Codex CLI" },
  { bin: "qwen", name: "Qwen Code" },
  { bin: "gemini", name: "Gemini CLI" },
  { bin: "goose", name: "Goose" },
  { bin: "crush", name: "Crush" },
  { bin: "pi", name: "pi" },
  { bin: "kilo", name: "Kilo Code CLI" },
  { bin: "kilocode", name: "Kilo Code CLI" },
];

export function nodeCheck(version: string = process.versions.node): Check {
  const major = Number.parseInt(version.split(".")[0] ?? "0", 10);
  return major >= MIN_NODE_MAJOR
    ? { status: "ok", label: `Node.js ${version}` }
    : {
        status: "fail",
        ...said({ en: `Node.js ${version} is too old (freevibe needs ${MIN_NODE_MAJOR} or newer)`, es: `Node.js ${version} es demasiado antiguo (freevibe necesita la ${MIN_NODE_MAJOR} o superior)` }),
        fix: "https://nodejs.org/en/download",
      };
}

/** Checks a file or folder has exactly `expected` permissions. Skipped on Windows. */
export function modeCheck(path: string, mode: number, expected: number): Check {
  const actual = mode & 0o777;
  const octal = (value: number): string => value.toString(8);
  return actual === expected
    ? { status: "ok", ...said({ en: `${path} is private (${octal(actual)})`, es: `${path} es privado (${octal(actual)})` }) }
    : {
        status: "warn",
        ...said({ en: `${path} has permissions ${octal(actual)}, expected ${octal(expected)}`, es: `${path} tiene permisos ${octal(actual)}, deberían ser ${octal(expected)}` }),
        fix: `chmod ${octal(expected)} "${path}"`,
      };
}

export async function permissionChecks(home: string, keysFile: string, platform: NodeJS.Platform = process.platform): Promise<Check[]> {
  if (platform === "win32" || !(await exists(home))) return [];
  const checks = [modeCheck(home, (await stat(home)).mode, DIR_MODE)];
  if (await exists(keysFile)) checks.push(modeCheck(keysFile, (await stat(keysFile)).mode, FILE_MODE));
  return checks;
}

async function gitChecks(): Promise<Check[]> {
  const git = await findExecutable("git");
  if (!git) {
    return [{ status: "warn", ...said({ en: "git is not installed", es: "git no está instalado" }), fix: "https://git-scm.com/downloads" }];
  }
  const name = await promisify(execFile)(git, ["config", "--get", "user.name"], { timeout: GIT_TIMEOUT_MS })
    .then((result) => result.stdout.trim())
    .catch(() => "");
  return [
    { status: "ok", label: `git ${c.gray(git)}` },
    name
      ? { status: "ok", ...said({ en: `git user.name: ${name}`, es: `git user.name: ${name}` }) }
      : { status: "warn", ...said({ en: "git has no user.name yet", es: "git aún no tiene user.name" }), ...fixed({ en: 'git config --global user.name "Your Name"', es: 'git config --global user.name "Tu Nombre"' }) },
  ];
}

async function systemChecks(): Promise<Check[]> {
  const npm = await findExecutable("npm");
  return [
    nodeCheck(),
    npm ? { status: "ok", label: `npm ${c.gray(npm)}` } : { status: "warn", ...said({ en: "npm not found", es: "no se encuentra npm" }), fix: "https://nodejs.org/en/download" },
    ...(await gitChecks()),
  ];
}

/** The commands a catalog tool installs: its configure target's executables, else its id (often the command name). */
export function catalogToolBins(tool: Pick<Tool, "id" | "configurator">): readonly string[] {
  const executables = findTarget(tool.configurator ?? tool.id)?.executables ?? [];
  return executables.length > 0 ? executables : [tool.id];
}

/** Known programs plus catalog tools of these categories. */
export function programList(known: readonly KnownProgram[], catalog: Pick<Catalog, "tools"> | undefined, categories: readonly ToolCategory[]): KnownProgram[] {
  const fromCatalog = (catalog?.tools ?? [])
    .filter((tool) => categories.includes(tool.category))
    .flatMap((tool) => catalogToolBins(tool).map((bin) => ({ bin, name: tool.name })));
  const seen = new Set<string>();
  return [...known, ...fromCatalog].filter((program) => {
    if (seen.has(program.bin)) return false;
    seen.add(program.bin);
    return true;
  });
}

async function locate(program: KnownProgram): Promise<string | undefined> {
  const onPath = await findExecutable(program.bin);
  if (onPath) return program.bin;
  if (process.platform === "darwin" && program.macApp && (await exists(join("/Applications", program.macApp)))) return program.macApp;
  return undefined;
}

async function installedPrograms(programs: readonly KnownProgram[]): Promise<string[]> {
  const found = await Promise.all(programs.map(async (program) => ({ program, where: await locate(program) })));
  const labels = found
    .filter((item) => item.where !== undefined)
    .map((item) => `${item.program.name} ${c.gray(`(${item.where ?? ""})`)}`);
  return [...new Set(labels)];
}

async function editorChecks(catalog: Catalog | undefined): Promise<Check[]> {
  const editors = await installedPrograms(programList(KNOWN_EDITORS, catalog, ["ide"]));
  return editors.length > 0
    ? [{ status: "ok", label: editors.join(", ") }]
    : [{ status: "warn", ...said({ en: "No code editor found", es: "No se ha encontrado ningún editor de código" }), fix: "freevibe ide" }];
}

async function agentChecks(catalog: Catalog | undefined): Promise<Check[]> {
  const agents = await installedPrograms(programList(KNOWN_AGENTS, catalog, ["agent-cli"]));
  return agents.length > 0
    ? [{ status: "ok", label: agents.join(", ") }]
    : [{ status: "info", ...said({ en: "No coding agent installed (optional)", es: "No hay ningún agente de código instalado (opcional)" }), fix: "freevibe tools agents" }];
}

/** "qwen3.5" for "qwen3.5:9b"; undefined when the id has no tag of its own. */
function familyOf(id: string): string | undefined {
  const [family, tag] = id.split(":");
  return family && tag && tag !== "latest" ? family : undefined;
}

/**
 * What to suggest for this computer's RAM: pull it, pick it, or nothing when it is already in use.
 * Any catalog model of the recommended tier counts (`localModels`), as in `freevibe setup`.
 */
export function recommendationCheck(
  recommended: LocalModel | undefined,
  memoryGb: number,
  installed: readonly string[],
  configured: string | undefined,
  localModels: readonly LocalModel[] = [],
): Check[] {
  if (!recommended) return [];
  const sameTier = (name: string): boolean => sameModel(name, recommended.id) || catalogEntryFor(name, localModels)?.minMemoryGb === recommended.minMemoryGb;
  if (configured && sameTier(configured)) return [];
  const installedFit = installed.find((name) => sameModel(name, recommended.id)) ?? installed.find(sameTier);
  const best = installedFit === undefined ? recommended : (catalogEntryFor(installedFit, localModels) ?? recommended);
  const label: Localized = { en: `Best fit for your ${memoryGb} GB of RAM: ${best.name}`, es: `Lo mejor para tus ${memoryGb} GB de RAM: ${best.name}` };
  if (installedFit !== undefined) return [{ status: "info", ...said({ en: `${label.en} ${c.gray("(already installed)")}`, es: `${label.es} ${c.gray("(ya instalado)")}` }), fix: "freevibe setup" }];
  // Ollama's `family:latest` may be this same tag; matching it needs registry digests, so only say it may be.
  const family = familyOf(recommended.id);
  const alias = family === undefined ? undefined : installed.find((name) => sameModel(name, family));
  const maybe: Localized = alias === undefined
    ? { en: "", es: "" }
    : { en: ` ${c.gray(`(you have ${alias}, which may already be this model)`)}`, es: ` ${c.gray(`(tienes ${alias}, que puede que ya sea este modelo)`)}` };
  return [{ status: "info", ...said({ en: `${label.en}${maybe.en}`, es: `${label.es}${maybe.es}` }), fix: `ollama pull ${recommended.id}` }];
}

async function ollamaChecks(runtime: Runtime | undefined): Promise<Check[]> {
  const status = await listOllamaModels();
  const memoryGb = Math.round(bytesToGb(totalmem()));
  const recommended = runtime ? recommendLocalModel(runtime.catalog.localModels, totalmem()) : undefined;
  const installedNames = status.running ? status.models.map((model) => model.name) : [];
  const recommendation = recommendationCheck(recommended, memoryGb, installedNames, runtime?.config.localModel, runtime?.catalog.localModels);
  if (!status.running) {
    const installed = await findExecutable("ollama");
    return [
      installed
        ? { status: "warn", ...said({ en: "Ollama is installed but not running", es: "Ollama está instalado pero no está funcionando" }), ...fixed({ en: "open the Ollama app or run: ollama serve", es: "abre la app de Ollama o ejecuta: ollama serve" }) }
        : { status: "info", ...said({ en: "Ollama is not installed (optional, for local models)", es: "Ollama no está instalado (opcional, para modelos locales)" }), fix: "https://ollama.com/download" },
      ...recommendation,
    ];
  }
  const names = status.models.map((model) => model.name);
  const configured = runtime?.config.localModel;
  const checks: Check[] = [
    names.length > 0
      ? { status: "ok", ...said({ en: `Ollama is running with ${names.length} model(s): ${names.join(", ")}`, es: `Ollama funciona con ${names.length} modelo(s): ${names.join(", ")}` }) }
      : { status: "warn", ...said({ en: "Ollama is running but has no models", es: "Ollama funciona pero no tiene modelos" }), ...(recommended ? { fix: `ollama pull ${recommended.id}` } : {}) },
  ];
  if (configured && !names.some((name) => sameModel(name, configured))) {
    checks.push({ status: "warn", ...said({ en: `Your local model ${configured} is not installed`, es: `Tu modelo local ${configured} no está instalado` }), fix: `ollama pull ${configured}` });
  } else if (!configured && names.length > 0) {
    checks.push({ status: "info", ...said({ en: "No local model chosen for freevibe/local", es: "No has elegido modelo local para freevibe/local" }), fix: "freevibe setup" });
  }
  return [...checks, ...recommendation];
}

async function freevibeChecks(runtime: Runtime | undefined): Promise<Check[]> {
  if (!runtime) return [];
  const version = await probeGateway(runtime.config);
  const ready = readyProviders(runtime);
  return [
    version
      ? { status: "ok", id: "gateway", ...said({ en: `Gateway running (v${version})`, es: `Gateway funcionando (v${version})` }) }
      : { status: "info", id: "gateway", ...said({ en: "Gateway not running", es: "El gateway no está funcionando" }), fix: "freevibe start" },
    ready.length > 0
      ? { status: "ok", ...said({ en: `${ready.length} provider(s) ready: ${ready.map((p) => p.name).join(", ")}`, es: `${ready.length} proveedor(es) listo(s): ${ready.map((p) => p.name).join(", ")}` }) }
      : { status: "warn", ...said({ en: "No provider is set up yet", es: "Aún no hay proveedores configurados" }), fix: "freevibe setup" },
  ];
}

/** Does typing `freevibe` open the app, and if not, what to type (J38). */
export function commandChecks(
  state: CommandState = commandState(),
  fixLine: (binDir: string) => string | undefined = (dir) => pathFixLine(dir),
  platform: NodeJS.Platform = process.platform,
): Check[] {
  if (state.kind === "on-path") return [{ status: "ok", ...said({ en: "Typing freevibe in a terminal opens it", es: "Escribir freevibe en una terminal lo abre" }) }];
  if (state.kind === "one-shot") {
    return [{ status: "info", ...said({ en: "Started without installing (npx): the freevibe command is not installed (paste the line below)", es: "Lo abres sin instalarlo (npx): el comando freevibe no está instalado (pega la línea de abajo)" }), fix: INSTALL_COMMAND, paste: true }];
  }
  if (state.kind === "unknown") return [];
  const line = fixLine(state.binDir);
  if (line === undefined) {
    return [{
      status: "warn",
      ...said({ en: "freevibe is installed, but the folder npm put the command in is not on your PATH", es: "freevibe está instalado, pero la carpeta donde npm puso el comando no está en tu PATH" }),
      ...fixed(addFolderByHand(platform)),
    }];
  }
  const paste = pasteHere(platform);
  return [{
    status: "warn",
    ...said({
      en: `freevibe is installed in ${state.binDir}, but your terminal does not look for commands there: ${paste.en} (the line below), then open a new terminal`,
      es: `freevibe está instalado en ${state.binDir}, pero tu terminal no busca comandos ahí: ${paste.es} (la línea de abajo) y abre una terminal nueva`,
    }),
    fix: line,
    paste: true,
  }];
}

function printChecks(title: string, checks: readonly Check[]): void {
  if (checks.length === 0) return;
  out.title(title);
  for (const check of checks) {
    if (check.status === "ok") out.ok(check.label);
    else if (check.status === "warn") out.warn(check.label);
    else if (check.status === "fail") out.fail(check.label);
    else out.info(check.label);
    if (check.fix && check.paste) out.line(`    ${check.fix}`);
    else if (check.fix) out.hint(`→ ${check.fix}`);
  }
}

async function loadRuntimeCheck(): Promise<{ runtime: Runtime | undefined; checks: Check[] }> {
  try {
    return { runtime: await loadRuntime(), checks: [] };
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    return { runtime: undefined, checks: [{ status: "fail", ...said({ en: `Could not load freevibe's data: ${message}`, es: `No se pueden cargar los datos de freevibe: ${message}` }), fix: "freevibe update" }] };
  }
}

export interface DoctorSection {
  readonly title: Localized;
  readonly checks: readonly Check[];
}

export interface DoctorOptions {
  /**
   * Whether to say if typing `freevibe` opens the app. Off in the web's Diagnóstico: the gateway
   * answering it kept the PATH of the terminal that started it, not the user's terminal now.
   */
  readonly commandCheck?: boolean;
}

/** Every check of `freevibe doctor`, by section (also Sistema › Diagnóstico in the web). */
export async function doctorSections(options: DoctorOptions = {}): Promise<readonly DoctorSection[]> {
  const paths = freevibePaths();
  const { runtime, checks: loadChecks } = await loadRuntimeCheck();
  const catalog = runtime?.catalog;
  const [system, editors, agents, local, own, perms] = await Promise.all([
    systemChecks(),
    editorChecks(catalog),
    agentChecks(catalog),
    ollamaChecks(runtime),
    freevibeChecks(runtime),
    permissionChecks(paths.home, paths.keys),
  ]);
  return [
    { title: { en: "Your computer", es: "Tu ordenador" }, checks: system },
    { title: { en: "Editors", es: "Editores" }, checks: editors },
    { title: { en: "Coding agents", es: "Agentes de código" }, checks: agents },
    { title: { en: "Local AI (Ollama)", es: "IA local (Ollama)" }, checks: local },
    { title: { en: "freevibe", es: "freevibe" }, checks: [...loadChecks, ...(options.commandCheck === false ? [] : commandChecks()), ...own, ...perms] },
  ];
}

async function runDoctor(): Promise<number> {
  const sections = await doctorSections();
  for (const section of sections) printChecks(tr(section.title), section.checks);
  const all = sections.flatMap((section) => section.checks);
  const failures = all.filter((check) => check.status === "fail").length;
  const warnings = all.filter((check) => check.status === "warn").length;
  out.line();
  if (failures > 0) out.fail(tr({ en: `${failures} problem(s) to fix.`, es: `${failures} problema(s) que arreglar.` }));
  else if (warnings > 0) out.warn(tr({ en: `Ready, with ${warnings} thing(s) worth fixing.`, es: `Listo, con ${warnings} cosa(s) que conviene arreglar.` }));
  else out.ok(tr({ en: "Everything looks good.", es: "Todo está bien." }));
  return failures > 0 ? 1 : 0;
}

export const doctorCommand: Command = {
  name: "doctor",
  summary: { en: "Check your computer is ready to vibecode", es: "Comprueba que tu ordenador está listo para vibecodear" },
  usage: "freevibe doctor",
  run: async () => runDoctor(),
};
