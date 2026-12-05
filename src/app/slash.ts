import { readdirSync, realpathSync } from "node:fs";
import path from "node:path";
import { isInsideRoot } from "../agent/fs/confine.js";
import { deniedByName } from "../agent/fs/deny.js";
import { joinSafe, ui } from "../lib/safe-text.js";
import { safeLabel } from "../lib/sanitize.js";
import type { Completion } from "../tui/screen.js";
import { HELP_COMMANDS } from "./views/help.js";

export const SLASH_ALIASES = new Map(HELP_COMMANDS.flatMap(({ names }) => names.map((name) => [name, names[0] ?? name] as const)));
export type AppInput =
  | { readonly kind: "prompt"; readonly text: string }
  | { readonly kind: "shell"; readonly command: string }
  | { readonly kind: "slash"; readonly name: string; readonly arg: string; readonly known: boolean };

export function classifyInput(text: string): AppInput {
  const input = text.trim();
  if (input.startsWith("!")) return { kind: "shell", command: input.slice(1).trim() };
  const word = /^\/([^\s]+)(?:\s+([\s\S]*))?$/.exec(input);
  if (word) {
    const name = `/${word[1]?.toLowerCase()}`;
    const canonical = SLASH_ALIASES.get(name);
    if (canonical !== undefined || !name.slice(1).includes("/")) return { kind: "slash", name: canonical ?? name, arg: word[2] ?? "", known: canonical !== undefined };
  }
  return { kind: "prompt", text };
}

export function completeSlash(text: string, cursor: number): Completion | undefined {
  const word = text.slice(0, cursor);
  if (!/^\/[^\s/]*$/.test(word)) return undefined;
  const candidates = [...SLASH_ALIASES.keys()].filter((name) => name.startsWith(word.toLowerCase())).map((name) => ({ insert: name, label: safeLabel(name, 100) }));
  return candidates.length ? { start: 0, end: /^\S*/.exec(text)?.[0].length ?? cursor, candidates } : undefined;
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
      }];
    });
    const end = cursor + (/^\S*/u.exec(text.slice(cursor))?.[0].length ?? 0);
    return candidates.length ? { start: cursor - token.length, end, candidates } : undefined;
  } catch {
    return undefined;
  }
}
