/**
 * The tool table of Full mode's closed grammar (full-grammar.ts): every command name Full may run
 * unasked, with its exact flag spellings and what its operands are. A name, flag or flag value not
 * written here asks. No prefixes, no `--opt=value`, no short clusters unless the cluster is listed,
 * and a flag's value is always the next word (`-n 5`, never `-n5`). Each entry is justified in
 * docs/decisions.md (2026-12-07, slice C rebuild).
 */
const flags = (none, valued = {}) => ({
    ...Object.fromEntries(none.map((flag) => [flag, "none"])),
    ...valued,
});
/** The -E and -w clusters agents type (review F3), spelled exactly; `-R` stays out (GNU grep follows every link with it). */
const GREP_CLUSTERS = ["-rE", "-nE", "-iE", "-rnE", "-rniE", "-rnw", "-rniw"];
const GREP_FLAGS = flags(["-n", "-i", "-r", "-l", "-c", "-v", "-w", "-E", "-F", "-o", "-h", "-H", "-s", "-q", "-rn", "-ri", "-rl", "-in", "-il", "-ni", "-rni", "-rin", ...GREP_CLUSTERS], { "-e": "text", "-A": "number", "-B": "number", "-C": "number" });
const RG_FLAGS = flags(["-n", "-i", "-l", "-c", "-w", "-F", "-S", "-v", "--files", "--hidden", "--no-ignore"], { "-e": "text", "-t": /^[A-Za-z]{1,20}$/u, "-A": "number", "-B": "number", "-C": "number" });
/** find -name/-iname patterns: `*` is the only glob character (quoted, since the scanner rejects it bare). */
const FIND_NAME = /^[A-Za-z0-9_.*][A-Za-z0-9_.*-]*$/u;
/** find -path: a plain project path, no glob character at all. */
const FIND_PATH = /^[A-Za-z0-9_./][A-Za-z0-9_./-]*$/u;
const HEAD_FLAGS = flags([], { "-n": "number", "-c": "number" });
/** Read-only file and text tools, and the file changes inside the project. */
export const FILE_TOOLS = {
    ls: { flags: flags(["-l", "-a", "-la", "-al", "-lh", "-lah", "-alh", "-A", "-1", "-R", "-t", "-lt", "-ltr", "-S", "-d", "-F", "-h"]), operands: "paths" },
    cat: { flags: flags(["-n"]), operands: "paths", filter: true },
    head: { flags: HEAD_FLAGS, operands: "paths", filter: true, count: true },
    tail: { flags: HEAD_FLAGS, operands: "paths", filter: true, count: true },
    wc: { flags: flags(["-l", "-w", "-c", "-m"]), operands: "paths", filter: true },
    file: { flags: flags(["-b"]), operands: "paths", minOperands: 1 },
    stat: { flags: {}, operands: "paths", minOperands: 1 },
    du: { flags: flags(["-s", "-h", "-sh"]), operands: "paths" },
    pwd: { flags: {}, operands: "none" },
    echo: { flags: flags(["-n"]), operands: "texts" },
    // No -r: a recursive diff follows a link inside either folder and prints a file outside (recheck C-R1-2).
    diff: { flags: flags(["-u", "-q"]), operands: "paths", minOperands: 2, maxOperands: 2, regularFiles: true },
    grep: { flags: GREP_FLAGS, operands: "pattern-paths", filter: true, patternFlags: ["-e"] },
    rg: { flags: RG_FLAGS, operands: "pattern-paths", filter: true, patternFlags: ["-e", "--files"] },
    find: {
        flags: flags(["-print"], { "-name": FIND_NAME, "-iname": FIND_NAME, "-path": FIND_PATH, "-type": ["f", "d", "l"], "-maxdepth": "number", "-mindepth": "number" }),
        operands: "paths",
        flagsAnywhere: true,
    },
    tree: { flags: flags(["-a", "-d", "-f"], { "-L": "number", "-I": "text" }), operands: "paths" },
    sort: { flags: flags(["-n", "-r", "-u", "-nr", "-rn", "-f"], { "-k": "text", "-t": "text" }), operands: "paths", filter: true },
    uniq: { flags: flags(["-c", "-d", "-u"]), operands: "paths", maxOperands: 1, filter: true },
    cut: { flags: flags([], { "-d": "text", "-f": "text", "-c": "text" }), operands: "paths", filter: true },
    tr: { flags: flags(["-d", "-s"]), operands: "texts", minOperands: 1, maxOperands: 2, filter: true },
    mkdir: { flags: flags(["-p"]), operands: "paths", minOperands: 1, writes: true },
    touch: { flags: {}, operands: "paths", minOperands: 1, writes: true },
    // No flags: `-r`/`-R` copy a tree, which may hold links into the landing folder (C rebuild, ~13:50).
    cp: { flags: {}, operands: "paths", minOperands: 2, writes: true, destination: true },
    mv: { flags: {}, operands: "paths", minOperands: 2, writes: true, destination: true },
    rm: { flags: {}, operands: "paths", minOperands: 1, writes: true },
};
/**
 * The TypeScript compiler (type check only: without --noEmit it writes wherever tsconfig's outDir
 * points, outside the project too; review C-BYP-4), ESLint and Prettier, with no flag that loads a
 * config, plugin or formatter from elsewhere.
 */
