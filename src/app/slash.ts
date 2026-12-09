import { readdirSync, realpathSync } from "node:fs";
import path from "node:path";
import { isInsideRoot } from "../agent/fs/confine.js";
import { isShellInput } from "../agent/service/type-ahead.js";
import { deniedByName } from "../agent/fs/deny.js";
import { getLang, tr, type Lang } from "../lib/lang.js";
import { joinSafe, ui, uiFormat, type SafeText } from "../lib/safe-text.js";
import { safeLabel } from "../lib/sanitize.js";
import type { Completion } from "../tui/screen.js";
import { allNames, HELP_COMMANDS, type HelpEntry } from "./views/help.js";

export const SLASH_ALIASES = new Map(HELP_COMMANDS.flatMap((entry) => allNames(entry).map((name) => [name.toLowerCase(), entry.id] as const)));

/** Shown first in the palette (by command id), after an exact match; /meta sends the same list to the web. */
export const PALETTE_PRIORITY: readonly string[] = ["/modelo", "/plan-uso", "/goal", "/maxcost", "/estadisticas", "/sandbox", "/ayuda"];
export type AppInput =
  | { readonly kind: "prompt"; readonly text: string }
  | { readonly kind: "shell"; readonly command: string }
  | { readonly kind: "slash"; readonly name: string; readonly arg: string; readonly known: boolean };

export function classifyInput(text: string): AppInput {
  const input = text.trim();
  if (isShellInput(input)) return { kind: "shell", command: input.slice(1).trim() };
  // A bare "/" is an unfinished command, never a prompt for the model.
  if (input === "/") return { kind: "slash", name: "/", arg: "", known: false };
  const word = /^\/([^\s]+)(?:\s+([\s\S]*))?$/.exec(input);
  if (word) {
    const name = `/${word[1]?.toLowerCase()}`;
    const canonical = SLASH_ALIASES.get(name);
    if (canonical !== undefined || !name.slice(1).includes("/")) return { kind: "slash", name: canonical ?? name, arg: word[2] ?? "", known: canonical !== undefined };
  }
  return { kind: "prompt", text };
}

/** Most edits a typo may be from a real name to get a suggestion. */
const MAX_SUGGEST_DISTANCE = 2;

function editDistance(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    const row = [i];
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      row.push(Math.min((previous[j] ?? 0) + 1, (row[j - 1] ?? 0) + 1, (previous[j - 1] ?? 0) + cost));
    }
    previous = row;
  }
  return previous[b.length] ?? Math.max(a.length, b.length);
}

/** "Did you mean /x?" for an unknown command: the closest name within two edits, current language first. */
export function suggestCommand(name: string, lang: Lang = getLang()): string | undefined {
  const typed = name.toLowerCase();
  const word = typed.slice(1);
  const limit = Math.min(MAX_SUGGEST_DISTANCE, Math.floor(word.length / 2));
  if (limit < 1) return undefined;
  const scored = HELP_COMMANDS.flatMap((entry) => allNames(entry).map((candidate) => ({
    candidate,
    distance: editDistance(typed, candidate.toLowerCase()),
    current: entry.names[lang].includes(candidate) ? 0 : 1,
  })));
  const best = scored
    .filter(({ distance }) => distance <= limit)
    .sort((a, b) => a.distance - b.distance || a.current - b.current || a.candidate.localeCompare(b.candidate))[0];
  return best?.candidate;
}

/** The reply to an unknown command, with a suggestion when one is close enough. */
export function unknownCommandText(name: string): SafeText {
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

/** Exact match first, then the curated list, then alphabetical; only current-language names are offered. */
export function completeSlash(text: string, cursor: number): Completion | undefined {
  const word = text.slice(0, cursor);
  if (!/^\/[^\s/]*$/.test(word)) return undefined;
  const query = word.toLowerCase();
  const ranked = HELP_COMMANDS.flatMap((entry) => paletteName(entry, query) ?? []);
  const sorted = [...ranked].sort((a, b) => Number(b.exact) - Number(a.exact) || a.priority - b.priority || a.name.localeCompare(b.name));
  const candidates = sorted.map(({ entry, name }) => ({
    insert: name,
    label: safeLabel(name, 32),
    detail: safeLabel(tr(entry.summary), 72),
    autoPick: entry.risky !== true,
  }));
  return candidates.length ? { start: 0, end: /^\S*/.exec(text)?.[0].length ?? cursor, candidates, kind: "slash" } : undefined;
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
