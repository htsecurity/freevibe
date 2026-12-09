/**
 * From a path a hook names to the project files it may run (S9 sec round 4, R1-01/07/09). Pure.
 *  - Resolved like the runtimes resolve it: relative to the folder it runs from, an absolute path or a
 *    `..` path counted when it lands inside the root, `x` also as `x.<ext>` and `x/index.<ext>` (node,
 *    tsx, deno, python, sh), a folder with a `package.json` also as its `main`, the root (`.`) as the
 *    root manifest's `main` and `index.<ext>`.
 *  - Through the project's in-root links (RealProjectFiles.links): a named path that goes through a link
 *    also counts at the link's target (the copy writes the real path); a link the facts couldn't place
 *    inside the root makes the source unmodelled.
 *  - A glob word becomes a pattern over the project's paths, matching anything below a folder it matches;
 *    a bash brace group matches either branch (`{a,b}`) or anything (`{1..3}`, over-match).
 *  - R1-09's hook folder comes from the paths named directly (`x`, `x.<ext>`), not from a folder's index
 *    or `main`: `eslint src` must not make all of `src/` a hook folder because `src/index.ts` exists.
 */
import path from "node:path";
import { foldName } from "../../fs/deny.js";

/** An in-root link of the real listing: where it leads inside the root, undefined when that can't be told or is outside. */
export interface LinkTarget {
  readonly path: string;
  readonly target: string | undefined;
}

const EXTENSIONS = ["js", "cjs", "mjs", "ts", "cts", "mts", "jsx", "tsx", "json", "node", "py", "sh", "bash", "rb", "pl", "php"];
const RESOLVED = ["", ...EXTENSIONS.map((ext) => `.${ext}`)];
/** A folder runs as its index; Python runs a folder or package as its `__main__.py` / `__init__.py`. */
const INDEXES = [...EXTENSIONS.map((ext) => `index.${ext}`), "__main__.py", "__init__.py"];
/** Files whose folder counts as a hook folder (R1-09): what they load next to them runs too. */
export const CODE_FILE = /\.(?:[cm]?[jt]s|[jt]sx|py|sh|bash|rb|pl|php)$/u;
const MAX_LINK_HOPS = 8;

const isAbsolute = (raw: string): boolean => raw.startsWith("/") || /^[A-Za-z]:[\\/]/u.test(raw);

/** `raw` relative to the root ("" is the root itself); undefined when it is outside or not a path. */
export function projectRel(raw: string, root: string | undefined): string | undefined {
  // A literal `~` is a folder of that name: the shell reader marks an unquoted one an expansion (S9R2-08).
  if (raw.includes("\0")) return undefined;
  if (isAbsolute(raw) || raw === ".." || raw.startsWith("../")) {
    if (root === undefined) return undefined;
    const relative = path.relative(root, path.resolve(root, raw));
    if (path.isAbsolute(relative) || relative === ".." || relative.startsWith(`..${path.sep}`)) return undefined;
    return relative.split(path.sep).join("/");
  }
  const normal = path.posix.normalize(raw).replace(/\/+$/u, "");
  if (normal === "." || normal === "") return "";
  return normal === ".." || normal.startsWith("../") ? projectRel(normal, root) : normal;
}

/** The longest file name any supported file system holds (255 bytes on APFS and ext4, 255 UTF-16 units on NTFS). */
const NAME_MAX = 255;

/**
 * Whether `rel` could name a file at all: no component longer than NAME_MAX UTF-16 units (each unit is at
 * least one byte). A longer word names nothing, so skipping it drops no target; resolving it was the cost of
 * a deeply nested hook text (S9 sec round 5: an 88 KB `sh -c` chain took seconds to index).
 */
export const nameable = (rel: string): boolean => rel.split("/").every((part) => part.length <= NAME_MAX);

/** Where a folder's manifest points (`main`), keyed by the folder ("" is the root). */
export type Mains = ReadonlyMap<string, string>;

const joined = (folder: string, rel: string): string => (folder === "" ? rel : `${folder}/${rel}`);

/** A Python module path (`a.b.c`): what `python -m a.b.c`, `import a.b.c` or `from a.b import c` runs. */
const DOTTED = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)+$/u;

/**
 * The files a dotted last segment names as a Python module (S9R2-04): `<folder>/a/b/c.py`, the package's
 * `c/__init__.py` and `c/__main__.py`, and every `__init__.py` on the way (each runs on import).
 */
