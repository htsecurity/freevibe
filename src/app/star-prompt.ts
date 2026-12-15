/**
 * Web and terminal share one private, version-independent opt-in invitation per local profile.
 * No external network calls. The previous shown flag is honored, including after package updates.
 */
import { open, unlink } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { ensureDir, readTextIfExists, writeFileAtomic } from "../lib/fsx.js";
import { getLang, type Lang } from "../lib/lang.js";
import { freevibePaths } from "../lib/paths.js";

export const SESSIONS_BEFORE_STAR = 1;
export const STAR_PROMPT_FILE = "star-prompt.json";

export const STAR_PROMPT_TEXT: Readonly<Record<Lang, string>> = {
  en: "If Freevibe helped you, would you give us a star on GitHub? https://github.com/htsecurity/freevibe",
  es: "Si Freevibe te resulta útil, ¿nos dejas una estrella en GitHub? https://github.com/htsecurity/freevibe",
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
  readonly stdinIsTTY?: boolean;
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

/** Claim before showing. The exclusive lock also serializes unrelated terminal and web processes.
 * Fail closed on permissions, a concurrent claim, or interruption. An invitation is never essential. */
export async function claimStarPrompt(options:Pick<StarPromptOptions,"home"|"env">={}):Promise<boolean>{
  const env=options.env??process.env;
  if(starPromptDisabled(env)||isCi(env))return false;
  try {
    const home=options.home??freevibePaths().home;
    const file=join(home,STAR_PROMPT_FILE);
    const lock=file+".lock";
    await ensureDir(home,HOME_MODE);
    const hold=await open(lock,"wx",FILE_MODE);
    try {
      await hold.close();
      const previous=parseState(await readTextIfExists(file));
      if(previous.shown)return false;
      const next:StarState={completed:previous.completed+1,shown:true};
      await writeFileAtomic(file,JSON.stringify(next)+"\n",FILE_MODE);
      return true;
    } finally {await unlink(lock).catch(()=>undefined);}
  } catch {return false;}
}

/** Only after the interactive screen has closed cleanly. Pipes, scripts and headless modes stay silent. */
export async function offerStarPrompt(options: StarPromptOptions = {}): Promise<string | undefined> {
  if(options.completed!==true || options.exitCode!==0 || options.headless===true ||
    options.stdoutIsTTY!==true || options.stdinIsTTY!==true)return;
  if(!(await claimStarPrompt(options)))return;
  try {
    const line=STAR_PROMPT_TEXT[options.lang??getLang()];
    writeLine(line,options.write);
    return line;
  } catch {return;}
}
