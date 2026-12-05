/**
 * Content sniffers for the review tables (spec §15.9.2, S18): `binary`, the `executable-format`
 * magic numbers and the git-config sniff behind `git-adjacent`. Pure, and linear in the input: the
 * bytes are untrusted model output of up to 50 MB, read on the main thread.
 */

/** `binary`: a NUL in this many leading bytes (or invalid UTF-8 anywhere). */
const BINARY_SNIFF_BYTES = 8 * 1024;

/** `binary`: a NUL in the first 8 KB, or invalid UTF-8 anywhere. */
export function isBinaryContent(content: Uint8Array): boolean {
  if (content.subarray(0, BINARY_SNIFF_BYTES).includes(0)) return true;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(content);
    return false;
  } catch {
    return true;
  }
}

const MAGICS: readonly (readonly number[])[] = [
  [0x7f, 0x45, 0x4c, 0x46],
  [0xfe, 0xed, 0xfa, 0xce],
  [0xfe, 0xed, 0xfa, 0xcf],
  [0xce, 0xfa, 0xed, 0xfe],
  [0xcf, 0xfa, 0xed, 0xfe],
  [0xca, 0xfe, 0xba, 0xbe],
  // Fat Mach-O with 64-bit offsets: not in the §15.9.2 list, added on the over-blocking side.
  [0xca, 0xfe, 0xba, 0xbf],
  [0x4d, 0x5a],
  [0x00, 0x61, 0x73, 0x6d],
];

/**
 * A CPython bytecode header: a 16-bit little-endian magic, then `0d 0a`. Bounded to the ranges
 * CPython has used (3.x: 2900–4095; 1.5–2.7: 20121–62211 rounded out), so a CRLF text file that
 * starts with two printable characters (`/*`, `OK`) is not mistaken for one.
 */
function isPycHeader(content: Uint8Array): boolean {
  if (content.length < 4 || content[2] !== 0x0d || content[3] !== 0x0a) return false;
  const magic = (content[0] ?? 0) | ((content[1] ?? 0) << 8);
  return (magic >= 2900 && magic < 4096) || (magic >= 50_000 && magic < 63_000) || magic === 20_121;
}

export function hasExecutableMagic(content: Uint8Array): boolean {
  return MAGICS.some((magic) => magic.every((byte, i) => content[i] === byte)) || isPycHeader(content);
}

/* ───────────────────────── git config ───────────────────────── */

/**
 * The §15.9.2 sections, plus (over-blocking, A13.12 Risk 16) every other section whose keys make git
 * run a command, trust a folder or reach out: pager, difftool, mergetool, hook, remote (uploadpack,
 * receivepack, vcs), protocol, submodule (update = !cmd), sendemail, web, browser, man, guitool,
 * interactive (diffFilter), trailer, ssh, receive, safe (directory), init (templateDir), lfs.
 */
const GIT_RISKY_SECTIONS = new Set([
  "core", "alias", "filter", "diff", "merge", "credential", "include", "includeif", "gpg", "sequence", "url", "uploadpack",
  "pager", "difftool", "mergetool", "hook", "remote", "protocol", "submodule", "sendemail", "web", "browser", "man",
  "guitool", "interactive", "trailer", "ssh", "receive", "safe", "init", "lfs",
]);

/**
 * One header at a fixed position (sticky): `[section]`, `[section "sub"]` or the legacy
 * `[section.sub]`. No two adjacent `\s*` runs, so a failed match costs one pass over the line.
 */
const SECTION_HEADER = /\[([A-Za-z0-9.-]+)(?:\s+"(?:[^"\\]|\\.)*")?\s*\]/y;
const COMMENT_OR_BLANK = /^\s*([#;].*)?$/;
/** After a header, `:` or `(` means Markdown (`[url]: https://…`, `[text](x.md)`); git rejects such a line. */
const MARKDOWN_AFTER_HEADER = new Set([":", "("]);

export interface GitConfigSniff {
  /** Risky section names found (lowercase, without subsection). */
  readonly sections: readonly string[];
  /** The headers of those sections and the key lines inside them. */
  readonly lines: readonly string[];
}

function skipSpaces(line: string, from: number): number {
  let at = from;
  while (at < line.length && /\s/.test(line.charAt(at))) at += 1;
  return at;
}

const sectionOf = (name: string): string => (name.split(".")[0] ?? "").toLowerCase();

/** Every header git reads at the start of this line (git accepts several, and a key after them). */
function headersOf(line: string): readonly string[] {
  const found: string[] = [];
  let at = skipSpaces(line, 0);
  while (line.charAt(at) === "[") {
    SECTION_HEADER.lastIndex = at;
    const header = SECTION_HEADER.exec(line);
    if (header === null) break;
    found.push(sectionOf(header[1] ?? ""));
    at = skipSpaces(line, SECTION_HEADER.lastIndex);
  }
  return found.length > 0 && MARKDOWN_AFTER_HEADER.has(line.charAt(at)) ? [] : found;
}

/**
 * The git-config sniff (`git-adjacent`): line by line, as git splits them (`\n` only; a lone `\r` is
 * whitespace to git). The file need not parse as a whole. The section that follows a line is its
 * last header; the line is shown when any of its headers is risky.
 */
export function sniffGitConfig(text: string): GitConfigSniff {
  const sections: string[] = [];
  const lines: string[] = [];
  let inRisky = false;
  for (const rawLine of text.replace(/^\uFEFF/, "").split("\n")) {
    const line = rawLine.replaceAll("\r", " ").trimEnd();
    const headers = headersOf(line);
    if (headers.length > 0) {
      const risky = headers.filter((section) => GIT_RISKY_SECTIONS.has(section));
      inRisky = GIT_RISKY_SECTIONS.has(headers[headers.length - 1] ?? "");
      sections.push(...risky);
      if (risky.length > 0) lines.push(line);
    } else if (inRisky && !COMMENT_OR_BLANK.test(line)) {
      lines.push(line);
    }
  }
  return { sections, lines };
}