function moduleTargets(rel: string): string[] {
  const slash = rel.lastIndexOf("/");
  const name = rel.slice(slash + 1);
  if (!DOTTED.test(name)) return [];
  const folder = slash < 0 ? "" : rel.slice(0, slash);
  const parts = name.split(".");
  const module = joined(folder, parts.join("/"));
  const packages = parts.slice(0, -1).map((_part, index) => joined(folder, `${parts.slice(0, index + 1).join("/")}/__init__.py`));
  return [`${module}.py`, `${module}/__init__.py`, `${module}/__main__.py`, ...packages];
}

/** The files `rel` names directly (itself, with an extension added, or as a Python module). */
export const directTargets = (rel: string): string[] => (rel === "" ? [] : [...RESOLVED.map((suffix) => `${rel}${suffix}`), ...moduleTargets(rel)]);

/** Every file `rel` may run as (module comment). */
export function expandTarget(rel: string, mains: Mains): string[] {
  const main = mains.get(rel);
  const fromMain = main === undefined ? [] : [main].flatMap((value) => {
    const target = projectRel(path.posix.join(rel, value), undefined);
    return target === undefined || target === "" ? [] : RESOLVED.map((suffix) => `${target}${suffix}`);
  });
  const indexes = INDEXES.map((name) => joined(rel, name));
  return rel === "" ? [...fromMain, ...indexes] : [...directTargets(rel), ...indexes, ...fromMain];
}

const folded = (rel: string): string => rel.split("/").map(foldName).join("/");

/** The links by folded path, built once per hook table. */
export type LinkMap = ReadonlyMap<string, string | undefined>;

export const linkMap = (links: readonly LinkTarget[]): LinkMap => new Map(links.map((entry) => [folded(entry.path), entry.target]));

/** `rel` plus the names it has through in-root links; `unmodelled` when a link on the way can't be placed. */
export function throughLinks(rel: string, byPath: LinkMap): { readonly rels: readonly string[]; readonly unmodelled: boolean } {
  if (byPath.size === 0) return { rels: [rel], unmodelled: false };
  const found = new Set<string>([rel]);
  let frontier = [rel];
  for (let hop = 0; hop <= MAX_LINK_HOPS && frontier.length > 0; hop += 1) {
    const next: string[] = [];
    for (const current of frontier) {
      const segments = current.split("/");
      for (let end = 1; end <= segments.length; end += 1) {
        const key = folded(segments.slice(0, end).join("/"));
        if (!byPath.has(key)) continue;
        const target = byPath.get(key);
        if (target === undefined) return { rels: [...found], unmodelled: true };
        const moved = [target, ...segments.slice(end)].filter((part) => part !== "").join("/");
        if (!found.has(moved)) {
          found.add(moved);
          next.push(moved);
        }
      }
    }
    if (hop === MAX_LINK_HOPS && next.length > 0) return { rels: [...found], unmodelled: true };
    frontier = next;
  }
  return { rels: [...found], unmodelled: false };
}

/** A glob's regex source; a `{a,b}` group is either branch, a `{1..3}` range anything (over-match). */
function globSource(glob: string): string {
  let source = "";
  for (let at = 0; at < glob.length; at += 1) {
    const char = glob[at] ?? "";
    const close = char === "{" ? glob.indexOf("}", at) : -1;
    const group = close > at ? glob.slice(at + 1, close) : undefined;
    if (char === "*") {
      const double = glob[at + 1] === "*";
      source += double ? ".*" : "[^/]*";
      if (double) at += 1;
    } else if (char === "?") source += "[^/]";
    else if (char === "[") {
      const end = glob.indexOf("]", at + 2);
      source += end < 0 ? "\\[" : "[^/]";
      if (end >= 0) at = end;
    } else if (group !== undefined && group.includes("{")) {
      // A nested group: anything up to the last `}` (over-match).
      source += ".*";
      at = glob.lastIndexOf("}");
    } else if (group !== undefined && (group.includes(",") || group.includes(".."))) {
      source += group.includes(",") ? `(?:${group.split(",").map(globSource).join("|")})` : ".*";
      at = close;
    } else source += char.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  }
  return source;
}

/** A glob word as a pattern over project paths (any case), matching anything below a folder it matches. */
export function globPattern(glob: string): RegExp {
  return new RegExp(`^${globSource(glob)}(?:/.*)?$`, "iu");
}
