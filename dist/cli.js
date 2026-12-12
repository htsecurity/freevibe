#!/usr/bin/env node
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { VERSION } from "./version.js";
import { detectLangSource, setLang, tr } from "./lib/lang.js";
import { c, ignoreBrokenPipe, isInteractive, out } from "./lib/term.js";
import { ACCESSIBILITY_HELP } from "./lib/accessibility-help.js";
import { serveCommand, startCommand, stopCommand, statusCommand, tokenCommand } from "./commands/gateway.js";
import { setupCommand } from "./commands/setup.js";
import { keysCommand } from "./commands/keys.js";
import { testCommand } from "./commands/test.js";
import { modelsCommand } from "./commands/models.js";
import { configureCommand } from "./commands/configure.js";
import { ideCommand } from "./commands/ide.js";
import { toolsCommand } from "./commands/tools.js";
import { doctorCommand } from "./commands/doctor.js";
import { updateCommand } from "./commands/update.js";
import { connectCommand } from "./commands/connect.js";
import { homeCommand } from "./commands/home.js";
import { webCommand } from "./commands/web.js";
import { arenaCommand, runArenaCommand } from "./commands/arena.js";
import { readTextIfExists } from "./lib/fsx.js";
import { freevibePaths } from "./lib/paths.js";
import { helpDetail, nearestName } from "./cli-help.js";
import { safeLabel } from "./lib/sanitize.js";
export const COMMANDS = [
    setupCommand,
    connectCommand,
    webCommand,
    arenaCommand,
    startCommand,
    stopCommand,
    statusCommand,
    serveCommand,
    configureCommand,
    ideCommand,
    keysCommand,
    testCommand,
    modelsCommand,
    toolsCommand,
    doctorCommand,
    tokenCommand,
    updateCommand,
];
/** Flags that take the next word as their value (`--port 4141`); every other flag is a switch. `--allow-web` takes a host list only when the next word is not a flag. */
const VALUE_FLAGS = ["lang", "port", "editor", "model", "extension", "provider", "shell", "prompt", "allow-command", "mode", "sandbox-net", "max-time", "max-requests", "allow-web", "models", "max-cost", "minutes", "check", "allow", "judge", "judge-max-cost"];
/** Minimal, predictable parser: `--name value`, `--name=value`, `--flag`, `-h`, `-v`. */
export function parseArgs(argv) {
    const positional = [];
    const flags = {};
    const allowCommands = [];
    const allowWeb = [];
    const allow = [];
    for (let index = 0; index < argv.length; index += 1) {
        const arg = argv[index] ?? "";
        if (arg === "--") {
            positional.push(...argv.slice(index + 1));
            break;
        }
        if (arg === "-h")
            flags.help = true;
        else if (arg === "-v")
            flags.version = true;
        else if (arg === "-c")
            flags.continue = true;
        else if (arg === "-p" || arg.startsWith("--")) {
            const body = arg === "-p" ? "prompt" : arg.slice(2);
            const eq = body.indexOf("=");
            const name = eq >= 0 ? body.slice(0, eq) : body;
            if (eq >= 0)
                flags[name] = body.slice(eq + 1);
            else {
                const next = argv[index + 1];
                const takesValue = VALUE_FLAGS.includes(body);
                if (takesValue && next !== undefined && !next.startsWith("-")) {
                    flags[body] = next;
                    index += 1;
                }
                else
                    flags[body] = true;
            }
            const value = flags[name];
            if (name === "allow-command" && typeof value === "string")
                allowCommands.push(value);
            if (name === "allow-web" && value !== undefined && value !== false)
                allowWeb.push(value);
            if (name === "allow" && typeof value === "string")
                allow.push(value);
        }
        else
            positional.push(arg);
    }
    const [command, ...args] = positional;
    return { command, args, flags, ...(allowCommands.length > 0 ? { allowCommands } : {}), ...(allowWeb.length > 0 ? { allowWeb } : {}), ...(allow.length > 0 ? { allow } : {}) };
}
export function findCommand(name) {
    return COMMANDS.find((command) => command.name === name || command.aliases?.includes(name));
}
/** The -p web rules (tools/web-hosts.ts, agent/headless.ts). */
const WEB_HELP = [
    {
        en: "--allow-web: without it, -p fetches only documentation sites (MDN, Python, Node, npm, PyPI, docs.rs, crates.io, Go, TypeScript, React, Next.js…); web search stays on",
        es: "--allow-web: sin él, -p solo descarga webs de documentación (MDN, Python, Node, npm, PyPI, docs.rs, crates.io, Go, TypeScript, React, Next.js…); la búsqueda web sigue activa",
    },
    {
        en: "  --allow-web: any public site (prints a warning: a page the AI reads can make it send project data there) · --allow-web=a.com,b.org: those exact sites too (repeated, the lists add up). Same rules with --sandbox",
        es: "  --allow-web: cualquier web pública (muestra un aviso: una página que lea la IA puede hacer que envíe allí datos del proyecto) · --allow-web=a.com,b.org: también esas webs exactas (si lo repites, las listas se suman). Las mismas reglas con --sandbox",
    },
    {
        en: "  Unless --allow-web is given bare, a fetch from a site that is neither a documentation site nor listed in --allow-web=HOSTS is refused and the run exits 3, like a refused command",
        es: "  Salvo con --allow-web a secas, una descarga de una web que no sea de documentación ni esté en --allow-web=WEBS se rechaza y la ejecución sale con código 3, como un comando rechazado",
    },
    {
        en: "  A fetch of a local or private address (localhost, 10.x, 169.254.x…) or of a URL that is not http(s) is always refused, bare --allow-web included, and the run exits 3 too",
        es: "  Una descarga de una dirección local o privada (localhost, 10.x, 169.254.x…) o de una URL que no sea http(s) se rechaza siempre, también con --allow-web a secas, y la ejecución también sale con código 3",
    },
];
/** What --trust does, shown with the other -p rules in `freevibe app --help`. */
const TRUST_HELP = { en: "--trust: with -p in a folder freevibe has never opened, trust that folder and run (the same as answering yes to the trust question in the app)", es: "--trust: con -p en una carpeta que freevibe no ha abierto nunca, confía en esa carpeta y ejecuta (lo mismo que responder que sí a la pregunta de confianza en la app)" };
const ALLOW_TESTS_HELP = {
    en: "--allow-tests: let -p run the project's tests and builds on your computer; they run the code the AI just wrote, with your account (not needed with --sandbox)",
    es: "--allow-tests: deja que -p ejecute los tests y builds del proyecto en tu ordenador; ejecutan el código que la IA acaba de escribir, con tu cuenta (no hace falta con --sandbox)",
};
/** `--accept-all` (spec 2026-12-11): what it does and where it does not work, in `freevibe app --help`. */
const ACCEPT_ALL_HELP = {
    en: "--accept-all: start in Accept all after its confirmation (Cancel preselected): every command runs without asking except red ones (rm -rf, git push, publish, sudo, protected files…). This session only, on your computer only; not with -p, --sandbox or --mode",
    es: "--accept-all: empieza en Aceptar todo tras su confirmación (Cancelar preseleccionado): todo comando se ejecuta sin preguntar salvo los rojos (rm -rf, git push, publicar, sudo, archivos protegidos…). Solo esta sesión y solo en tu ordenador; no con -p, --sandbox ni --mode",
};
const APP_SUMMARY = { en: "Open the terminal app", es: "Abre la app de terminal" };
/** `-p` with the model team off (spec 2026-12-11): a failing model ends the run, named, with exit 1. */
const SINGLE_MODEL_HELP = {
    en: "-p uses one model: if it fails, the run ends with exit 1 and names it (change it with --model); with the model team on, another model answers",
    es: "-p usa un solo modelo: si falla, termina con código 1 y lo nombra (cámbialo con --model); con el Equipo de modelos activado, responde otro",
};
/** The two ways to start the app, with the task word in the session language. */
function appUsageLines() {
    const task = tr({ en: "task", es: "tarea" });
    return [
        `freevibe [-c | -p "${task}"] [--sandbox] [--sandbox-net online|offline] [--plain] [--model NAME] [--mode MODE | --accept-all] [--lang es|en]`,
        `freevibe -p "${task}" [--max-requests 10-1000] [--max-time 15m-12h] [--allow-web[=${tr({ en: "HOSTS", es: "WEBS" })}]] [--allow-tests] [--trust]`,
    ];
}
function printHelp() {
    out.line(`${c.bold(c.lime("freevibe"))} ${c.gray(VERSION)} — ${tr({ en: "free AI for vibecoding, in one place", es: "IA gratis para vibecodear, todo en uno" })}`);
    out.line();
    out.line(`  ${tr({ en: 'Just type "freevibe" to open the app.', es: 'Escribe "freevibe" para abrir la app.' })}`);
    out.line();
    out.line(`  ${c.bold(tr({ en: "Usage", es: "Uso" }))}: freevibe <${tr({ en: "command", es: "comando" })}> [${tr({ en: "options", es: "opciones" })}]`);
    out.line();
    const width = Math.max(...COMMANDS.map((command) => command.name.length));
    out.line(`  ${c.cyan("app".padEnd(width))}  ${tr(APP_SUMMARY)}`);
    for (const command of COMMANDS) {
        out.line(`  ${c.cyan(command.name.padEnd(width))}  ${tr(command.summary)}`);
    }
    out.line();
    out.line(`  ${tr({ en: "Help for one command: freevibe help <command>", es: "Ayuda de un comando: freevibe help <comando>" })}`);
    out.line();
    out.line(`  ${c.gray(`freevibe "${tr({ en: "task", es: "tarea" })}"   ${tr({ en: "open the app and start on that task (without a terminal: the same as -p)", es: "abre la app y empieza con esa tarea (sin terminal: lo mismo que -p)" })}`)}`);
    for (const line of appUsageLines())
        out.line(`  ${c.gray(line)}`);
    out.line(`  ${c.gray(tr({ en: "What -p may do on the web, with your tests and in a new folder (--allow-web, --allow-tests, --trust): freevibe app --help", es: "Qué puede hacer -p en la web, con tus tests y en una carpeta nueva (--allow-web, --allow-tests, --trust): freevibe app --help" }))}`);
    for (const line of ACCESSIBILITY_HELP)
        out.line(`  ${c.gray(tr(line))}`);
    out.line(`  ${c.gray("--help   --version")}`);
    out.line(`  ${c.gray(tr({ en: "github.com/htsecurity/freevibe · ⭐ star it if it helps", es: "github.com/htsecurity/freevibe · ⭐ ponle una estrella si te ayuda" }))}`);
}
/** `freevibe app --help`: how to start the app, then the -p web and test rules, whole. */
function printAppHelp() {
    out.line(c.bold("freevibe app"));
    out.line(`  ${tr(APP_SUMMARY)}`);
    out.line();
    for (const line of appUsageLines())
        out.line(`  ${line}`);
    out.line();
    out.line(`  ${tr({ en: "-c continues the last session of this folder · -p runs one task and exits, with nobody to ask", es: "-c continúa la última sesión de esta carpeta · -p ejecuta una tarea y termina, sin nadie a quien preguntar" })}`);
    out.line(`  ${tr(ACCEPT_ALL_HELP)}`);
    out.line(`  ${tr(SINGLE_MODEL_HELP)}`);
    out.line();
    for (const line of WEB_HELP)
        out.line(`  ${c.gray(tr(line))}`);
    out.line(`  ${c.gray(tr(ALLOW_TESTS_HELP))}`);
    out.line(`  ${c.gray(tr(TRUST_HELP))}`);
}
/** `freevibe <command> --help` and `freevibe help <command>`: usage, summary, what each option does, examples. */
function printCommandHelp(command) {
    out.line(c.bold(command.usage));
    out.line(`  ${tr(command.summary)}`);
    const detail = helpDetail(command.name);
    if (detail === undefined)
        return;
    if (detail.options.length > 0) {
        const width = Math.max(...detail.options.map((option) => option.flag.length));
        out.line();
        out.line(`  ${c.bold(tr({ en: "Options", es: "Opciones" }))}`);
        for (const option of detail.options)
            out.line(`    ${c.cyan(option.flag.padEnd(width))}  ${tr(option.text)}`);
    }
    if (detail.examples.length > 0) {
        out.line();
        out.line(`  ${c.bold(tr({ en: "Examples", es: "Ejemplos" }))}`);
        for (const example of detail.examples)
            out.line(`    ${example}`);
    }
}
/** Longest echo of a word the user typed, in an error line. */
const MAX_COMMAND_ECHO = 60;
/**
 * One line for a command that does not exist, with the nearest real one when it is close, and where the
 * list is. The echoed word is cleaned first (it comes straight from the shell). `taskHint` adds how to
 * give freevibe a task, for the bare `freevibe <word>` path where a beginner may have meant one.
 */
