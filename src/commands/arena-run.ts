/**
 * `freevibe arena "task"` (design "Terminal"): checks the folder like -p does (it must be trusted, or
 * --trust given; in a terminal without --json it asks once instead), starts the gateway, picks the default
 * lanes (at least two when two free models can race; never a paid one added to reach two) or checks the
 * named ones, shows the plan and asks before paid models spend (or requires --yes without a terminal),
 * runs the arena with the live board, plain lines or
 * JSON, and prints the podium, the table, each copy's folder and what to do next. With --judge, the AI
 * judge is checked before the race, its cost joins the plan and the one question, and it judges at the end
 * (arena-judge.ts); its outcome never changes the race's exit code.
 *
 * Exit codes: 0 when at least one lane finished, 1 when none did (or nothing could start), 2 for a usage
 * problem or a refusal before anything was spent, 130 when you stopped the run with Ctrl+C (also at the
 * trust or paid-model question, before anything is trusted or spent). Ctrl+D at a question answers No: 2 at
 * the trust question, 1 at the paid-model one, as a typed no does.
 */
import { defaultArenaModels, estimateWorstCase, MIN_DEFAULT_LANES, modelProblems, parseArenaSpec } from "../arena/index.js";
import { gatewayModelTargets } from "../agent/session-window.js";
import { JUDGE_DEFAULT_MAX_USD } from "../arena/judge-model.js";
import type { ArenaResult, ArenaSpecInput, ArenaStartError, StartArenaResult } from "../arena/types.js";
import type { AppState } from "../app/app-state.js";
import { trustedNowLines, untrustedFolderMessage } from "../app/headless-start.js";
import { readyProviders } from "../providers/readiness.js";
import { arenaPlanLines, confirmQuestion, needsYesText } from "../app/views/arena-plan.js";
import { judgeIsPaid, raceJudgeNeedsYesText, raceJudgePlanLines, raceJudgeQuestion, type JudgePlan } from "../app/views/arena-judge.js";
import { arenaResultLines } from "../app/views/arena-results.js";
import { getLang, tr } from "../lib/lang.js";
import { safeLabel } from "../lib/sanitize.js";
import { createTheme, themeOptions, type Theme } from "../tui/theme.js";
import type { RaceOptions } from "./arena-args.js";
import { confirmDecision, JUDGE_AUTO } from "./arena-args.js";
import type { ArenaIo, GatewayLease } from "./arena-io.js";
import { judgeAfterRace, raceJudgePlan } from "./arena-judge.js";
import { attachBoard, attachJson, attachPlain, printColumns, viewContextFor, writeLines, type LiveView } from "./arena-live.js";

const EXIT_USAGE = 2;
const EXIT_FAILED = 1;
const EXIT_STOPPED = 130;

/** A default race found a single model that can race: it still runs, and this says how to get more lanes. */
const ONE_LANE_HINT = {
  en: "Only one model can race right now. For more lanes, add another provider's key with freevibe setup, or name models with --models.",
  es: "Ahora solo puede competir un modelo. Para tener más carriles, añade la clave de otro proveedor con freevibe setup o nombra modelos con --models.",
} as const;

/** Ctrl+C at one of the arena's questions: it stops there, before anything is trusted, started or spent. */
const CANCELLED = { en: "Cancelled: nothing started, nothing spent.", es: "Cancelado: no se ha empezado nada ni se ha gastado nada." } as const;

function errorLine(io: ArenaIo, text: string): void {
  io.stderr.write(`error ${safeLabel(text, Number.POSITIVE_INFINITY)}\n`);
}

/** A refused start: its message, then (for a model that cannot race) the models that can, on their own line to copy. */
function startErrorLines(io: ArenaIo, error: ArenaStartError): void {
  errorLine(io, tr(error.message));
  const raceable = error.code === "invalid-spec" ? undefined : error.raceable;
  if (raceable === undefined || raceable.length === 0) return;
  const list = safeLabel(raceable.join(", "), Number.POSITIVE_INFINITY);
  io.stderr.write(`${tr({ en: `Models that can race now: ${list}`, es: `Modelos que pueden competir ahora: ${list}` })}\n`);
}

