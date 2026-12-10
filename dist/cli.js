#!/usr/bin/env node
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { VERSION } from "./version.js";
import { detectLangSource, setLang, tr } from "./lib/lang.js";
import { c, ignoreBrokenPipe, isInteractive, out } from "./lib/term.js";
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
import { readTextIfExists } from "./lib/fsx.js";
import { freevibePaths } from "./lib/paths.js";
export const COMMANDS = [
    setupCommand,
    connectCommand,
    webCommand,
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
const VALUE_FLAGS = ["lang", "port", "editor", "model", "extension", "provider", "shell", "prompt", "allow-command", "mode", "sandbox-net", "max-time", "max-requests", "allow-web"];
/** Minimal, predictable parser: `--name value`, `--name=value`, `--flag`, `-h`, `-v`. */
export function parseArgs(argv) {
    const positional = [];
    const flags = {};
    const allowCommands = [];
    const allowWeb = [];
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
        }
        else
            positional.push(arg);
    }
    const [command, ...args] = positional;
    return { command, args, flags, ...(allowCommands.length > 0 ? { allowCommands } : {}), ...(allowWeb.length > 0 ? { allowWeb } : {}) };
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
function printHelp() {
    out.line(`${c.bold(c.lime("freevibe"))} ${c.gray(VERSION)} — ${tr({ en: "free AI for vibecoding, in one place", es: "IA gratis para vibecodear, todo en uno" })}`);
    out.line();
    out.line(`  ${c.bold(tr({ en: "Usage", es: "Uso" }))}: freevibe <${tr({ en: "command", es: "comando" })}> [${tr({ en: "options", es: "opciones" })}]`);
    out.line();
    const width = Math.max(...COMMANDS.map((command) => command.name.length));
    out.line(`  ${c.cyan("app".padEnd(width))}  ${tr({ en: "Open the terminal app", es: "Abre la app de terminal" })}`);
    for (const command of COMMANDS) {
        out.line(`  ${c.cyan(command.name.padEnd(width))}  ${tr(command.summary)}`);
    }
    out.line();
    out.line(`  ${c.gray('freevibe [-c | -p "task"] [--sandbox] [--sandbox-net online|offline] [--plain] [--model NAME] [--mode MODE] [--lang es|en]')}`);
    out.line(`  ${c.gray(`freevibe -p "task" [--max-requests 10-1000] [--max-time 15m-12h] [--allow-web[=${tr({ en: "HOSTS", es: "WEBS" })}]] [--allow-tests]`)}`);
    for (const line of WEB_HELP)
        out.line(`  ${c.gray(tr(line))}`);
    out.line(`  ${c.gray(tr({ en: "--allow-tests: let -p run the project's tests and builds on your computer; they run the code the AI just wrote, with your account (not needed with --sandbox)", es: "--allow-tests: deja que -p ejecute los tests y builds del proyecto en tu ordenador; ejecutan el código que la IA acaba de escribir, con tu cuenta (no hace falta con --sandbox)" }))}`);
    out.line(`  ${c.gray("--help   --version")}`);
    out.line(`  ${c.gray("https://github.com/htsecurity/freevibe")}`);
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
    if (parsed.command === "help" || (parsed.flags.help === true && !parsed.command)) {
        printHelp();
        return 0;
    }
    if (!parsed.command || parsed.command === "app") {
        if (parsed.command === "app" && parsed.flags.help === true) {
            out.line('freevibe app [-c | -p "task"] [--plain] [--model NAME] [--mode MODE]');
            return 0;
        }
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
        out.error(tr({ en: `unknown command "${parsed.command}"`, es: `comando desconocido "${parsed.command}"` }));
        printHelp();
        return 2;
    }
    if (parsed.flags.sandbox !== undefined) {
        out.error(tr({ en: `--sandbox only works with the app (freevibe or freevibe -p "task"), not with "${command.name}".`, es: `--sandbox solo funciona con la app (freevibe o freevibe -p "tarea"), no con "${command.name}".` }));
        return 2;
    }
    if (parsed.flags.help === true) {
        out.line(`${c.bold(command.usage)}`);
        out.line(`  ${tr(command.summary)}`);
        return 0;
    }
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