function printUnknownCommand(name, taskHint = false) {
    const names = ["app", "help", ...COMMANDS.flatMap((command) => [command.name, ...(command.aliases ?? [])])];
    const near = nearestName(name, names);
    const word = safeLabel(name, MAX_COMMAND_ECHO);
    out.error(near === undefined
        ? tr({ en: `unknown command "${word}".`, es: `comando desconocido "${word}".` })
        : tr({ en: `unknown command "${word}". Did you mean: freevibe ${near}?`, es: `comando desconocido "${word}". ¿Querías decir: freevibe ${near}?` }));
    out.line(tr({ en: "See all commands: freevibe help", es: "Todos los comandos: freevibe help" }));
    if (taskHint) {
        out.line(tr({
            en: 'To give freevibe a task, put it in quotes: freevibe "add a contact form"',
            es: 'Para darle una tarea a freevibe, ponla entre comillas: freevibe "añade un formulario de contacto"',
        }));
    }
}
/** `freevibe help [command]`: the global help, or the help of one command (exit 2 when it does not exist). */
function helpCommand(name) {
    if (name === undefined || name === "help") {
        printHelp();
        return 0;
    }
    if (name === "app") {
        printAppHelp();
        return 0;
    }
    const command = findCommand(name);
    if (!command) {
        printUnknownCommand(name);
        return 2;
    }
    printCommandHelp(command);
    return 0;
}
async function savedLang() {
    try {
        const text = await readTextIfExists(freevibePaths().config);
        if (!text)
            return undefined;
        const lang = JSON.parse(text).lang;
        return lang === "es" || lang === "en" ? lang : undefined;
    }
    catch {
        return undefined;
    }
}
export async function main(argv) {
    const parsed = parseArgs(argv);
    const flagLang = typeof parsed.flags.lang === "string" ? parsed.flags.lang : undefined;
    const saved = await savedLang();
    const detected = detectLangSource({ ...(flagLang ? { flag: flagLang } : {}), ...(saved ? { saved } : {}) });
    setLang(detected.lang, detected.explicit);
    if (parsed.flags.version === true) {
        out.line(VERSION);
        return 0;
    }
    if (parsed.command === "help")
        return helpCommand(parsed.args[0]);
    if (parsed.flags.help === true && !parsed.command)
        return helpCommand(undefined);
    if (!parsed.command || parsed.command === "app") {
        if (parsed.command === "app" && parsed.flags.help === true)
            return helpCommand("app");
        if ((parsed.flags.prompt !== undefined && (typeof parsed.flags.prompt !== "string" || !parsed.flags.prompt.trim())) || parsed.flags["allow-command"] === true) {
            out.error(tr({ en: "--prompt and --allow-command require a value.", es: "--prompt y --allow-command requieren un valor." }));
            return 2;
        }
        if (isInteractive() || parsed.flags.prompt !== undefined) {
            const { runAppCommand } = await import("./commands/app.js");
            return runAppCommand({ args: parsed.args, flags: parsed.flags, ...(parsed.allowCommands ? { allowCommands: parsed.allowCommands } : {}), ...(parsed.allowWeb ? { allowWeb: parsed.allowWeb } : {}) });
        }
        const code = await homeCommand.run({ args: [], flags: parsed.flags });
        out.line(tr({ en: 'Open a terminal to use the app (or use: freevibe -p "task")', es: 'Abre una terminal para usar la app (o usa: freevibe -p "tarea")' }));
        return code;
    }
    const command = findCommand(parsed.command);
    if (!command) {
        // a1#3: `freevibe "task"` (quoted) starts on the task (the app in a terminal, -p without one); bare words stay an error.
        const { taskFromWords } = await import("./cli-task.js");
        const task = parsed.flags.prompt === undefined ? taskFromWords([parsed.command, ...parsed.args]) : undefined;
        if (task === undefined) {
            printUnknownCommand(parsed.command, true);
            return 2;
        }
        const { runAppCommand } = await import("./commands/app.js");
        const lists = { ...(parsed.allowCommands ? { allowCommands: parsed.allowCommands } : {}), ...(parsed.allowWeb ? { allowWeb: parsed.allowWeb } : {}) };
        return isInteractive()
            ? runAppCommand({ args: [], flags: parsed.flags, firstPrompt: task, ...lists })
            : runAppCommand({ args: [], flags: { ...parsed.flags, prompt: task }, ...lists });
    }
    if (parsed.flags.sandbox !== undefined) {
        out.error(tr({ en: `--sandbox only works with the app (freevibe or freevibe -p "task"), not with "${command.name}".`, es: `--sandbox solo funciona con la app (freevibe o freevibe -p "tarea"), no con "${command.name}".` }));
        return 2;
    }
    if (parsed.flags["accept-all"] !== undefined || parsed.flags["aceptar-todo"] !== undefined) {
        out.error(tr({ en: `--accept-all only works with the app (freevibe), not with "${command.name}".`, es: `--accept-all solo funciona con la app (freevibe), no con "${command.name}".` }));
        return 2;
    }
    if (parsed.flags.help === true) {
        printCommandHelp(command);
        return 0;
    }
    if (command === arenaCommand)
        return runArenaCommand({ args: parsed.args, flags: parsed.flags, ...(parsed.allow ? { allow: parsed.allow } : {}) });
    return command.run({ args: parsed.args, flags: parsed.flags });
}
/** True when run as the `freevibe` binary (npm links it through a symlink), false when imported by tests. */
function isEntryPoint() {
    const invoked = process.argv[1];
    if (!invoked)
        return false;
    try {
        return realpathSync(invoked) === realpathSync(fileURLToPath(import.meta.url));
    }
    catch {
        return false;
    }
}
if (isEntryPoint()) {
    ignoreBrokenPipe(process.stdout);
    ignoreBrokenPipe(process.stderr);
    main(process.argv.slice(2))
        .then((code) => {
        process.exitCode = code;
    })
        .catch((error) => {
        out.error(error instanceof Error ? error.message : String(error));
        process.exitCode = 1;
    });
}
