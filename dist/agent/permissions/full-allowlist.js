/**
 * Full mode's allowlist (PENDIENTE decisions 2026-12-07, Slice C): Full on the host runs a command
 * unasked only when every command in it is KNOWN to be local and safe to run unasked. A named,
 * generous list: file and text utilities, common dev tools and build/test/lint/format runners,
 * read-only and local git subcommands, and interpreters running a script inside the project.
 * Network-capable tools, anything unknown, and a command invoked by path (`./x`, `/tmp/ls`) ask.
 * Code hidden in arguments is judged elsewhere (code-args.ts, interpreters.ts): this list only says
 * which tools may run at all.
 *
 * Since the slice C rebuild (2026-12-07) this list is one half of a conjunction: Full also needs the
 * closed grammar (full-grammar.ts) to accept the raw command, so a tool listed here but not there asks.
 * The list can only add prompts in Full; it still feeds `knownLocal` for the classifier's other users.
 */
import { GIT_VALUE_FLAGS, gitSubcommandIndex } from "./code-args.js";
import { hasEvalArgument, hasUnknownOption, interpreterFamily, isInfoOnly, scriptOperandIndex } from "./interpreters.js";
import { DEV_TOOLS } from "./dev-tools.js";
import { isProjectBin } from "./inner-tool.js";
import { argumentLeavesProject, insideProjectPath } from "./task-args.js";
export { insideProjectPath };
/** Tools that are local whatever their arguments (their code-running flags are caught in code-args.ts). */
const FILE_TOOLS = new Set([
    // files and text
    "ls", "dir", "cat", "head", "tail", "wc", "sort", "uniq", "cut", "tr", "paste", "join", "fold", "nl", "rev", "tac", "column",
    "comm", "cmp", "diff", "grep", "egrep", "fgrep", "rg", "fd", "find", "tree", "du", "df", "stat", "file", "basename", "dirname",
    "realpath", "readlink", "pwd", "mkdir", "rmdir", "touch", "cp", "mv", "rm", "ln", "chmod", "echo",
    "printf", "true", "false", "test", "[", "sleep", "date", "which", "type", "uname", "whoami", "id", "printenv", "unset", "set",
    "tee", "xxd", "od", "hexdump", "strings", "base64", "md5", "md5sum", "shasum", "sha1sum", "sha256sum", "sha512sum", "cksum",
    "jq", "sed", "gsed", "awk", "gawk", "mawk", "nawk", "tar", "gtar", "bsdtar", "zip", "unzip", "gzip", "gunzip", "zcat", "bzip2",
    "bunzip2", "xz", "unxz", "seq", "nproc", "mktemp", "truncate", "expand", "unexpand", "iconv",
    // wrappers: the command they run is checked on its own
    "command", "builtin", "exec", "nohup", "time", "nice", "timeout", "stdbuf", "xargs", "export",
]);
/** Tools whose first operand (subcommand) must be one of these. */
const SUBCOMMANDS = {
    go: new Set(["build", "test", "vet", "fmt", "run", "version", "doc"]),
    cargo: new Set(["build", "test", "check", "clippy", "fmt", "run", "doc", "bench", "clean"]),
    deno: new Set(["fmt", "lint", "check", "test", "task"]),
    dotnet: new Set(["build", "test", "run", "format"]),
    playwright: new Set(["test", "show-report"]),
    vite: new Set(["build", "dev", "serve", "preview"]),
    next: new Set(["build", "lint", "dev", "start"]),
    astro: new Set(["build", "check", "dev", "preview"]),
    turbo: new Set(["run"]),
    pip: new Set(["list", "show", "freeze", "check"]),
    pip3: new Set(["list", "show", "freeze", "check"]),
};
/** Tools that may also run with no subcommand (`vite` starts the dev server). */
const BARE_OK = new Set(["vite", "next", "astro"]);
const NPM_SUBCOMMANDS = new Set(["test", "t", "tst", "run", "run-script", "rum", "urn", "start", "ls", "list", "ll", "la", "explain", "why", "prefix", "root"]);
/** pnpm, yarn and bun: their own commands, plus the usual package.json script names run as a shorthand (`pnpm lint`). */
const PM_SUBCOMMANDS = new Set(["test", "t", "run", "start", "ls", "list", "why"]);
const SCRIPT_SHORTHAND = /^(test|build|lint|format|fmt|typecheck|type-check|check|dev|start|compile|coverage|e2e|preview|clean|watch|validate|verify|generate|docs)(:[\w:-]+)?$/u;
/** Package-manager options that change nothing about what runs; those in PM_VALUE_FLAGS take the next word. */
const PM_FLAGS = new Set(["--silent", "-s", "--if-present", "--workspaces", "--ws", "--workspace", "-w", "--filter", "-F", "-r", "--recursive", "--parallel", "--stream", "--color", "--no-color", "--reporter"]);
const PM_VALUE_FLAGS = new Set(["--workspace", "-w", "--filter", "-F", "--reporter"]);
const PYTHON_MODULES = new Set(["pytest", "unittest", "venv", "mypy", "black", "ruff", "isort", "flake8", "pylint", "json.tool", "compileall", "py_compile", "doctest", "coverage", "pyright"]);
/** Local git subcommands; network ones (fetch, push, remote, submodule, send-email…) are not here. */
const GIT_LOCAL = new Set([
    "status", "diff", "log", "show", "branch", "tag", "add", "commit", "restore", "checkout", "switch", "stash", "merge", "rebase",
    "cherry-pick", "revert", "reset", "rm", "mv", "blame", "annotate", "grep", "ls-files", "ls-tree", "rev-parse", "describe",
    "shortlog", "reflog", "init", "clean", "worktree", "show-ref", "show-branch", "cat-file", "for-each-ref", "rev-list", "name-rev",
    "merge-base", "apply", "format-patch", "am", "check-ignore", "check-attr", "count-objects", "fsck", "gc", "prune", "notes",
    "stripspace", "version", "help", "whatchanged", "range-diff", "diff-tree", "diff-files", "diff-index", "hash-object",
    "update-index", "write-tree", "read-tree", "symbolic-ref", "var", "config", "bisect", "sparse-checkout", "cherry",
    "verify-commit", "verify-tag", "interpret-trailers",
]);
const GIT_PLAIN_GLOBALS = new Set(["--no-pager", "-P", "-p", "--paginate", "--no-optional-locks", "--literal-pathspecs", "--no-replace-objects"]);
const GIT_PATH_GLOBALS = new Set(["-C", "--git-dir", "--work-tree"]);
/** `git config` read actions and how many operands each takes (a name, or none for a list). */
const GIT_CONFIG_READS = new Map([["--get", 1], ["--get-all", 1], ["--get-regexp", 1], ["--list", 0], ["-l", 0], ["get", 1], ["list", 0]]);
/** Options that only change where a read looks or how it prints. */
const GIT_CONFIG_READ_MODIFIERS = new Set(["--global", "--local", "--system", "--show-origin", "--show-scope", "--name-only", "-z", "--null"]);
/**
 * `git config` only as a read: one read action first (`--get`, `-l`, or the `get`/`list` subcommands),
 * modifiers, then exactly the operands the action takes. git stops reading options at the first
 * operand, so `git config core.pager id --get` writes `pager = id`: any other shape is not known.
 */