/** Rich board only on a terminal, without --plain/--json and when line mode was not chosen. */
export function useBoard(options: Pick<RaceOptions, "plain" | "json">, io: Pick<ArenaIo, "stdout" | "env">, state: Pick<AppState, "ui">): boolean {
  if (options.plain || options.json || io.stdout.isTTY !== true) return false;
  return io.env.FREEVIBE_TUI !== "plain" && io.env.TERM !== "dumb" && state.ui !== "plain";
}

export function arenaTheme(io: Pick<ArenaIo, "stdout" | "env" | "platform">, board: boolean, state: Pick<AppState, "theme">): Theme {
  return createTheme(themeOptions({ env: io.env, platform: io.platform, isTTY: io.stdout.isTTY === true, mode: board ? "rich" : "line", ...(state.theme !== undefined ? { saved: state.theme } : {}) }));
}

const READS_ONLY = { en: "The arena only reads it; each model works in its own copy.", es: "La arena solo la lee; cada modelo trabaja en su propia copia." } as const;

/** The trust question of a terminal run, in the words of the app's trust card («Yes, trust this folder and start»). */
function trustQuestion(root: string): string {
  const folder = safeLabel(root, Number.POSITIVE_INFINITY);
  return tr({
    en: `This folder is not trusted yet: ${folder}. ${READS_ONLY.en} Trust this folder and start?`,
    es: `Esta carpeta aún no es de confianza: ${folder}. ${READS_ONLY.es} ¿Confiar en esta carpeta y empezar?`,
  });
}

type Gate = { readonly ok: true; readonly root: string; readonly state: AppState; readonly trustedNow: boolean } | { readonly ok: false; readonly code: number };

/** The -p folder rule: a normal project folder, trusted before or trusted now (--trust, or a yes in a terminal). */
async function folderGate(options: RaceOptions, io: ArenaIo): Promise<Gate> {
  const folder = await io.folder(io.cwd());
  if (folder.kind !== "normal") {
    errorLine(io, tr({
      en: "The arena copies the folder you are in, and this one cannot be used (your home, a system folder or freevibe's own). Go to your project folder first, or to a new empty one (cd my-project).",
      es: "La arena copia la carpeta en la que estás, y esta no se puede usar (tu carpeta personal, una del sistema o la de freevibe). Entra antes en la carpeta de tu proyecto o en una nueva vacía (cd mi-proyecto).",
    }));
    return { ok: false, code: EXIT_USAGE };
  }
  const state = await io.appState();
  const trusted = state.privacyAck && state.trustedFolders[folder.root] === true;
  if (trusted) return { ok: true, root: folder.root, state, trustedNow: false };
  // In a terminal (not --json) the one question replaces --trust; a pipe, CI or --json still needs the flag.
  // Ctrl+C there stops with 130; Ctrl+D comes back as a no.
  const answer = options.trust ? "yes" : io.interactive() && !options.json ? await io.confirm(trustQuestion(folder.root)) : "no";
  if (answer === "interrupted") {
    io.stderr.write(`${tr(CANCELLED)}\n`);
    return { ok: false, code: EXIT_STOPPED };
  }
  if (answer !== "yes") {
    errorLine(io, untrustedFolderMessage());
    return { ok: false, code: EXIT_USAGE };
  }
  const next = await io.trust(folder.root);
  const how = options.trust ? " (--trust)" : "";
  io.stderr.write(`! ${safeLabel(tr({ en: `Trusted this folder from now on${how}: ${folder.root}. ${READS_ONLY.en}`, es: `Esta carpeta queda como de confianza${how}: ${folder.root}. ${READS_ONLY.es}` }), Number.POSITIVE_INFINITY)}\n`);
  return { ok: true, root: folder.root, state: next, trustedNow: true };
}

