/**
 * Is there a newer freevibe? Nothing told the user: `freevibe update` only refreshes the catalog. This
 * asks npm's registry which version is `latest`, at most once every 24 hours (the answer is kept in
 * ~/.freevibe/version-check.json), gives up after 1.5 seconds, and never throws: offline, a captive
 * portal or a strange answer all mean "nothing to say". FREEVIBE_NO_UPDATE_CHECK=1 turns it off.
 * It only tells; freevibe never updates itself.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import type { Localized } from "../catalog/schema.js";
import type { FetchLike } from "../gateway/upstream.js";
import { ensureDir, readTextIfExists, writeFileAtomic } from "./fsx.js";
import { freevibePaths } from "./paths.js";

/** Fixed: never taken from user input, flags or the environment. */
export const LATEST_VERSION_URL = "https://registry.npmjs.org/freevibe/latest";
export const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;
export const CHECK_TIMEOUT_MS = 1_500;
/** The registry's answer is one version's package.json (a few KB). */
const MAX_ANSWER_CHARS = 512 * 1024;
const CACHE_FILE = "version-check.json";
const HOME_MODE = 0o700;
const CACHE_MODE = 0o600;

/** Three plain numbers and nothing else, so a version from the network is always safe to print. */
const RELEASE = /^\d{1,6}\.\d{1,6}\.\d{1,6}$/;
const cacheSchema = z.object({ checkedAt: z.number().int().nonnegative(), latest: z.string().regex(RELEASE).optional() });
const answerSchema = z.object({ version: z.string().regex(RELEASE) });
type Cache = z.infer<typeof cacheSchema>;

export interface VersionCheckOptions {
  /** freevibe's folder (default ~/.freevibe). */
  readonly home?: string;
  readonly fetchImpl?: FetchLike;
  readonly now?: () => number;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly timeoutMs?: number;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function checkDisabled(env: Readonly<Record<string, string | undefined>>): boolean {
  const value = env.FREEVIBE_NO_UPDATE_CHECK;
  return value !== undefined && value !== "" && value !== "0";
}

function parseCache(text: string | undefined): Cache | undefined {
  if (text === undefined) return undefined;
  const parsed = cacheSchema.safeParse(parseJson(text));
  return parsed.success ? parsed.data : undefined;
}

async function readCache(file: string): Promise<Cache | undefined> {
  return parseCache(await readTextIfExists(file).catch(() => undefined));
}

const isFresh = (cached: Cache | undefined, now: number): boolean => cached !== undefined && now >= cached.checkedAt && now - cached.checkedAt < CHECK_INTERVAL_MS;

/**
 * What the last check saved, read without the network (one small local file), for startup: `stale`
 * says a new check is due. With the check turned off there is nothing to show and nothing due.
 */
export function cachedLatest(options: Pick<VersionCheckOptions, "home" | "now" | "env"> = {}): { readonly latest: string | undefined; readonly stale: boolean } {
  if (checkDisabled(options.env ?? process.env)) return { latest: undefined, stale: false };
  const file = join(options.home ?? freevibePaths().home, CACHE_FILE);
  let text: string | undefined;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    text = undefined;
  }
  const cached = parseCache(text);
  return { latest: cached?.latest, stale: !isFresh(cached, (options.now ?? Date.now)()) };
}

async function askRegistry(fetchImpl: FetchLike, timeoutMs: number): Promise<string | undefined> {
  try {
    const response = await fetchImpl(LATEST_VERSION_URL, { method: "GET", headers: { accept: "application/json" }, signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      return undefined;
    }
    const text = await response.text();
    if (text.length > MAX_ANSWER_CHARS) return undefined;
    const parsed = answerSchema.safeParse(parseJson(text));
    return parsed.success ? parsed.data.version : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The version npm calls `latest`, or undefined when the check is off, has never succeeded, or the
 * answer was not a plain release number. A failed check also counts as today's check.
 */
export async function latestVersion(options: VersionCheckOptions = {}): Promise<string | undefined> {
  if (checkDisabled(options.env ?? process.env)) return undefined;
  const home = options.home ?? freevibePaths().home;
  const file = join(home, CACHE_FILE);
  const now = (options.now ?? Date.now)();
  const cached = await readCache(file);
  if (cached !== undefined && isFresh(cached, now)) return cached.latest;
  const asked = await askRegistry(options.fetchImpl ?? fetch, options.timeoutMs ?? CHECK_TIMEOUT_MS);
  const latest = asked ?? cached?.latest;
  const next: Cache = latest === undefined ? { checkedAt: now } : { checkedAt: now, latest };
  await ensureDir(home, HOME_MODE)
    .then(() => writeFileAtomic(file, `${JSON.stringify(next)}\n`, CACHE_MODE))
    .catch(() => undefined);
  return latest;
}

function releaseNumbers(version: string): readonly [number, number, number] | undefined {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(version);
  if (!match) return undefined;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

/** Whether `latest` is a later release than `current` (a pre-release of the same numbers is not older). */
export function isNewer(latest: string, current: string): boolean {
  const next = releaseNumbers(latest);
  const mine = releaseNumbers(current);
  if (next === undefined || mine === undefined) return false;
  const differs = next.findIndex((part, index) => part !== mine[index]);
  return differs !== -1 && (next[differs] ?? 0) > (mine[differs] ?? 0);
}

export interface UpdateFacts {
  readonly latest: string | undefined;
  readonly current: string;
  /** How this install is updated (command-install's updateCommandFor); undefined for npx or a checkout. */
  readonly command: string | undefined;
}

/** The sentence, then the command to show alone on its own row. Undefined when there is nothing newer. */
export interface UpdateNotice {
  readonly lead: Localized;
  readonly command: string;
}

export function updateNotice(facts: UpdateFacts): UpdateNotice | undefined {
  if (facts.latest === undefined || facts.command === undefined || !isNewer(facts.latest, facts.current)) return undefined;
  return {
    lead: {
      en: `freevibe ${facts.latest} is out (you have ${facts.current}). Update:`,
      es: `Ya está disponible freevibe ${facts.latest} (tienes la ${facts.current}). Actualiza:`,
    },
    command: facts.command,
  };
}