function gitConfigReads(args) {
    const [action = "", ...rest] = args.filter((arg) => !GIT_CONFIG_READ_MODIFIERS.has(arg));
    const operands = GIT_CONFIG_READS.get(action);
    if (operands === undefined || rest.length !== operands || rest.some(isFlag))
        return false;
    if (!isFlag(action) && args[0] !== action)
        return false;
    const firstOperand = args.findIndex((arg) => !isFlag(arg) && arg !== action);
    return firstOperand < 0 || !args.slice(firstOperand).some(isFlag);
}
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/u;
const isFlag = (word) => word.startsWith("-");
/** env's own options that change nothing but the environment; -C/--chdir, -P and -S are left out. */
const ENV_FLAGS = new Set(["-i", "--ignore-environment", "-", "-0", "--null"]);
const ENV_VALUE_FLAGS = new Set(["-u", "--unset"]);
/** `env` before its command: assignments (judged in env-prefix.ts), -i and -u NAME only. */
function envKnown(args) {
    for (let i = 0; i < args.length; i += 1) {
        const arg = args[i] ?? "";
        if (ENV_VALUE_FLAGS.has(arg))
            i += 1;
        else if (arg.startsWith("--unset=") || ENV_FLAGS.has(arg) || ASSIGNMENT.test(arg))
            continue;
        else
            return !isFlag(arg);
    }
    return true;
}
const staysInProject = (args) => !args.some(argumentLeavesProject);
/** A word leaves the project (absolute, `~`, `..` anywhere in a value): the Full card's reason (full-reasons.ts). */
export const leavesProject = (args) => args.some(argumentLeavesProject);
/** `pip list --outdated` and index options reach the package index. */
const PIP_NETWORK_FLAGS = /^(-o|--outdated|-u|--uptodate|-i|--index-url|--extra-index-url|-f|--find-links)(=|$)/u;
function gitKnown(args) {
    const at = gitSubcommandIndex(args);
    for (let i = 0; i < at; i += 1) {
        const arg = args[i] ?? "";
        const eq = arg.indexOf("=");
        const name = eq < 0 ? arg : arg.slice(0, eq);
        if (GIT_PLAIN_GLOBALS.has(arg))
            continue;
        if (!GIT_PATH_GLOBALS.has(name))
            return false;
        const value = eq < 0 ? args[i + 1] ?? "" : arg.slice(eq + 1);
        if (!insideProjectPath(value))
            return false;
        if (eq < 0 && GIT_VALUE_FLAGS.has(name))
            i += 1;
    }
    const sub = (args[at] ?? "").toLowerCase();
    if (!GIT_LOCAL.has(sub))
        return false;
    return sub !== "config" || gitConfigReads(args.slice(at + 1));
}
/** The package manager's subcommand, past its own (known) options; undefined when an option is unknown. */
function pmSubcommand(args) {
    for (let i = 0; i < args.length; i += 1) {
        const arg = args[i] ?? "";
        if (arg === "--")
            return undefined;
        if (!isFlag(arg))
            return arg.toLowerCase();
        const eq = arg.indexOf("=");
        const name = eq < 0 ? arg : arg.slice(0, eq);
        if (!PM_FLAGS.has(name))
            return undefined;
        if (eq < 0 && PM_VALUE_FLAGS.has(name))
            i += 1;
    }
    return undefined;
}
/**
 * Every own option is a known one: `npm test --prefix ~` asks. npm reads options anywhere before `--`;
 * pnpm, yarn and bun pass everything after the script name to the script (`pnpm lint --fix`).
 */
