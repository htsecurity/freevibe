import { readdirSync, realpathSync } from "node:fs";
import path from "node:path";
import { isInsideRoot } from "../agent/fs/confine.js";
import { isShellInput } from "../agent/service/type-ahead.js";
import { deniedByName } from "../agent/fs/deny.js";
import { editDistance } from "../lib/edit-distance.js";
import { getLang, tr, type Lang } from "../lib/lang.js";
import { joinSafe, ui, uiFormat, type SafeText } from "../lib/safe-text.js";
import { safeLabel } from "../lib/sanitize.js";
import type { Completion } from "../tui/screen.js";
import type { CustomCommand } from "./custom-commands.js";
import { allNames, BASIC_COMMANDS, HELP_COMMANDS, isBasicCommand, type HelpEntry } from "./views/help.js";

export const SLASH_ALIASES = new Map(HELP_COMMANDS.flatMap((entry) => allNames(entry).map((name) => [name.toLowerCase(), entry.id] as const)));

/** Shown first in the palette (by command id), after an exact match: the basic commands; /meta sends the same list to the web. */
export const PALETTE_PRIORITY: readonly string[] = BASIC_COMMANDS;
export type AppInput =
  | { readonly kind: "prompt"; readonly text: string }
  | { readonly kind: "shell"; readonly command: string }
  | { readonly kind: "slash"; readonly name: string; readonly arg: string; readonly known: boolean };

/** A name without its accents: `/estadísticas` is typed as naturally as `/estadisticas`. */
function plainName(name: string): string {
  return name.normalize("NFD").replace(/\p{M}/gu, "").normalize("NFC");
}

export function classifyInput(text: string): AppInput {
  const input = text.trim();
  if (isShellInput(input)) return { kind: "shell", command: input.slice(1).trim() };
  // A bare "/" is an unfinished command, never a prompt for the model.
  if (input === "/") return { kind: "slash", name: "/", arg: "", known: false };
  const word = /^\/([^\s]+)(?:\s+([\s\S]*))?$/.exec(input);
  if (word) {
    const name = `/${word[1]?.toLowerCase()}`;
    const canonical = SLASH_ALIASES.get(name) ?? SLASH_ALIASES.get(plainName(name));
    if (canonical !== undefined || !name.slice(1).includes("/")) return { kind: "slash", name: canonical ?? name, arg: word[2] ?? "", known: canonical !== undefined };
  }
  return { kind: "prompt", text };
}

/** Most edits a typo may be from a real name to get a suggestion. */
const MAX_SUGGEST_DISTANCE = 2;

/**
 * "Did you mean /x?" for an unknown command: the closest name within two edits (two swapped letters count
 * as one). A name of the current language wins, and the answer is always a current-language name: a typo
 * that is only close to the other language's word gets that command's name in this language.
 */
export function suggestCommand(name: string, lang: Lang = getLang()): string | undefined {
  const typed = plainName(name.toLowerCase());
  const word = typed.slice(1);
  const limit = Math.min(MAX_SUGGEST_DISTANCE, Math.floor(word.length / 2));
  if (limit < 1) return undefined;
  const scored = HELP_COMMANDS.flatMap((entry) => allNames(entry).map((candidate) => {
    const current = entry.names[lang].includes(candidate);
    return {
      shown: current ? candidate : entry.names[lang][0] ?? candidate,
      distance: editDistance(typed, candidate.toLowerCase()),
      current: current ? 0 : 1,
      lengthGap: Math.abs(candidate.length - typed.length),
    };
  }));
  const best = scored
    .filter(({ distance }) => distance <= limit)
    .sort((a, b) => a.current - b.current || a.distance - b.distance || a.lengthGap - b.lengthGap || a.shown.localeCompare(b.shown))[0];
  return best?.shown;
}

/**
 * Commands people know from other coding agents that freevibe does not have: the reply names what comes
 * closest today instead of guessing a look-alike (`/hooks` is not `/loops`). undefined for any other name.
 */
function elsewhereText(name: string): SafeText | undefined {
  const cmd = safeLabel(name, 40);
  const closest = (alt: SafeText): SafeText => uiFormat({ en: "freevibe has no {cmd} yet. Closest today: {alt}.", es: "freevibe todavía no tiene {cmd}. Lo más parecido hoy: {alt}." }, { cmd, alt });
  switch (plainName(name.toLowerCase())) {
    case "/memory": case "/memoria": case "/remember": case "/recuerda":
      return closest(ui({ en: "your rules for every project in ~/.freevibe/AGENTS.md, or /init for this project", es: "tus reglas para todos los proyectos en ~/.freevibe/AGENTS.md, o /init para este proyecto" }));
    case "/commands": case "/comandos": case "/skills":
      return closest(ui({ en: "your own commands, Markdown files in ~/.freevibe/commands/", es: "tus propios comandos, archivos Markdown en ~/.freevibe/commands/" }));
    case "/agents": case "/agentes":
      return closest(ui({ en: "/roles", es: "/roles" }));
    case "/hooks": case "/mcp": case "/keybindings": case "/statusline": case "/plugins":
      return uiFormat({ en: "freevibe has no {cmd} yet. See /help for what it can do today.", es: "freevibe todavía no tiene {cmd}. Mira /ayuda para ver lo que sí hace hoy." }, { cmd });
    default:
      return undefined;
  }
}