export const DEV_TOOLS = {
    tsc: { flags: flags(["--noEmit"], { "-p": "path", "--project": "path" }), operands: "none", requires: ["--noEmit"] },
    eslint: { flags: flags(["--fix", "--quiet"]), operands: "paths", writes: true, globs: true, inPlace: ["--fix"] },
    prettier: { flags: flags(["--check", "--write", "-c", "-w", "-l", "--list-different"]), operands: "paths", writes: true, globs: true, inPlace: ["--write", "-w"] },
};
/**
 * git subcommands: reads, staging, a commit with a message, and unstaging. No global option is
 * accepted, and none runs unasked unless the project holds its repository's own `.git` (full-grammar.ts).
 */
export const GIT_SUBCOMMANDS = {
    status: { flags: flags(["-s", "--short", "-b", "-sb", "--porcelain"]), operands: "paths", flagsAnywhere: true },
    diff: { flags: flags(["--stat", "--cached", "--staged", "--name-only", "--name-status", "--shortstat"]), operands: "refs", pathsAfterDashDash: true, flagsAnywhere: true },
    log: { flags: flags(["--oneline", "--stat", "--graph", "--decorate", "--all", "-p"], { "-n": "number" }), operands: "refs", count: true, pathsAfterDashDash: true, flagsAnywhere: true },
    show: { flags: flags(["--stat", "--name-only", "--name-status"]), operands: "refs", flagsAnywhere: true },
    branch: { flags: flags(["-a", "-v", "--list", "--show-current"]), operands: "none", flagsAnywhere: true },
    "rev-parse": { flags: flags(["--show-toplevel", "--abbrev-ref", "--short", "--git-dir"]), operands: "refs", flagsAnywhere: true },
    "ls-files": { flags: flags(["-c", "-m", "-o", "-d", "--cached", "--modified", "--others", "--deleted", "--exclude-standard"]), operands: "paths", flagsAnywhere: true },
    blame: { flags: {}, operands: "paths", minOperands: 1, maxOperands: 1, flagsAnywhere: true },
    add: { flags: flags(["-A", "--all", "-u"]), operands: "paths", flagsAnywhere: true },
    commit: { flags: flags(["-a"], { "-m": "text", "-am": "text" }), operands: "none", requires: ["-m", "-am"], flagsAnywhere: true },
    restore: { flags: flags(["--staged"]), operands: "paths", minOperands: 1, requires: ["--staged"], flagsAnywhere: true },
};
