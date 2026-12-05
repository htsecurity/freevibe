/**
 * The environment a command runs with (spec §5.4, T9). Starts from the parent environment and removes,
 * case-insensitively on win32: every provider key or setting name from the catalog, every FREEVIBE_*
 * variable (in any case, everywhere), CDPATH (in any case: with it an auto-run `cd etc` could land in
 * /etc), and any variable whose value is a known key or token. PATH keeps its absolute entries only
 * (recheck low: an empty entry would run a planted `./ls`). Then it adds the fixed set below. CI is
 * never set: it changes how test runners behave.
 *
 * Git hardening (recheck HIGH, lead decision; on top of §5.4's list). Every command freevibe runs gets
 * two git settings through GIT_CONFIG_COUNT / GIT_CONFIG_KEY_n / GIT_CONFIG_VALUE_n, which git reads as
 * command-line config, so a repository's own config cannot override them:
 * - `safe.bareRepository=explicit`: git refuses a bare repository it finds by walking up from the
 *   folder (a planted HEAD + config + objects/ + refs/ layout whose config runs a program);
 * - `core.fsmonitor=false`: a repository's config cannot name a program for git status or diff to run.
 * They are appended after the user's own GIT_CONFIG_COUNT entries when that count is a plain number with
 * every KEY and VALUE below it present (after scrubbing); otherwise the user's count is replaced, since
 * git would refuse to run with it anyway. A GIT_CONFIG_PARAMETERS in the user's own environment is read
 * by git after these and still wins (user-controlled, not project-controlled). Needs git 2.31 for the
 * count and 2.38 for safe.bareRepository; older versions ignore what they do not know. The sandbox
 * executor sets its container env itself and must add GIT_HARDENING_ENV there (S21).
 */
import path from "node:path";

export const CHILD_ENV_ADDITIONS: Readonly<Record<string, string>> = Object.freeze({
  GIT_TERMINAL_PROMPT: "0",
  GIT_PAGER: "cat",
  PAGER: "cat",
  NO_COLOR: "1",
  FORCE_COLOR: "0",
  FREEVIBE_AGENT: "1",
});

/** The git settings every command gets, in order (see above). */
const GIT_HARDENING: readonly (readonly [key: string, value: string])[] = [
  ["safe.bareRepository", "explicit"],
  ["core.fsmonitor", "false"],
];
/** A user count above this is treated as malformed (git would need that many KEY/VALUE pairs). */
const MAX_USER_GIT_CONFIG_COUNT = 1000;
const GIT_CONFIG_COUNT = "GIT_CONFIG_COUNT";

/** GIT_CONFIG_COUNT and the KEY/VALUE pairs for the hardening settings, starting at index `first`. */
function gitHardeningFrom(first: number): Record<string, string> {
  const pairs = GIT_HARDENING.flatMap(([key, value], i) => [
    [`GIT_CONFIG_KEY_${first + i}`, key],
    [`GIT_CONFIG_VALUE_${first + i}`, value],
  ]);
  return { [GIT_CONFIG_COUNT]: String(first + GIT_HARDENING.length), ...Object.fromEntries(pairs) };
}

/** The hardening for an environment with no GIT_CONFIG_COUNT of its own (a sandbox container's, for example). */
export const GIT_HARDENING_ENV: Readonly<Record<string, string>> = Object.freeze(gitHardeningFrom(0));

/** The user's GIT_CONFIG_COUNT when it is a plain number and every pair below it is present, else 0. */
function validUserCount(lookup: (name: string) => string | undefined): number {
  const raw = lookup(GIT_CONFIG_COUNT);
  if (raw === undefined || !/^\d{1,4}$/.test(raw)) return 0;
  const count = Number(raw);
  if (count > MAX_USER_GIT_CONFIG_COUNT) return 0;
  for (let i = 0; i < count; i += 1) {
    if (lookup(`GIT_CONFIG_KEY_${i}`) === undefined || lookup(`GIT_CONFIG_VALUE_${i}`) === undefined) return 0;
  }
  return count;
}

/** Appends the hardening after the user's valid entries; our names replace any same-name (folded) variable. */
function withGitHardening(env: Record<string, string>, fold: (name: string) => string): Record<string, string> {
  const byName = new Map(Object.entries(env).map(([name, value]) => [fold(name), value]));
  const hardening = gitHardeningFrom(validUserCount((name) => byName.get(fold(name))));
  const ours = new Set(Object.keys(hardening).map(fold));
  const rest = Object.entries(env).filter(([name]) => !ours.has(fold(name)));
  return { ...Object.fromEntries(rest), ...hardening };
}

export interface ChildEnvOptions {
  readonly base: Readonly<Record<string, string | undefined>>;
  /** allProviderEnvNames(catalog): key names and extra settings such as account ids. */
  readonly providerEnvNames: readonly string[];
  /** Every resolved provider key, config.token and the ephemeral token. */
  readonly secretValues: readonly string[];
  readonly platform?: NodeJS.Platform;
}

const FREEVIBE_PREFIX = "freevibe_";
/** Never passed on, in any case (lowercase): bash searches CDPATH before the current folder. */
const DROPPED = new Set(["cdpath"]);

/**
 * PATH with only absolute entries: an empty entry, `.` or a relative folder would let a program planted
 * in the project (`./ls`) shadow the real one, auto-run commands included. A PATH left with no entry is
 * removed, because an empty PATH means the current folder.
 */
function withAbsolutePath(env: readonly (readonly [string, string])[], fold: (name: string) => string, win32: boolean): readonly (readonly [string, string])[] {
  const flavour = win32 ? path.win32 : path.posix;
  return env.flatMap(([name, value]): (readonly [string, string])[] => {
    if (fold(name) !== fold("PATH")) return [[name, value]];
    // Windows allows a quoted entry ("C:\Program Files\Git\cmd"); the quotes are dropped for the check only.
    const unquoted = (entry: string): string => (win32 ? entry.replaceAll('"', "") : entry);
    const absolute = value.split(flavour.delimiter).filter((entry) => unquoted(entry).length > 0 && flavour.isAbsolute(unquoted(entry)));
    return absolute.length > 0 ? [[name, absolute.join(flavour.delimiter)]] : [];
  });
}

export function buildChildEnv(options: ChildEnvOptions): Record<string, string> {
  const win32 = (options.platform ?? process.platform) === "win32";
  const fold = win32 ? (name: string) => name.toUpperCase() : (name: string) => name;
  const removedNames = new Set(options.providerEnvNames.map(fold));
  const secrets = new Set(options.secretValues.filter((secret) => secret.length > 0));
  // On win32, an inherited `pager` would otherwise sit next to the added PAGER in the block.
  const added = new Set(Object.keys(CHILD_ENV_ADDITIONS).map(fold));
  const kept = Object.entries(options.base).filter(
    (entry): entry is [string, string] =>
      entry[1] !== undefined &&
      !removedNames.has(fold(entry[0])) &&
      !added.has(fold(entry[0])) &&
      !entry[0].toLowerCase().startsWith(FREEVIBE_PREFIX) &&
      !DROPPED.has(entry[0].toLowerCase()) &&
      !secrets.has(entry[1]) &&
      !secrets.has(entry[1].trim()),
  );
  return { ...withGitHardening(Object.fromEntries(withAbsolutePath(kept, fold, win32)), fold), ...CHILD_ENV_ADDITIONS };
}
