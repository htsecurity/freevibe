/**
 * `freevibe arena` words and flags (design "Terminal"): the race (`"task" --models … --max-cost …`) or one
 * of its subcommands (history, open, vote, judge), checked before anything starts. Pure: errors are Localized
 * lines the command prints with exit 2; user text echoed in them is cleaned with safeLabel first.
 */
import { z } from "zod";
import type { Localized } from "../catalog/schema.js";
import { JUDGE_DEFAULT_MAX_USD } from "../arena/judge-model.js";
import type { CostEstimate } from "../arena/models.js";
import { MAX_LANES, MAX_TASK_CHARS, modelRefSchema, runIdSchema } from "../arena/types.js";
import { nearestName } from "../cli-help.js";
import { safeLabel } from "../lib/sanitize.js";
import { flagBool, type Flags } from "./types.js";

export interface RaceOptions {
  readonly task: string;
  /** Absent: the engine's default pick (free first, one per provider). */
  readonly models?: readonly string[];
  readonly maxCostUsd?: number;
  readonly maxRequests?: number;
  readonly minutes?: number;
  readonly check?: string;
  readonly allow: readonly string[];
  readonly yes: boolean;
  readonly json: boolean;
  readonly plain: boolean;
  readonly trust: boolean;
  /** `--judge`: the AI judge model after the race, or JUDGE_AUTO (a bare `--judge` too). */
  readonly judge?: string;
  /** `--judge-max-cost`: the judge's own spend ceiling (default JUDGE_DEFAULT_MAX_USD). */
  readonly judgeMaxCostUsd?: number;
}

/** `freevibe arena judge <run> [model]`. */
export interface JudgeOptions {
  readonly runId: string;
  /** The judge model, or JUDGE_AUTO (also when no model is given). */
  readonly model: string;
  /** `--max-cost`: the judge's spend ceiling (default JUDGE_DEFAULT_MAX_USD). */
  readonly maxCostUsd?: number;
  readonly yes: boolean;
  readonly json: boolean;
  readonly plain: boolean;
}

/** The judge model word that asks for the core's pick (pickJudgeModel). */
export const JUDGE_AUTO = "auto";

export type ArenaInvocation =
  | { readonly kind: "race"; readonly options: RaceOptions }
  | { readonly kind: "history"; readonly json: boolean }
  | { readonly kind: "open"; readonly runId: string; readonly lane?: number }
  | { readonly kind: "vote"; readonly runId: string; readonly lane: number }
  | { readonly kind: "judge"; readonly options: JudgeOptions }
  | { readonly kind: "error"; readonly message: Localized };

export const SUBCOMMANDS = ["history", "open", "vote", "judge"] as const;
const ECHO_MAX = 60;
const MAX_USD = 1_000;
/** The most `--max-cost` / `--judge-max-cost` accept, for a command printed with a cap. */
export const JUDGE_CAP_FLAG_MAX_USD = MAX_USD;
const MAX_REQUESTS = 1_000;
const MAX_MINUTES = 12 * 60;

const fail = (message: Localized): ArenaInvocation => ({ kind: "error", message });

type Parsed<T> = { readonly ok: true; readonly value: T | undefined } | { readonly ok: false; readonly message: Localized };

/** A number flag: absent is fine, `true` (no value) and anything outside [min, max] are errors. `$` and a decimal comma are accepted. */
function numberFlag(flags: Flags, name: string, schema: z.ZodNumber, range: Localized): Parsed<number> {
  const raw = flags[name];
  if (raw === undefined || raw === false) return { ok: true, value: undefined };
  if (raw === true) return { ok: false, message: { en: `--${name} needs a value. ${range.en}`, es: `--${name} necesita un valor. ${range.es}` } };
  const text = raw.trim().replace(/^\$/u, "").replace(",", ".");
  const parsed = schema.safeParse(text === "" ? Number.NaN : Number(text));
  return parsed.success ? { ok: true, value: parsed.data } : { ok: false, message: range };
}

function textFlag(flags: Flags, name: string, example: string): Parsed<string> {
  const raw = flags[name];
  if (raw === undefined || raw === false) return { ok: true, value: undefined };
  if (raw === true || raw.trim() === "") return { ok: false, message: { en: `--${name} needs a value, for example --${name} ${example}.`, es: `--${name} necesita un valor, por ejemplo --${name} ${example}.` } };
  return { ok: true, value: raw.trim() };
}

