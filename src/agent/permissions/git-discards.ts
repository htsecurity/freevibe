/**
 * git subcommands that throw away work with no way back (§5.3 red list; review 2026-12-07 L3), like
 * `rm -rf` and `git reset --hard`. Short flags keep their case: `branch -D` deletes, `-d` does not.
 */

const lowered = (args: readonly string[]): readonly string[] => args.map((arg) => arg.toLowerCase());
/** A short cluster holding one of `letters` (case-sensitive), or the long flag. */
const hasFlag = (args: readonly string[], letters: string, long: readonly string[]): boolean =>
  args.some((arg) => long.includes(arg) || (/^-[A-Za-z]+$/u.test(arg) && [...arg.slice(1)].some((letter) => letters.includes(letter))));
/** The whole working tree as a pathspec: `.` or `:/` (the top). */
const wholeTree = (args: readonly string[]): boolean => args.some((arg) => arg === "." || arg === ":/" || arg.startsWith(":(top)"));

type Rule = (args: readonly string[]) => boolean;

const RULE_LIST: Readonly<Record<string, Rule>> = {
  reset: (args) => lowered(args).includes("--hard"),
  clean: (args) => hasFlag(args, "f", ["--force"]),
  rm: (args) => hasFlag(args, "rf", ["--force"]),
  checkout: (args) => wholeTree(args) || hasFlag(args, "f", ["--force"]),
  switch: (args) => hasFlag(args, "f", ["--force", "--discard-changes"]),
  restore: wholeTree,
  stash: (args) => ["clear", "drop"].includes((args[0] ?? "").toLowerCase()),
  branch: (args) => hasFlag(args, "D", []) || (hasFlag(args, "d", ["--delete"]) && hasFlag(args, "f", ["--force"])),
  "read-tree": (args) => args.includes("--reset") && hasFlag(args, "u", []),
  // Review 2026-12-11: deleting a ref, emptying the reflog, removing a worktree with its changes.
  "update-ref": (args) => hasFlag(args, "d", ["--stdin"]),
  reflog: (args) => ["expire", "delete"].includes((args[0] ?? "").toLowerCase()),
  worktree: (args) => (args[0] ?? "").toLowerCase() === "remove" && hasFlag(args, "f", ["--force"]),
};
/** A Map, so a subcommand named like an Object property (`constructor`) finds no rule. */
const RULES: ReadonlyMap<string, Rule> = new Map(Object.entries(RULE_LIST));

/** Whether `git <sub> <args>` discards work. */
export function gitDiscardsWork(sub: string, args: readonly string[]): boolean {
  return RULES.get(sub)?.(args) === true;
}
