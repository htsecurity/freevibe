/**
 * The composer's `@` words (web spec P02), pure: whether the caret ends an `@` word (the TUI's completeFile
 * token rule), what a pick leaves in the box, and the files the text names, shown as chips.
 */

/** The TUI's rule: an `@` word that starts the text or follows whitespace, up to the caret. */
const AT_WORD_BEFORE = /(?:^|\s)@[^\s"]*$/u;
/** `@name` or `@"name with spaces"` after the start or whitespace. */
const AT_FILES = /(?:^|\s)@(?:"([^"]+)"|([^\s"]+))/gu;

export function atWordBefore(text: string, caret: number): boolean {
  return AT_WORD_BEFORE.test(text.slice(0, caret));
}

/**
 * The text after picking `value` for `[from, to)` and where the caret goes: a folder (`@docs/`) keeps the
 * caret right after it so the user can go on into it; a file gets one space after it.
 */
export function pickFile(text: string, replace: { readonly from: number; readonly to: number }, value: string): { readonly text: string; readonly caret: number } {
  const before = text.slice(0, replace.from);
  const rest = text.slice(replace.to);
  if (value.endsWith("/")) return { text: `${before}${value}${rest}`, caret: replace.from + value.length };
  const spaced = rest.startsWith(" ") ? value : `${value} `;
  return { text: `${before}${spaced}${rest}`, caret: replace.from + value.length + 1 };
}

/** The files the text attaches, in order, each once. */
export function fileChips(text: string): string[] {
  const names = [...text.matchAll(AT_FILES)].map((match) => match[1] ?? match[2] ?? "").filter((name) => name !== "");
  return [...new Set(names)];
}

/** The text without every `@` word naming `name`, spaces tidied. */
export function removeChip(text: string, name: string): string {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const word = new RegExp(`(^|\\s)@(?:"${escaped}"|${escaped})(?=\\s|$|[,.;:!?])`, "gu");
  return text.replace(word, "$1").replace(/\s{2,}/gu, " ").trim();
}