function specInput(options: RaceOptions, models: readonly string[], root: string): ArenaSpecInput {
  const caps = {
    ...(options.maxCostUsd !== undefined ? { maxCostUsd: options.maxCostUsd } : {}),
    ...(options.maxRequests !== undefined ? { maxRequests: options.maxRequests } : {}),
    ...(options.minutes !== undefined ? { minutes: options.minutes } : {}),
  };
  return {
    task: options.task,
    models: [...models],
    projectRoot: root,
    ...(Object.keys(caps).length > 0 ? { caps } : {}),
    ...(options.check !== undefined ? { check: options.check } : {}),
    ...(options.allow.length > 0 ? { allowCommands: [...options.allow] } : {}),
  };
}

function startErrorCode(error: ArenaStartError): number {
  return error.code === "invalid-spec" || error.code === "unknown-model" || error.code === "not-pinnable" ? EXIT_USAGE : EXIT_FAILED;
}

interface Followed {
  readonly code: number;
  readonly result: ArenaResult;
  /** Ctrl+C stopped the lanes. */
  readonly interrupted: boolean;
}

/** Follows the run to its end; Ctrl+C stops every lane once, a second one leaves at once. */
async function follow(started: Extract<StartArenaResult, { ok: true }>, options: RaceOptions, io: ArenaIo, theme: Theme, board: boolean): Promise<Followed> {
  const { handle } = started;
  const view: LiveView = options.json ? attachJson(handle, io) : board ? attachBoard(handle, io, theme) : attachPlain(handle, io, theme);
  let interrupted = false;
  const remove = io.onInterrupt(() => {
    if (interrupted) {
      view.finish();
      io.exit(EXIT_STOPPED);
      return;
    }
    interrupted = true;
    view.stopping();
    handle.stop();
  });
  try {
    const result = await handle.done;
    view.finish();
    if (!options.json) {
      if (board) io.stdout.write("\n");
      // No judge ran: the hint offers one. With --judge its verdict follows instead.
      writeLines(io.stdout, arenaResultLines(result, viewContextFor(io, theme, printColumns(io.stdout)), { judgeHint: options.judge === undefined }));
    }
    const code = interrupted || result.stoppedBy === "user" ? EXIT_STOPPED : result.lanes.some((lane) => lane.status === "finished") ? 0 : EXIT_FAILED;
    return { code, result, interrupted };
  } finally {
    remove();
  }
}

