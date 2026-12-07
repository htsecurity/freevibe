import { z } from "zod";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import type { PreparedCall, Tool, ToolContext, ToolResult } from "../types.js";
import { confinePath } from "../fs/confine.js";
import { deniedByName } from "../fs/deny.js";
import { walkProject, skipsFor } from "./list-files.js";
import { cutLine } from "./truncate.js";

/**
 * `project_map`: a compact index of the repository (folders, files with line counts, and exported
 * symbols for code files). The agent reads one ~1.2k-token map instead of opening a dozen files to
 * orient itself, which is the cheapest large saving available on exploration turns.
 */

const CODE_EXT = /\.(?:[cm]?[jt]sx?|py|rs|go|rb|php|java|kt|swift|cs|c|h|hpp|cpp|cc|scala|ex|lua|vue|svelte|astro)$/iu;
const SYMBOL = /^\s*(?:export\s+(?:default\s+)?(?:async\s+)?(?:function|class|const|let|var|interface|type|enum)|def\s|class\s|func\s|pub\s+(?:fn|struct|enum|trait|mod)|impl\s|(?:public|private|protected)?\s*(?:class|interface|enum)\s)/u;
const MAX_SYMBOLS_PER_FILE = 6;
const MAX_HEAD_LINES = 400;

export interface RepoMapOptions {
  /** Hard character cap (default 5_500, about 1.4k tokens). */
  readonly maxChars?: number;
  /** Never open more than this many code files for symbols. */
  readonly maxCodeFiles?: number;
}

function symbolsOf(text: string): string[] {
  const found: string[] = [];
  const lines = text.split("\n");
  for (let i = 0; i < Math.min(lines.length, MAX_HEAD_LINES); i += 1) {
    const line = lines[i] ?? "";
    if (!SYMBOL.test(line)) continue;
    const name = /(?:function|class|const|let|var|interface|type|enum|def|func|fn|struct|trait|mod|impl)\s+([A-Za-z_$][\w$]*)/u.exec(line)?.[1];
    if (name && !found.includes(name)) found.push(name);
    if (found.length >= MAX_SYMBOLS_PER_FILE) break;
  }
  return found;
}

export interface BuildRepoMapResult {
  readonly text: string;
  readonly files: number;
  readonly truncated: boolean;
}

/** Builds the map text. Pure read: no process, no network, respects .gitignore and denied names. */
export async function buildRepoMap(context: Pick<ToolContext, "root" | "signal">, options: RepoMapOptions = {}): Promise<BuildRepoMapResult> {
  const maxChars = options.maxChars ?? 5_500;
  const maxCodeFiles = options.maxCodeFiles ?? 60;
  const path = await confinePath(context.root, ".");
  if (!path.ok) return { text: "The project folder cannot be listed.", files: 0, truncated: false };
  const start = path;

  const folders = new Map<string, number>();
  const files: { rel: string; lines: number; size: number }[] = [];
  let truncated = false;

  const walk = walkProject({
    root: context.root,
    start,
    skipDirs: skipsFor(start, [".git", "node_modules", "dist", "build", ".next", "coverage", ".venv", "__pycache__", "target", "vendor"]),
    ...(context.signal ? { signal: context.signal } : {}),
    onLimit: () => { truncated = true; },
  });

  for await (const entry of walk) {
    if (entry.kind === "dir") {
      const parent = entry.rel.includes("/") ? entry.rel.slice(0, entry.rel.lastIndexOf("/")) : "";
      folders.set(parent, (folders.get(parent) ?? 0) + 1);
      continue;
    }
    if (entry.kind !== "file") continue;
    if (files.length > 4_000) { truncated = true; break; }
    const info = await stat(entry.abs).catch(() => undefined);
    if (!info?.isFile()) continue;
    let lines = Math.max(1, Math.round(info.size / 40));
    if (CODE_EXT.test(entry.rel) && info.size < 400_000) {
      const text = await readFile(entry.abs, "utf8").catch(() => "");
      if (text) lines = text.split("\n").length;
    }
    files.push({ rel: entry.rel, lines, size: info.size });
  }

  files.sort((a, b) => a.rel.localeCompare(b.rel));

  const out: string[] = [];
  let used = 0;
  const push = (line: string): boolean => {
    if (used + line.length + 1 > maxChars) { truncated = true; return false; }
    out.push(line);
    used += line.length + 1;
    return true;
  };

  push(`Project map: ${files.length} files (one line per file, Nl = lines). Use read_file with offset/limit for details.`);
  const tree = new Map<string, string[]>();
  for (const file of files) {
    const dir = file.rel.includes("/") ? file.rel.slice(0, file.rel.lastIndexOf("/")) : ".";
    const list = tree.get(dir) ?? [];
    list.push(file.rel);
    tree.set(dir, list);
  }

  let codeFilesLeft = maxCodeFiles;
  for (const [dir, list] of tree) {
    const children = folders.get(dir) ?? 0;
    if (!push(`\n${dir === "." ? "./" : `${dir}/`}${children > 0 ? ` (+${children} subdirs)` : ""}`)) break;
    for (const rel of list) {
      const file = files.find((candidate) => candidate.rel === rel);
      if (!file) continue;
      let line = `  ${file.rel} ${file.lines}l`;
      if (CODE_EXT.test(file.rel) && codeFilesLeft > 0 && !truncated) {
        codeFilesLeft -= 1;
        const text = await readFile(join(context.root, file.rel), "utf8").catch(() => "");
        const symbols = text ? symbolsOf(text) : [];
        if (symbols.length > 0) line += ` — ${symbols.join(", ")}`;
      }
      if (!push(cutLine(line, 200))) break;
    }
  }

  if (truncated) out.push("[map truncated: open a folder with list_files for the rest]");
  return { text: out.join("\n"), files: files.length, truncated };
}

const schema = z.object({ max_chars: z.number().int().min(500).max(20_000).optional() });
type Args = z.infer<typeof schema>;

export function createProjectMapTool(): Tool<Args> {
  return {
    name: "project_map",
    kind: "read",
    def: {
      type: "function",
      function: {
        name: "project_map",
        description: "Compact index of the repository: folders, files with line counts and exported symbols. Call it once instead of reading many files to orient yourself.",
        parameters: {
          type: "object",
          properties: { max_chars: { type: "integer", description: "Character budget (default 5500)" } },
        },
      },
    },
    parse(raw) {
      const parsed = schema.safeParse(typeof raw === "string" ? JSON.parse(raw) : raw);
      return parsed.success ? { ok: true, args: parsed.data } : { ok: false, error: "Expected {max_chars?: integer}." };
    },
    async prepare(args): Promise<PreparedCall<Args>> {
      if (args.max_chars !== undefined && (args.max_chars < 500 || args.max_chars > 20_000)) {
        return { name: "project_map", args, refusal: "max_chars must be between 500 and 20000." };
      }
      return { name: "project_map", args };
    },
    async execute(args, context): Promise<ToolResult> {
      const capped = Math.min(args.max_chars ?? 5_500, Math.max(2_000, context.outBudgetChars));
      const map = await buildRepoMap(context, { maxChars: capped });
      return {
        ok: true,
        content: context.redactor.redact(map.text),
        summary: {
          en: `${map.files} files${map.truncated ? " (truncated)" : ""}`,
          es: `${map.files} archivos${map.truncated ? " (recortado)" : ""}`,
        },
      };
    },
  };
}

/** Exported for tests: the symbol extractor. */
export const _symbolsOf = symbolsOf;

/** True when `rel` is a denied name (re-export keeps the tool file self-contained in tests). */
export const _denied = deniedByName;
