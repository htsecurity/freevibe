/**
 * One line, once, after the terminal app has been used a few times. A GitHub star helps other
 * people find freevibe. The counter and the shown flag live in ~/.freevibe/star-prompt.json
 * (FREEVIBE_HOME in tests). Nothing is sent anywhere: this module does not touch the network.
 * FREEVIBE_NO_STAR_PROMPT=1 turns the line off, and so does a CI variable. -p never counts.
 */
import { join } from "node:path";
import { z } from "zod";
import { ensureDir, readTextIfExists, writeFileAtomic } from "../lib/fsx.js";
import { getLang, type Lang } from "../lib/lang.js";
import { freevibePaths } from "../lib/paths.js";

/** How many interactive sessions must finish cleanly before the line may appear. */
export const SESSIONS_BEFORE_STAR = 3;
export const STAR_PROMPT_FILE = "star-prompt.json";

export const STAR_PROMPT_TEXT: Readonly<Record<Lang, string>> = {
  en: "did freevibe help? a star on github helps other people find it: https://github.com/htsecurity/freevibe ⭐ (shown only once)",
  es: "¿te ha servido freevibe? una estrella en github ayuda a que más gente lo encuentre: https://github.com/htsecurity/freevibe ⭐ (esto solo sale una vez)",
};

/**
 * Names CI systems set, besides `CI` itself. `CI=false` and `CI=0` mean "not CI" unless one of
 * these is set too. An empty value does not count.
 */
export const CI_VARIABLES = [
  "CONTINUOUS_INTEGRATION",
  "GITHUB_ACTIONS",
  "GITLAB_CI",
  "CIRCLECI",
  "TRAVIS",
  "BUILDKITE",
  "TF_BUILD",
  "JENKINS_URL",
  "APPVEYOR",
  "DRONE",
  "TEAMCITY_VERSION",
  "BITBUCKET_COMMIT",
  "CODEBUILD_BUILD_ID",
  "BUILD_ID",
  "CIRRUS_CI",
] as const;

const HOME_MODE = 0o700;
const FILE_MODE = 0o600;
const stateSchema = z.object({ completed: z.number().int().nonnegative(), shown: z.boolean() });
type StarState = z.infer<typeof stateSchema>;
const EMPTY: StarState = { completed: 0, shown: false };

export interface StarPromptOptions {
  /** freevibe's folder (default ~/.freevibe, following FREEVIBE_HOME). */
  readonly home?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly lang?: Lang;
  /** True only when stdout is a TTY. Anything else does not print. */
  readonly stdoutIsTTY?: boolean;
  /** -p. Never counts and never prints. */
  readonly headless?: boolean;
  /** Only 0 is a session that ended without error. */
  readonly exitCode?: number;
  /** The app ran past the first questions and closed cleanly. */
  readonly completed?: boolean;
  /** Receives the sentence, with no extra newline. The default writes it on its own line to stdout. */
  readonly write?: (line: string) => void;
}

function filled(value: string | undefined): boolean {
  return value !== undefined && value !== "";
}

/** True when this environment is a CI run, so a person's terminal is not waiting. */
export function isCi(env: Readonly<Record<string, string | undefined>>): boolean {
  const flag = env.CI;
  if (flag !== "false" && flag !== "0" && filled(flag)) return true;
  return CI_VARIABLES.some((name) => filled(env[name]));
}

/** FREEVIBE_NO_STAR_PROMPT set to anything other than empty or 0. Same rule as the update check. */
export function starPromptDisabled(env: Readonly<Record<string, string | undefined>>): boolean {
  const value = env.FREEVIBE_NO_STAR_PROMPT;
  return value !== undefined && value !== "" && value !== "0";
}

function parseState(text: string | undefined): StarState {
  if (text === undefined) return EMPTY;
  try {
    const parsed = stateSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : EMPTY;
  } catch {
    return EMPTY;
  }
}

function writeLine(line: string, write: ((line: string) => void) | undefined): void {
  if (write) {
    write(line);
    return;
  }
  process.stdout.write(`\n${line}\n`);
}

/**
 * Counts one finished interactive session, then maybe prints the star line. Returns the sentence
 * when it printed, otherwise undefined. Never throws: a bad file or a full disk must not change
 * the app's exit code. Sends nothing.
 */
export async function offerStarPrompt(options: StarPromptOptions = {}): Promise<string | undefined> {
  if (options.completed !== true || options.exitCode !== 0 || options.headless === true) return undefined;
  try {
    const home = options.home ?? freevibePaths().home;
    const file = join(home, STAR_PROMPT_FILE);
    const previous = parseState(await readTextIfExists(file).catch(() => undefined));
    const completed = previous.completed + 1;
    const env = options.env ?? process.env;
    const show = !previous.shown
      && completed >= SESSIONS_BEFORE_STAR
      && options.stdoutIsTTY === true
      && !starPromptDisabled(env)
      && !isCi(env);
    const next: StarState = { completed, shown: previous.shown || show };
    await ensureDir(home, HOME_MODE);
    await writeFileAtomic(file, `${JSON.stringify(next)}\n`, FILE_MODE);
    if (!show) return undefined;
    const line = STAR_PROMPT_TEXT[options.lang ?? getLang()];
    writeLine(line, options.write);
    return line;
  } catch {
    return undefined;
  }
}