/** `--models a,b,c`: trimmed, empty pieces dropped, at most MAX_LANES. */
export function parseModels(raw: string): Parsed<readonly string[]> {
  const models = raw.split(",").map((model) => model.trim()).filter((model) => model !== "");
  if (models.length === 0) return { ok: false, message: { en: "--models needs at least one model, for example --models groq/llama-3.3-70b,openrouter/qwen/qwen3-coder:free.", es: "--models necesita al menos un modelo, por ejemplo --models groq/llama-3.3-70b,openrouter/qwen/qwen3-coder:free." } };
  if (models.length > MAX_LANES) return { ok: false, message: { en: `The arena runs at most ${MAX_LANES} models at once.`, es: `La arena ejecuta como mucho ${MAX_LANES} modelos a la vez.` } };
  if (new Set(models).size !== models.length) return { ok: false, message: { en: "--models lists the same model twice.", es: "--models repite un modelo." } };
  return { ok: true, value: models };
}

const laneSchema = z.coerce.number().int().min(1).max(MAX_LANES);

function parseLane(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  const parsed = laneSchema.safeParse(raw.trim() === "" ? Number.NaN : raw);
  return parsed.success ? parsed.data : undefined;
}

const RUN_ID_HELP: Localized = { en: "The run id looks like 20261210-153000-a1b2c3 (see freevibe arena history).", es: "El id de una carrera es como 20261210-153000-a1b2c3 (mira freevibe arena history)." };

/** A judge cap: dollars from 0 to MAX_USD, like the race's own --max-cost. */
function judgeCapFlag(flags: Flags, name: string): Parsed<number> {
  return numberFlag(flags, name, z.number().finite().min(0).max(MAX_USD), {
    en: `--${name} is the most the AI judge may spend, in dollars, from 0 to ${MAX_USD} (default ${JUDGE_DEFAULT_MAX_USD}, for example --${name} 0.50).`,
    es: `--${name} es lo máximo que puede gastar el juez IA, en dólares, de 0 a ${MAX_USD} (${JUDGE_DEFAULT_MAX_USD} por defecto; por ejemplo --${name} 0.50).`,
  });
}

/**
 * A judge model word: `auto` or something shaped like `provider/model` (whether it is live and pinnable is
 * checked once the gateway runs). A word with spaces is a task typed after `--judge`, not a model.
 */
function judgeModelWord(raw: string, flag: string): Parsed<string> {
  const word = raw.trim();
  if (word === JUDGE_AUTO || modelRefSchema.safeParse(word).success) return { ok: true, value: word };
  const echo = safeLabel(word, ECHO_MAX);
  return {
    ok: false,
    message: {
      en: `${flag} takes a model (provider/model, see freevibe models) or auto, not "${echo}". Put the task in quotes before it: freevibe arena "task" --judge auto.`,
      es: `${flag} lleva un modelo (proveedor/modelo, mira freevibe models) o auto, no "${echo}". Pon la tarea entre comillas antes: freevibe arena "tarea" --judge auto.`,
    },
  };
}

/** `judge <run> [model] [--max-cost N] [--yes] [--json] [--plain]`. */
function judgeSubcommand(rest: readonly string[], flags: Flags): ArenaInvocation {
  const [runId, modelWord, ...extra] = rest;
  if (runId === undefined || !runIdSchema.safeParse(runId).success) return fail(runId === undefined ? { en: `Which run? freevibe arena judge <run> [model]. ${RUN_ID_HELP.en}`, es: `¿Qué carrera? freevibe arena judge <carrera> [modelo]. ${RUN_ID_HELP.es}` } : RUN_ID_HELP);
  if (extra.length > 0) return fail({ en: "Too many words after freevibe arena judge: give the run and, optionally, one model.", es: "Sobran palabras después de freevibe arena judge: indica la carrera y, si quieres, un modelo." });
  const model = judgeModelWord(modelWord ?? JUDGE_AUTO, "freevibe arena judge");
  if (!model.ok) return fail(model.message);
  const cap = judgeCapFlag(flags, "max-cost");
  if (!cap.ok) return fail(cap.message);
  return {
    kind: "judge",
    options: {
      runId, model: model.value ?? JUDGE_AUTO, yes: flagBool(flags, "yes"), json: flagBool(flags, "json"), plain: flagBool(flags, "plain"),
      ...(cap.value !== undefined ? { maxCostUsd: cap.value } : {}),
    },
  };
}