async function race(options: RaceOptions, io: ArenaIo, root: string, state: AppState, lease: GatewayLease): Promise<number> {
  const live = await io.liveModels(lease.gateway);
  const models = options.models ?? defaultArenaModels(live, { minLanes: MIN_DEFAULT_LANES, fillFromLocal: false, fillWithPaid: false });
  if (options.models === undefined && models.length === 1) io.stderr.write(`${tr(ONE_LANE_HINT)}\n`);
  if (models.length === 0) {
    errorLine(io, tr({
      en: "No connected model can race (the arena needs models that call tools). Connect one with freevibe setup, or name them with --models.",
      es: "Ningún modelo conectado puede competir (la arena necesita modelos que llamen a herramientas). Conecta uno con freevibe setup o nómbralos con --models.",
    }));
    return EXIT_FAILED;
  }
  // `freevibe models` prints ids without their provider; a name with no "/" would only meet "invalid settings".
  const bare = models.filter((ref) => !ref.includes("/"));
  const bareProblem = bare.length > 0 ? modelProblems(bare, live, () => []) : undefined;
  if (bareProblem !== undefined) {
    startErrorLines(io, bareProblem);
    return EXIT_USAGE;
  }
  const parsed = parseArenaSpec(specInput(options, models, root));
  if (!parsed.ok) {
    errorLine(io, tr(parsed.error.message));
    return EXIT_USAGE;
  }
  // The engine checks the models again; checking here first means an unknown name is never priced as paid and asked about.
  const problem = modelProblems(parsed.spec.models, live, (ref) => gatewayModelTargets(lease.gateway, ref));
  if (problem !== undefined) {
    startErrorLines(io, problem);
    return EXIT_USAGE;
  }
  // The judge too, before anything is spent: a wrong judge name must not cost a race.
  const judged = options.judge === undefined ? undefined : raceJudgePlan(options.judge, options.judgeMaxCostUsd ?? JUDGE_DEFAULT_MAX_USD, live, lease.gateway, parsed.spec);
  if (judged !== undefined && !judged.ok) {
    errorLine(io, tr(judged.message));
    return EXIT_USAGE;
  }
  const judge: JudgePlan | undefined = judged?.plan;
  const judgePaid = judge !== undefined && judgeIsPaid(judge);
  const board = useBoard(options, io, state);
  const theme = arenaTheme(io, board, state);
  const estimate = estimateWorstCase(parsed.spec, live);
  if (!options.json) {
    const ctx = viewContextFor(io, theme, printColumns(io.stdout));
    writeLines(io.stdout, [...arenaPlanLines(parsed.spec, estimate, ctx, { judgePaid }), ...(judge === undefined ? [] : raceJudgePlanLines(judge, ctx))]);
  }
  const decision = confirmDecision({ needsConfirmation: estimate.needsConfirmation || judgePaid }, { yes: options.yes, interactive: io.interactive() && !options.json });
  if (decision === "refuse") {
    errorLine(io, judge !== undefined && judgePaid ? raceJudgeNeedsYesText(estimate, judge) : needsYesText(estimate));
    return EXIT_USAGE;
  }
  const answer = decision === "ask" ? await io.confirm(judge !== undefined && judgePaid ? raceJudgeQuestion(estimate, judge) : confirmQuestion(estimate)) : "yes";
  if (answer === "interrupted") {
    io.stderr.write(`${tr(CANCELLED)}\n`);
    return EXIT_STOPPED;
  }
  if (answer === "no") {
    io.stderr.write(`${tr({ en: "Nothing started, nothing spent.", es: "No se ha empezado nada ni se ha gastado nada." })}\n`);
    return EXIT_FAILED;
  }
  const started = await io.startArena(parsed.spec, { gateway: lease.gateway, liveModels: live, lang: getLang(), ...(lease.laneGateway === undefined ? {} : { laneGateway: lease.laneGateway }) });
  if (!started.ok) {
    startErrorLines(io, started.error);
    return startErrorCode(started.error);
  }
  const followed = await follow(started, options, io, theme, board);
  if (judge !== undefined) {
    await judgeAfterRace({ io, plan: judge, result: followed.result, stopped: followed.interrupted, json: options.json, auto: options.judge === JUDGE_AUTO, theme, gateway: lease.gateway, live });
  }
  return followed.code;
}

export async function runRace(options: RaceOptions, io: ArenaIo): Promise<number> {
  const gate = await folderGate(options, io);
  if (!gate.ok) return gate.code;
  let lease: GatewayLease;
  try {
    lease = await io.gateway(gate.state);
  } catch (error: unknown) {
    errorLine(io, tr({ en: `Could not start the model gateway: ${error instanceof Error ? error.message : String(error)}`, es: `No se pudo iniciar la pasarela de modelos: ${error instanceof Error ? error.message : String(error)}` }));
    return EXIT_FAILED;
  }
  if (gate.trustedNow) {
    // The privacy fact the trust card (and -p --trust) gives: the keyless provider may train on what it is sent.
    const keyless = readyProviders(lease.gateway.runtime()).find(({ kind, keyOptional }) => kind === "cloud" && keyOptional);
    const facts = keyless === undefined ? undefined : { name: keyless.name, mayTrain: keyless.privacy.trainsOnFreeTier !== "no" };
    for (const line of trustedNowLines(gate.root, facts).slice(1)) io.stderr.write(`! ${line}\n`);
  }
  try {
    return await race(options, io, gate.root, gate.state, lease);
  } finally {
    await lease.close();
  }
}
