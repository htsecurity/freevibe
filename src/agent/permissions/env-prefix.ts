/**
 * Environment assignments in front of a command (`VAR=x cmd`, `env VAR=x cmd`, `export VAR=x`): a
 * variable can make an allowed command run other code (git config through GIT_CONFIG_*, a pager, an
 * editor, LD_PRELOAD, NODE_OPTIONS, BASH_ENV…; audit 2026-12-07 "not on the list"). Fail closed: a
 * short list of names is safe, a list of names is code, everything else is unknown (Full asks).
 */

export type EnvVerdict = "safe" | "unknown" | "code";

const SAFE_NAMES = new Set([
  "NODE_ENV", "CI", "DEBUG", "FORCE_COLOR", "NO_COLOR", "TERM", "COLUMNS", "LINES", "TZ", "LANG", "LANGUAGE",
  "RUST_BACKTRACE", "RUST_LOG", "RUST_TEST_THREADS", "PYTHONUNBUFFERED", "PYTHONDONTWRITEBYTECODE", "PYTHONHASHSEED",
  "PYTHONIOENCODING", "PYTHONWARNINGS", "PYTHONUTF8", "NODE_NO_WARNINGS", "PORT", "HOST", "LOG_LEVEL", "VERBOSE",
  "CGO_ENABLED", "GOOS", "GOARCH", "GO111MODULE", "HUSKY", "GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_AUTHOR_DATE",
  "GIT_COMMITTER_NAME", "GIT_COMMITTER_EMAIL", "GIT_COMMITTER_DATE", "GIT_TERMINAL_PROMPT", "GIT_OPTIONAL_LOCKS",
]);
/** Pagers: safe only when they name a plain pager, never a command line. */
const PAGER_NAMES = new Set(["GIT_PAGER", "PAGER", "MANPAGER"]);
const PLAIN_PAGER = /^(cat|less|more)?$/u;
/** Repository locations: safe only inside the project. */
const REPO_PATH_NAMES = new Set(["GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_INDEX_FILE"]);
/**
 * Variables that load or run other code: every other GIT_* (GIT_CONFIG_*, GIT_EXTERNAL_DIFF, GIT_SSH*,
 * GIT_EDITOR, GIT_EXEC_PATH…), editors, the dynamic loader, language option and path variables, shell
 * startup files, PATH and IFS, npm config, build wrappers.
 */
const CODE_NAMES = /^(GIT_|SSH_ASKPASS$|EDITOR$|VISUAL$|BROWSER$|LESSOPEN$|LESSCLOSE$|LD_|DYLD_|NODE_OPTIONS$|NODE_PATH$|PYTHON(PATH|STARTUP|HOME|INSPECT)$|PERL5?(OPT|LIB)$|RUBY(OPT|LIB)$|BASH_ENV$|ENV$|PROMPT_COMMAND$|PS4$|SHELLOPTS$|BASHOPTS$|PATH$|IFS$|SHELL$|NPM_CONFIG_|GOFLAGS$|GOPROXY$|RUSTC|RUSTDOC|RUSTFLAGS$|CARGO_|MAKEFLAGS$|MAKE$|CC$|CXX$|CPP$|LD$|AR$)/iu;

/** A value that stays inside the project: relative, no `..` segment, nothing the shell expands. */
const insideProject = (value: string): boolean =>
  value.length > 0 && !value.startsWith("/") && !value.startsWith("~") && !/[$`]/u.test(value) && !value.split("/").includes("..");

/** The verdict for one `NAME=value` word. */
export function envVerdict(assignment: string): EnvVerdict {
  const eq = assignment.indexOf("=");
  const name = assignment.slice(0, eq);
  const value = assignment.slice(eq + 1);
  if (SAFE_NAMES.has(name) || name.startsWith("LC_")) return "safe";
  if (PAGER_NAMES.has(name)) return PLAIN_PAGER.test(value) ? "safe" : "code";
  if (REPO_PATH_NAMES.has(name)) return insideProject(value) ? "safe" : "code";
  return CODE_NAMES.test(name) ? "code" : "unknown";
}

/** The worst verdict of several assignments ("code" over "unknown" over "safe"). */
export function envVerdictOf(assignments: readonly string[]): EnvVerdict {
  let worst: EnvVerdict = "safe";
  for (const assignment of assignments) {
    const verdict = envVerdict(assignment);
    if (verdict === "code") return "code";
    if (verdict === "unknown") worst = "unknown";
  }
  return worst;
}
