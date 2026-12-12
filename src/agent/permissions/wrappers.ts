/**
 * Wrappers that run the next word as a command (`env`, `xargs`, `exec`, `time`, `nice`…) and the
 * grammar of their own options (review 2026-12-07 C1). A value option read as a plain flag turns its
 * value into "the command" (`exec -a ls rm -rf ~` would look like `ls`), so each wrapper's options are
 * read the way getopt reads them: short clusters (`-0r`, `-cla NAME`), attached values (`-oL`,
 * `-I{}`, `-n1`), `--long=value`, and `--` ending the options. Fail closed: an option a wrapper is not
 * known to take makes the command uncertain (hidden), since what really runs can't be told.
 */
import { optionWidth, type OptionGrammar } from "./option-grammar.js";

export const WRAPPERS: ReadonlySet<string> = new Set([
  "sudo", "doas", "env", "command", "builtin", "exec", "nohup", "time", "nice", "xargs", "timeout", "stdbuf", "busybox",
]);

interface WrapperGrammar extends OptionGrammar {
  /** `nice -10`: a dash and a number is the old adjustment form. */
  readonly numericFlag?: boolean;
}

const GRAMMARS: Readonly<Record<string, WrapperGrammar>> = {
  sudo: {
    plain: "AbBEeHiKklnPSsVv", valued: "CDghpRrTtUu",
    longPlain: ["--askpass", "--background", "--bell", "--preserve-env", "--edit", "--set-home", "--login", "--remove-timestamp", "--reset-timestamp", "--list", "--non-interactive", "--preserve-groups", "--stdin", "--shell", "--validate"],
    longValued: ["--user", "--group", "--chdir", "--host", "--prompt", "--role", "--type", "--other-user", "--close-from", "--chroot", "--command-timeout"],
  },
  doas: { plain: "nsL", valued: "uC" },
  env: {
    plain: "i0v", valued: "uCSP",
    longPlain: ["--ignore-environment", "--null", "--debug"], longValued: ["--unset", "--chdir", "--split-string"],
  },
  command: { plain: "pvV", valued: "" },
  builtin: { plain: "", valued: "" },
  exec: { plain: "cl", valued: "a" },
  nohup: { plain: "", valued: "" },
  time: { plain: "pvqalh", valued: "of", longPlain: ["--portability", "--verbose", "--quiet", "--append"], longValued: ["--output", "--format"] },
  nice: { plain: "", valued: "n", longValued: ["--adjustment"], numericFlag: true },
  xargs: {
    plain: "0rtpxo", valued: "ILnPdEsaJRS", attachedOnly: "iel",
    longPlain: ["--null", "--no-run-if-empty", "--verbose", "--interactive", "--exit", "--open-tty", "--replace"],
    longValued: ["--max-lines", "--max-args", "--max-procs", "--delimiter", "--arg-file", "--eof", "--max-chars", "--process-slot-var"],
  },
  timeout: { plain: "vfp", valued: "sk", longPlain: ["--preserve-status", "--foreground", "--verbose"], longValued: ["--signal", "--kill-after"] },
  stdbuf: { plain: "", valued: "ioe", longValued: ["--input", "--output", "--error"] },
  busybox: { plain: "", valued: "" },
};

/** Numbers and durations a wrapper takes as operands (`timeout 1.5`, `timeout 10s`). */
const NUMERIC = /^\d+(\.\d+)?[a-z]?$/u;
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/u;

/** How many words one option word takes, or undefined when the wrapper does not know it. */
function wrapperOptionWidth(name: string, grammar: WrapperGrammar, word: string): 1 | 2 | undefined {
  if (name === "env" && word === "-") return 1;
  if (grammar.numericFlag === true && /^-\d+$/u.test(word)) return 1;
  return optionWidth(grammar, word);
}

export interface WrapperOptions {
  /** Index of the word the wrapper runs. */
  readonly next: number;
  /** An option the wrapper is not known to take: what runs can't be told. */
  readonly unknown: boolean;
  /** The wrapper only reports on the next word (`command -v node`) and runs nothing. */
  readonly runsNothing: boolean;
}

/** Past a wrapper's own options (and their values), assignments and numbers, from index `from`. */
export function wrapperOptions(name: string, words: readonly string[], from: number): WrapperOptions {
  const grammar = GRAMMARS[name] ?? { plain: "", valued: "" };
  let unknown = false;
  let runsNothing = false;
  let i = from;
  while (i < words.length) {
    const word = words[i] ?? "";
    if (word === "--") return { next: i + 1, unknown, runsNothing };
    if (!word.startsWith("-")) {
      if (!ASSIGNMENT.test(word) && !NUMERIC.test(word)) break;
      i += 1;
      continue;
    }
    const width = wrapperOptionWidth(name, grammar, word);
    unknown ||= width === undefined;
    runsNothing ||= name === "command" && /^-[pvV]*[vV]/u.test(word);
    i += width ?? 1;
  }
  return { next: i, unknown, runsNothing };
}

/** Shell keywords a command can stand after (`! rm`, `then rm`), as classify.ts skips them. */
const KEYWORDS: ReadonlySet<string> = new Set(["!", "if", "then", "else", "elif", "while", "until", "do", "coproc"]);

/**
 * Whether the next word of a simple command is the name of what runs: so far only keywords, assignments
 * and wrappers with their options (`x=1`, `sudo`, `nice -n 5`, `env A=1 --`). A wrapper that only reports
 * on the next word (`command -v`) runs nothing.
 */
export function awaitsCommandName(words: readonly string[]): boolean {
  let i = 0;
  while (i < words.length && KEYWORDS.has(words[i] ?? "")) i += 1;
  while (i < words.length) {
    while (i < words.length && ASSIGNMENT.test(words[i] ?? "")) i += 1;
    if (i >= words.length) return true;
    const name = (words[i] ?? "").split(/[\\/]/u).pop()?.toLowerCase().replace(/\.exe$/u, "") ?? "";
    if (!WRAPPERS.has(name)) return false;
    const options = wrapperOptions(name, words, i + 1);
    if (options.runsNothing) return false;
    i = options.next;
  }
  return true;
}