/** The reply to an unknown command, with a suggestion when one is close enough. */
export function unknownCommandText(name: string): SafeText {
  const elsewhere = elsewhereText(name);
  if (elsewhere !== undefined) return elsewhere;
  const cmd = safeLabel(name, 40);
  const suggestion = suggestCommand(name);
  return suggestion === undefined
    ? uiFormat({ en: "Unknown command {cmd}. Try /help.", es: "Comando desconocido {cmd}. Prueba /ayuda." }, { cmd })
    : uiFormat({ en: "Unknown command {cmd}. Did you mean {s}?", es: "Comando desconocido {cmd}. ¿Quisiste decir {s}?" }, { cmd, s: safeLabel(suggestion, 40) });
}

interface RankedCandidate {
  readonly exact: boolean;
  readonly priority: number;
  readonly entry: HelpEntry;
  readonly name: string;
}

/** The one name an entry shows for a typed prefix: an exact match in any language, else its first current-language match. */
function paletteName(entry: HelpEntry, query: string): RankedCandidate | undefined {
  const priority = PALETTE_PRIORITY.indexOf(entry.id);
  const ranked = { entry, priority: priority < 0 ? PALETTE_PRIORITY.length : priority };
  const exact = allNames(entry).find((name) => name.toLowerCase() === query);
  if (exact !== undefined) return { ...ranked, exact: true, name: exact };
  const name = entry.names[getLang()].find((candidate) => candidate.toLowerCase().startsWith(query));
  return name === undefined ? undefined : { ...ranked, exact: false, name };
}

/** Where a custom command comes from, as the palette says it. */
function customSource(source: CustomCommand["source"]): SafeText {
  return source === "user" ? ui({ en: "Yours", es: "Tuyo" }) : ui({ en: "Project file", es: "Archivo del proyecto" });
}

/** The user's and the project's own commands that match a typed prefix: named with their origin, never auto-picked. */
function customCandidates(custom: readonly CustomCommand[], query: string): Completion["candidates"] {
  return custom
    .filter((command) => command.name.startsWith(query))
    .map((command) => ({
      insert: command.name,
      label: safeLabel(command.name, 32),
      detail: command.description === ""
        ? customSource(command.source)
        : joinSafe([customSource(command.source), safeLabel(command.description, 60)], ui({ en: " · ", es: " · " })),
      autoPick: false,
    }));
}

/**
 * Exact match first, then the curated list, then alphabetical; only current-language names are offered.
 * The user's own commands (custom-commands.ts) come after the built-in ones. A bare "/" offers only the
 * basic commands (`basicOnly`: the palette then says how to find the rest); any typed letter searches all.
 */
export function completeSlash(text: string, cursor: number, custom: readonly CustomCommand[] = []): Completion | undefined {
  const word = text.slice(0, cursor);
  if (!/^\/[^\s/]*$/.test(word)) return undefined;
  const query = plainName(word.toLowerCase());
  const basicOnly = query === "/";
  const entries = basicOnly ? HELP_COMMANDS.filter((entry) => isBasicCommand(entry.id)) : HELP_COMMANDS;
  const ranked = entries.flatMap((entry) => paletteName(entry, query) ?? []);
  const sorted = [...ranked].sort((a, b) => Number(b.exact) - Number(a.exact) || a.priority - b.priority || a.name.localeCompare(b.name));
  const builtIn = sorted.map(({ entry, name }) => ({
    insert: name,
    label: safeLabel(name, 32),
    detail: safeLabel(tr(entry.summary), 72),
    autoPick: entry.risky !== true,
  }));
  const candidates = basicOnly ? builtIn : [...builtIn, ...customCandidates(custom, query)];
  return candidates.length ? { start: 0, end: /^\S*/.exec(text)?.[0].length ?? cursor, candidates, kind: "slash", ...(basicOnly ? { basicOnly: true as const } : {}) } : undefined;
}

export function completeFile(root: string, text: string, cursor: number): Completion | undefined {
  const before = text.slice(0, cursor);
  const token = /(?:^|\s)(@[^\s"]*)$/u.exec(before)?.[1];
  if (token === undefined) return undefined;
  const query = token.slice(1);
  const slash = query.lastIndexOf("/") + 1;
  const directory = query.slice(0, slash);
  const name = query.slice(slash).toLowerCase();
  const base = path.resolve(root, directory);
  if (!isInsideRoot(root, base) || deniedByName(base)) return undefined;
  try {
    const real = realpathSync.native(base);
    if (!isInsideRoot(root, real) || deniedByName(real)) return undefined;
    const options = readdirSync(real, { withFileTypes: true });
    const matching = options.filter((entry) => entry.name.toLowerCase().startsWith(name)).slice(0, 100);
    const candidates = matching.flatMap((entry) => {
      if (entry.name.includes('"')) return [];
      const target = `${directory}${entry.name}${entry.isDirectory() ? "/" : ""}`;
      const protectedName = deniedByName(path.resolve(real, entry.name)) !== undefined;
      return [{
        insert: /\s/u.test(target) ? `@"${target}"` : `@${target}`,
        label: protectedName ? joinSafe([safeLabel(target, 140), ui({ en: " (protected)", es: " (protegido)" })]) : safeLabel(target, 140),
        ...(protectedName ? { protected: true } : {}),
      }];
    });
    const end = cursor + (/^\S*/u.exec(text.slice(cursor))?.[0].length ?? 0);
    return candidates.length ? { start: cursor - token.length, end, candidates } : undefined;
  } catch {
    return undefined;
  }
}