/** `--judge [model|auto]` and `--judge-max-cost N` on a race; a cap without a judge is a mistake worth saying. */
function raceJudge(flags: Flags): Parsed<{ readonly judge?: string; readonly judgeMaxCostUsd?: number }> {
  const raw = flags.judge;
  const cap = judgeCapFlag(flags, "judge-max-cost");
  if (!cap.ok) return cap;
  if (raw === undefined || raw === false) {
    return cap.value === undefined ? { ok: true, value: {} } : { ok: false, message: { en: "--judge-max-cost needs --judge: add --judge auto or --judge provider/model.", es: "--judge-max-cost necesita --judge: añade --judge auto o --judge proveedor/modelo." } };
  }
  const model = judgeModelWord(raw === true ? JUDGE_AUTO : raw, "--judge");
  if (!model.ok) return model;
  return { ok: true, value: { judge: model.value ?? JUDGE_AUTO, ...(cap.value !== undefined ? { judgeMaxCostUsd: cap.value } : {}) } };
}

function subcommand(name: (typeof SUBCOMMANDS)[number], rest: readonly string[], flags: Flags): ArenaInvocation {
  if (name === "judge") return judgeSubcommand(rest, flags);
  if (name === "history") return rest.length > 0 ? fail({ en: "freevibe arena history takes no other words.", es: "freevibe arena history no lleva más palabras." }) : { kind: "history", json: flagBool(flags, "json") };
  const [runId, laneWord, ...extra] = rest;
  if (runId === undefined || !runIdSchema.safeParse(runId).success) return fail(runId === undefined ? { en: `Which run? freevibe arena ${name} <run>${name === "vote" ? " <lane>" : " [lane]"}. ${RUN_ID_HELP.en}`, es: `¿Qué carrera? freevibe arena ${name} <carrera>${name === "vote" ? " <carril>" : " [carril]"}. ${RUN_ID_HELP.es}` } : RUN_ID_HELP);
  if (extra.length > 0) return fail({ en: `Too many words after freevibe arena ${name}.`, es: `Sobran palabras después de freevibe arena ${name}.` });
  const lane = parseLane(laneWord);
  if (laneWord !== undefined && lane === undefined) return fail({ en: `The lane is a number from 1 to ${MAX_LANES}.`, es: `El carril es un número del 1 al ${MAX_LANES}.` });
  if (name === "vote") return lane === undefined ? fail({ en: "Which lane wins? freevibe arena vote <run> <lane>.", es: "¿Qué carril gana? freevibe arena vote <carrera> <carril>." }) : { kind: "vote", runId, lane };
  return { kind: "open", runId, ...(lane !== undefined ? { lane } : {}) };
}

/** A task needs quotes: one word is a mistyped subcommand or a forgotten pair of quotes, never a task to spend on. */
function taskOf(args: readonly string[]): ArenaInvocation | string {
  if (args.length === 0) return fail({ en: 'Give the task in quotes: freevibe arena "build a landing page for a bakery" (more: freevibe arena --help).', es: 'Escribe la tarea entre comillas: freevibe arena "haz una landing para una panadería" (más: freevibe arena --help).' });
  const [first = ""] = args;
  if (args.length === 1 && /\s/u.test(first.trim())) return first.trim();
  const echo = safeLabel(args.join(" "), ECHO_MAX);
  const near = args.length === 1 ? nearestName(first, SUBCOMMANDS) : undefined;
  if (near !== undefined) return fail({ en: `Unknown arena command "${echo}". Did you mean: freevibe arena ${near}?`, es: `Comando de arena desconocido "${echo}". ¿Querías decir: freevibe arena ${near}?` });
  if (args.length === 1) return fail({ en: `"${echo}" is one word: describe the task in a few words, in quotes, for example freevibe arena "build a landing page for a bakery".`, es: `"${echo}" es una sola palabra: describe la tarea con unas palabras, entre comillas, por ejemplo freevibe arena "haz una landing para una panadería".` });
  return fail({ en: `Put the task in quotes: freevibe arena "${echo}"`, es: `Pon la tarea entre comillas: freevibe arena "${echo}"` });
}