function pmFlagsKnown(name, args) {
    const split = args.indexOf("--");
    const end = name === "npm" ? (split < 0 ? args.length : split) : args.findIndex((arg, i) => !isFlag(arg) && !PM_VALUE_FLAGS.has(args[i - 1] ?? ""));
    const own = args.slice(0, end < 0 ? args.length : end);
    return own.every((arg) => !isFlag(arg) || PM_FLAGS.has(arg.includes("=") ? arg.slice(0, arg.indexOf("=")) : arg));
}
const PACKAGE_MANAGERS = new Set(["npm", "pnpm", "yarn", "bun", "npx", "bunx"]);
function packageManagerKnown(name, args, packages) {
    const sub = pmSubcommand(args);
    if (sub === undefined || !pmFlagsKnown(name, args))
        return false;
    if (name === "npm")
        return NPM_SUBCOMMANDS.has(sub);
    if (name === "bun" && (sub === "build" || insideProjectPath(sub) && sub.includes(".")))
        return true;
    if (PM_SUBCOMMANDS.has(sub) || SCRIPT_SHORTHAND.test(sub))
        return true;
    // `pnpm vitest run`: a dependency's bin, known only when the tool itself is on the list with these arguments.
    const rest = args.slice(args.findIndex((arg) => arg.toLowerCase() === sub) + 1);
    return !PACKAGE_MANAGERS.has(sub) && isProjectBin(sub, packages) && knownLocal(sub, sub, rest, packages);
}
/** An interpreter is local when it runs a script inside the project, a known module, or only reports its version. */
function interpreterKnown(family, args) {
    if (isInfoOnly(family, args))
        return true;
    if (hasEvalArgument(family, args))
        return false;
    const module = family === "python" ? args.indexOf("-m") : -1;
    if (module >= 0) {
        const before = args.slice(0, module);
        return PYTHON_MODULES.has(args[module + 1] ?? "") && !hasUnknownOption(family, before) && staysInProject([...before, ...args.slice(module + 2)]);
    }
    const at = scriptOperandIndex(family, args);
    const before = at < 0 ? args : args.slice(0, at);
    if (!staysInProject(before) || hasUnknownOption(family, before))
        return false;
    // node's test runner and package scripts: every operand is a test file or name that stays inside.
    if (family === "node" && args.some((arg) => arg === "--test" || arg === "--run" || arg.startsWith("--run=")))
        return staysInProject(args);
    const script = at < 0 ? undefined : args[at];
    return script !== undefined && insideProjectPath(script);
}
const LOCAL_INTERPRETERS = new Set(["shell", "python", "node", "ruby", "perl", "php", "lua"]);
/** Whether one command (wrappers apart) is known to be local. `word` is the command word as written. */
export function knownLocal(word, name, args, packages) {
    if (word.includes("/") || word.includes("\\"))
        return false;
    if (name === "printf")
        return !args.some((arg) => arg.startsWith("-v"));
    if (name === "env")
        return envKnown(args);
    if (FILE_TOOLS.has(name))
        return true;
    if (name === "popd")
        return args.length === 0;
    if (name === "git")
        return gitKnown(args);
    const family = interpreterFamily(name);
    if (family !== undefined && LOCAL_INTERPRETERS.has(family))
        return interpreterKnown(family, args);
    if (!staysInProject(args))
        return false;
    if (DEV_TOOLS.has(name))
        return true;
    if (name === "npm" || name === "pnpm" || name === "yarn" || name === "bun")
        return packageManagerKnown(name, args, packages);
    if (name === "npx")
        return args[0] !== undefined && packages.has(args[0]);
    if (name === "make" || name === "gmake")
        return !args.some((arg) => ASSIGNMENT.test(arg));
    if (name === "cmake")
        return !args.some((arg) => arg === "-E" || arg === "-P");
    if ((name === "pip" || name === "pip3") && args.some((arg) => PIP_NETWORK_FLAGS.test(arg)))
        return false;
    const subs = SUBCOMMANDS[name];
    if (subs !== undefined) {
        const sub = args.find((arg) => !isFlag(arg) && !arg.startsWith("+"));
        return sub === undefined ? BARE_OK.has(name) : subs.has(sub.toLowerCase());
    }
    return false;
}
