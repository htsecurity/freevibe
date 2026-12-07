/**
 * Options read the way getopt reads them (review 2026-12-07 C1, M2): short clusters (`-0r`, `-euo X`),
 * values attached (`-oL`, `-Ilib`) or in the next word, `--long=value` and `--long value`. A value
 * option read as a plain flag turns its value into the command or the script, so a caller that needs
 * to know what runs treats any option missing from the grammar as unknown (fail closed).
 */

export interface OptionGrammar {
  /** Short flags that take no value. */
  readonly plain: string;
  /** Short flags whose value is the rest of the cluster or the next word. */
  readonly valued: string;
  /** Short flags whose optional value can only be attached (`xargs -i{}`, `perl -Mstrict`). */
  readonly attachedOnly?: string;
  readonly longPlain?: readonly string[];
  readonly longValued?: readonly string[];
  /** `--name=value` for any name: its value can't be taken for the next word. */
  readonly anyLongWithValue?: boolean;
}

/** How many words one short cluster takes, or undefined when one of its letters is unknown. */
function shortCluster(grammar: OptionGrammar, word: string): 1 | 2 | undefined {
  const letters = word.slice(1);
  for (let at = 0; at < letters.length; at += 1) {
    const letter = letters.charAt(at);
    if (grammar.valued.includes(letter)) return at === letters.length - 1 ? 2 : 1;
    if (grammar.attachedOnly?.includes(letter) === true) return 1;
    if (!grammar.plain.includes(letter)) return undefined;
  }
  return 1;
}

/** How many words one long option takes, or undefined when it is unknown. */
function longOption(grammar: OptionGrammar, word: string): 1 | 2 | undefined {
  const eq = word.indexOf("=");
  const name = eq < 0 ? word : word.slice(0, eq);
  if (grammar.longValued?.includes(name) === true) return eq < 0 ? 2 : 1;
  if (grammar.longPlain?.includes(name) === true) return 1;
  return eq >= 0 && grammar.anyLongWithValue === true ? 1 : undefined;
}

/** How many words one option word (`-x…`, `+x…`, `--x…`) takes, or undefined when the grammar does not know it. */
export function optionWidth(grammar: OptionGrammar, word: string): 1 | 2 | undefined {
  if (word.startsWith("--")) return longOption(grammar, word);
  return word.length > 1 ? shortCluster(grammar, word) : undefined;
}
