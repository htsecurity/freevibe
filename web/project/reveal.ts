/**
 * Invisible characters on cards spelled as `⟨U+202E⟩` (web spec P45, P46, §7.4), the same set and words as
 * the TUI's `revealInvisible` (src/lib/sanitize.ts; tests/web-card-reveal.test.ts keeps them equal): every
 * control, format, surrogate, line or paragraph separator and default-ignorable code point. A diff row keeps
 * its tabs (code indentation), as the permission rules ignore them there.
 */
const INVISIBLE_ALL = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/gu;
const DIFF_INVISIBLE = /[^\t\P{Cc}]|[\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/gu;

const spell = (char: string): string => `⟨U+${(char.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}⟩`;

/** A command, path, URL or the model's words with every invisible character spelled out. */
export function revealText(text: string): string {
  return text.replace(INVISIBLE_ALL, spell);
}

/** A diff row: tabs stay, every other invisible character is spelled out. */
export function revealDiffText(text: string): string {
  return text.replace(DIFF_INVISIBLE, spell);
}