export function parseArenaArgs(args: readonly string[], flags: Flags, allow: readonly string[] = []): ArenaInvocation {
  const [first, ...rest] = args;
  const sub = SUBCOMMANDS.find((name) => name === first);
  if (sub !== undefined) return subcommand(sub, rest, flags);
  if (flags.model !== undefined) return fail({ en: "Use --models (plural) with a comma-separated list: --models a,b,c.", es: "Usa --models (en plural) con una lista separada por comas: --models a,b,c." });
  if (flags.allow === true) return fail({ en: '--allow needs a command, for example --allow "npm install".', es: '--allow necesita un comando, por ejemplo --allow "npm install".' });
  // Before the task: `--judge "task"` swallows the task, and saying so beats "give the task in quotes".
  const judge = raceJudge(flags);
  if (!judge.ok) return fail(judge.message);
  const task = taskOf(args);
  if (typeof task !== "string") return task;
  if (task.length > MAX_TASK_CHARS) return fail({ en: `The task is too long (at most ${MAX_TASK_CHARS} characters).`, es: `La tarea es demasiado larga (como mucho ${MAX_TASK_CHARS} caracteres).` });
  const models = textFlag(flags, "models", "a,b,c");
  const listed = models.ok && models.value !== undefined ? parseModels(models.value) : undefined;
  const maxCost = numberFlag(flags, "max-cost", z.number().finite().min(0).max(MAX_USD), { en: `--max-cost is the most the whole arena may spend, in dollars, from 0 to ${MAX_USD} (for example --max-cost 0.50).`, es: `--max-cost es lo máximo que puede gastar toda la arena, en dólares, de 0 a ${MAX_USD} (por ejemplo --max-cost 0.50).` });
  const maxRequests = numberFlag(flags, "max-requests", z.number().int().min(1).max(MAX_REQUESTS), { en: `--max-requests is a whole number of requests per lane, from 1 to ${MAX_REQUESTS}.`, es: `--max-requests es un número entero de peticiones por carril, de 1 a ${MAX_REQUESTS}.` });
  const minutes = numberFlag(flags, "minutes", z.number().finite().min(1).max(MAX_MINUTES), { en: `--minutes is the time each lane may work, from 1 to ${MAX_MINUTES}.`, es: `--minutes es el tiempo que puede trabajar cada carril, de 1 a ${MAX_MINUTES}.` });
  const check = textFlag(flags, "check", '"npm test"');
  for (const parsed of [models, listed, maxCost, maxRequests, minutes, check]) {
    if (parsed !== undefined && !parsed.ok) return fail(parsed.message);
  }
  const options: RaceOptions = {
    task,
    allow: allow.map((command) => command.trim()).filter((command) => command !== ""),
    yes: flagBool(flags, "yes"),
    json: flagBool(flags, "json"),
    plain: flagBool(flags, "plain"),
    trust: flagBool(flags, "trust"),
    ...(listed?.ok && listed.value !== undefined ? { models: listed.value } : {}),
    ...(maxCost.ok && maxCost.value !== undefined ? { maxCostUsd: maxCost.value } : {}),
    ...(maxRequests.ok && maxRequests.value !== undefined ? { maxRequests: maxRequests.value } : {}),
    ...(minutes.ok && minutes.value !== undefined ? { minutes: minutes.value } : {}),
    ...(check.ok && check.value !== undefined ? { check: check.value } : {}),
    ...(judge.ok ? judge.value : {}),
  };
  return { kind: "race", options };
}

export type ConfirmDecision = "start" | "ask" | "refuse";

/** Paid models: ask in a terminal, require --yes without one (--json counts as no terminal). Free arenas just start. */
export function confirmDecision(estimate: Pick<CostEstimate, "needsConfirmation">, options: { readonly yes: boolean; readonly interactive: boolean }): ConfirmDecision {
  if (!estimate.needsConfirmation || options.yes) return "start";
  return options.interactive ? "ask" : "refuse";
}
