/**
 * Canonical names (spec §15.9.3, S18). One path component at a time:
 *   1. NFKC;
 *   2. strip Default_Ignorable_Code_Point (ZWNJ, soft hyphen, ZWSP…);
 *   3. toUpperCase().toLowerCase() (ß → ss, Kelvin sign → k);
 *   4. NFKC again;
 *   5. on win32, strip an NTFS stream suffix (`:…`) and trailing dots and spaces.
 * Steps 1–4 repeat until the name stops changing (at most MAX_FOLD_ROUNDS rounds): one round folds
 * `ẞ` (U+1E9E) only to `ß`, while APFS treats `ẞ`, `ß` and `ss` as one name [ran here].
 *
 * The fold over-matches on purpose: over-matching only flags or blocks more (A13.12 Risk 16). It
 * stands in for the case and normalization folding of APFS, HFS+ and NTFS without a case-fold table,
 * so no new dependency. Short names (`GIT~1`) are blocked, never resolved; on win32 so are the
 * reserved device names (`CON`, `NUL`, `COM1`…). Used for the `.git` skip, the deny list, both review
 * tables and apply, at copy-in and at apply. Pure: no file system.
 */

const DEFAULT_IGNORABLE = /\p{Default_Ignorable_Code_Point}/gu;
const TRAILING_DOTS_SPACES = /[. ]+$/;
/** NTFS alternate data streams: `name:stream:$TYPE`; `.git::$INDEX_ALLOCATION` is the `.git` folder. */
const STREAM_SUFFIX = /:.*$/s;
/** Steps 1–4 reach a fixed point within 2 rounds on every single code point up to U+10FFFF [ran here]; 4 leaves room. */
const MAX_FOLD_ROUNDS = 4;
const SEPARATORS = /[\\/]/;
/** §15.9.3: run on the folded name, so a fullwidth tilde and digit (U+FF5E, U+FF11) are caught too. */
const SHORT_NAME = /~\d+(\.[^.]{0,3})?$/;

/** Windows device names, reserved with any extension (superscript digits fold to digits under NFKC). */
const RESERVED = new Set([
  "con", "prn", "aux", "nul", "conin$", "conout$", "clock$",
  ...["0", "1", "2", "3", "4", "5", "6", "7", "8", "9"].flatMap((digit) => [`com${digit}`, `lpt${digit}`]),
]);

/**
 * The result for one component. Anything but `name` must be blocked by the caller: `short-name` →
 * block `short-name`; `reserved-name` (win32 only: a device name, or any `:`, which NTFS reads as a
 * stream) and `not-a-name` (folds to "", ".", "..") have no BlockReason of their own, so review maps
 * them to `special-file` and `name-collision` (flags.ts).
 */
export type CanonicalComponent =
  | { readonly kind: "name"; readonly name: string }
  | { readonly kind: "short-name"; readonly name: string }
  | { readonly kind: "reserved-name"; readonly name: string }
  | { readonly kind: "not-a-name"; readonly name: string };

const foldRound = (name: string): string => name.normalize("NFKC").replace(DEFAULT_IGNORABLE, "").toUpperCase().toLowerCase().normalize("NFKC");

/** Steps 1–4, repeated to a fixed point. */
function foldCase(component: string): string {
  let folded = foldRound(component);
  for (let round = 1; round < MAX_FOLD_ROUNDS; round += 1) {
    const next = foldRound(folded);
    if (next === folded) break;
    folded = next;
  }
  return folded;
}

/** Steps 1–5 only: the folded spelling, with no verdict. */
export function foldComponent(component: string, platform: NodeJS.Platform = process.platform): string {
  const folded = foldCase(component);
  return platform === "win32" ? folded.replace(STREAM_SUFFIX, "").replace(TRAILING_DOTS_SPACES, "") : folded;
}

/** An 8.3-looking name (`git~1`, `packag~1.jso`). Takes a folded name. */
export function isShortName(folded: string): boolean {
  return SHORT_NAME.test(folded);
}

/** A Windows device name with any extension (`nul.txt`, `con .txt`). Takes a folded name. */
export function isWindowsReservedName(folded: string): boolean {
  const stem = (folded.split(".")[0] ?? "").trimEnd();
  return RESERVED.has(stem);
}

/** canonical(component): the folded name and whether it is usable as a name at all. */
export function canonical(component: string, platform: NodeJS.Platform = process.platform): CanonicalComponent {
  const name = foldComponent(component, platform);
  if (name === "" || name === "." || name === "..") return { kind: "not-a-name", name };
  if (isShortName(name)) return { kind: "short-name", name };
  if (platform === "win32" && (isWindowsReservedName(name) || foldCase(component).includes(":"))) return { kind: "reserved-name", name };
  return { kind: "name", name };
}

/** Every component of a relative path (either separator), folded; empty and `.` segments dropped. */
export function canonicalSegments(relPath: string, platform: NodeJS.Platform = process.platform): readonly string[] {
  return relPath
    .split(SEPARATORS)
    .filter((segment) => segment !== "" && segment !== ".")
    .map((segment) => foldComponent(segment, platform));
}

/** The canonical spelling of a whole relative path, `/`-joined; "" is the project root. */
export function canonicalKey(relPath: string, platform: NodeJS.Platform = process.platform): string {
  return canonicalSegments(relPath, platform).join("/");
}
