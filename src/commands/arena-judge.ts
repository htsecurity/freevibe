/**
 * The AI judge from the terminal (docs/superpowers/specs/2026-12-10-arena-judge-design.md, "Terminal"):
 * `freevibe arena judge <run> [model]` on a saved run, and `--judge <model|auto>` at the end of a race.
 * Both pick and check the judge model before anything is sent, show what it can cost, ask before a paid
 * judge spends (like a paid race: --yes, or a question on a terminal), run it with Ctrl+C to stop, save
 * the verdict next to the user's vote (never as it) and print it.
 *
 * The plan and the question show the real prompt's worst case (prepareJudge builds it once; the same
 * prepared prompt is sent), and a run that already has a verdict says it will be replaced. A verdict the
 * disk refuses is still printed, with what it cost. After a race, every judge that did not give a saved
 * verdict ends with the command that judges the run again.
 *
 * Exit codes of `arena judge`: 0 judged and saved, 2 a refusal before anything was sent (the model, the
 * cap, a task too long for the judge, no terminal to ask in), 1 anything else (no such run, still
 * running, nothing to judge, the provider, an answer that never fit, a verdict not saved), 130 stopped
 * with Ctrl+C.
 */
import type { EmbeddedGateway } from "../agent/gateway/embedded.js";
import { gatewayModelTargets } from "../agent/session-window.js";
import {
  estimateJudgeCost, hasJudgeableWork, judgeEntriesRoom, judgeFailureMessage, judgeFailureText as coreFailureText, judgeFitsCap, judgeFloorCost, judgeModelProblem, judgeView, loadRun, pickJudgeModel,
  prepareJudge, saveJudge, sendJudge, JUDGE_DEFAULT_MAX_USD, type ArenaResult, type ArenaSpec, type JudgeFailure, type JudgeSaveResult, type JudgeVerdict, type PreparedJudge,
  type RunRecord,
} from "../arena/index.js";
import type { AppState } from "../app/app-state.js";
import { arenaJudgeLines, judgeConfirmQuestion, judgeIsPaid, judgeNeedsYesText, judgePlanLines, type JudgePlan } from "../app/views/arena-judge.js";
import type { Localized } from "../catalog/schema.js";
import { getLang, tr } from "../lib/lang.js";
import { safeLabel } from "../lib/sanitize.js";
import type { LiveModelInfo } from "../providers/live-catalog.js";
import { createTheme, themeOptions, type Theme } from "../tui/theme.js";
import { confirmDecision, JUDGE_AUTO, JUDGE_CAP_FLAG_MAX_USD, type JudgeOptions } from "./arena-args.js";
import type { ArenaIo, GatewayLease } from "./arena-io.js";
import { printColumns, viewContextFor, writeLines } from "./arena-live.js";

const EXIT_USAGE = 2;
const EXIT_FAILED = 1;
const EXIT_STOPPED = 130;

const clean = (text: string): string => safeLabel(text, Number.POSITIVE_INFINITY);

function errorLine(io: ArenaIo, text: Localized): void {
  io.stderr.write(`error ${clean(tr(text))}\n`);
}

export type JudgeChoice =
  | { readonly ok: true; readonly model: string; readonly info: LiveModelInfo }
  | { readonly ok: false; readonly message: Localized };

/** The run a judge is chosen for: its task and check, and the models that raced (one entry each). */
export type JudgeTask = Pick<ArenaSpec, "task" | "check" | "models">;

const TASK_TOO_LONG = (capFlag: string): Localized => judgeFailureText({ ok: false, reason: "task-too-long" }, capFlag);

/**
 * The judge model: `auto` is the core's pick among models whose worst case fits the cap and whose context
 * leaves the entries room beside the task (models not in the race first), an explicit one must be live,
 * eligible, pinned to itself and roomy enough for the task. Checked here, before any request, so a wrong
 * name or a task the judge cannot read beside the entries never costs a race or a judge.
 */
export function chooseJudge(requested: string, live: readonly LiveModelInfo[], gateway: EmbeddedGateway, run: JudgeTask, capUsd: number, capFlag: string): JudgeChoice {
  const targets = (ref: string): readonly string[] => gatewayModelTargets(gateway, ref);
  const localWindow = gateway.localWindow();
  const pinned = (ref: string): boolean => {
    const resolved = targets(ref);
    return resolved.length === 1 && resolved[0] === ref;
  };
  const task = { lang: getLang(), task: run.task, ...(run.check === undefined ? {} : { check: run.check }), lanes: run.models.length, secrets: gateway.secrets() };
  const roomy = (ref: string): boolean => {
    const listed = live.find((item) => item.ref === ref);
    return listed !== undefined && judgeEntriesRoom(judgeView(listed, localWindow), task) !== undefined;
  };
  const contestants = run.models;
  const model = requested === JUDGE_AUTO ? pickJudgeModel(live, contestants, capUsd, undefined, (ref) => pinned(ref) && roomy(ref)) : requested;
  // `auto` found none with room, though one fits the cap: the task is what is too long.
  if (model === undefined && requested === JUDGE_AUTO && pickJudgeModel(live, contestants, capUsd, undefined, pinned) !== undefined) return { ok: false, message: TASK_TOO_LONG(capFlag) };
  if (model === undefined) {
    const cap = `$${capUsd.toFixed(2)}`;
    return {
      ok: false,
      message: {
        en: `No connected model can judge within its ${cap} cap. Name one (freevibe models) or raise the cap with ${capFlag}.`,
        es: `Ningún modelo conectado puede juzgar dentro de su tope de ${cap}. Indica uno (freevibe models) o sube el tope con ${capFlag}.`,
      },
    };
  }
  const problem = judgeModelProblem(model, live, targets, localWindow);
  const listed = live.find((item) => item.ref === model);
  if (problem !== undefined || listed === undefined) return { ok: false, message: problem?.message ?? judgeFailureMessage({ ok: false, reason: "unknown-model" }) };
  if (!roomy(model)) return { ok: false, message: TASK_TOO_LONG(capFlag) };
  return { ok: true, model, info: judgeView(listed, localWindow) };
}

/** The core's whole sentence, with the flag that raises the cap here. */
export function judgeFailureText(failure: JudgeFailure, capFlag: string): Localized {
  return coreFailureText(failure, { capHint: { en: ` The cap is set with ${capFlag}.`, es: ` El tope se cambia con ${capFlag}.` } });
}

/** The exit code of a judge that did not answer: a refusal before sending is a usage problem. */
export function judgeFailureCode(failure: Pick<JudgeFailure, "reason">): number {
  if (failure.reason === "aborted") return EXIT_STOPPED;
  return failure.reason === "unknown-model" || failure.reason === "not-pinnable" || failure.reason === "over-cap" || failure.reason === "task-too-long" ? EXIT_USAGE : EXIT_FAILED;
}

type NotSaved = Exclude<JudgeSaveResult, { ok: true }>["reason"] | "write-failed";

type Judged =
  | { readonly ok: true; readonly verdict: JudgeVerdict; readonly record: RunRecord }
  | { readonly ok: false; readonly failure: JudgeFailure }
  | { readonly ok: false; readonly saved: NotSaved; readonly verdict: JudgeVerdict; readonly costUsd: number };

interface JudgeStep {
  readonly io: ArenaIo;
  readonly record: RunRecord;
  readonly prepared: PreparedJudge;
  readonly gateway: EmbeddedGateway;
  readonly live: readonly LiveModelInfo[];
}

/** Saves the verdict; a disk that refuses it (full, no permission, a rename Windows refused) is reported, never thrown. */
async function saveVerdict(runId: string, verdict: JudgeVerdict): Promise<Judged> {
  try {
    const saved = await saveJudge(runId, verdict);
    if (!saved.ok) return { ok: false, saved: saved.reason, verdict, costUsd: verdict.costUsd };
    return { ok: true, verdict, record: saved.record };
  } catch {
    return { ok: false, saved: "write-failed", verdict, costUsd: verdict.costUsd };
  }
}

/** Runs the judge with Ctrl+C wired to stop it, then saves the verdict (keeping a vote cast meanwhile). */
async function judgeAndSave(step: JudgeStep): Promise<Judged> {
  const { io } = step;
  const controller = new AbortController();
  const remove = io.onInterrupt(() => controller.abort());
  io.stderr.write(`${tr({ en: "Judging… (it reads every result; Ctrl+C stops it)", es: "Juzgando… (lee todos los resultados; Ctrl+C lo para)" })}\n`);
  try {
    const input = { record: step.record, model: step.prepared.model, gateway: step.gateway, liveModels: step.live, lang: getLang(), signal: controller.signal, now: io.now, maxCostUsd: step.prepared.capUsd };
    const result = await sendJudge(input, step.prepared);
    if (!result.ok) return { ok: false, failure: result };
    return await saveVerdict(step.record.runId, result.verdict);
  } finally {
    remove();
  }
}

function notSavedText(saved: NotSaved, runId: string, costUsd: number): Localized {
  const cost = `$${costUsd.toFixed(4)}`;
  const why: Readonly<Record<NotSaved, Localized>> = {
    "no-run": { en: `run ${runId} is gone`, es: `la carrera ${runId} ya no está` },
    running: { en: `run ${runId} is running again`, es: `la carrera ${runId} vuelve a estar en marcha` },
    "no-lane": { en: "the verdict names a lane the run does not have", es: "el veredicto nombra un carril que la carrera no tiene" },
    invalid: { en: "the verdict did not pass its check", es: "el veredicto no pasó su comprobación" },
    "write-failed": { en: "the disk refused to write it (full, or no permission)", es: "el disco no dejó escribirlo (lleno o sin permiso)" },
  };
  return { en: `The judge answered (it cost ${cost}) but its verdict was not saved: ${why[saved].en}. It is shown below.`, es: `El juez respondió (costó ${cost}) pero su veredicto no se guardó: ${why[saved].es}. Se muestra abajo.` };
}

function judgeTheme(io: ArenaIo, plain: boolean, state: Pick<AppState, "theme" | "ui">): Theme {
  const rich = !plain && io.stdout.isTTY === true && io.env.FREEVIBE_TUI !== "plain" && io.env.TERM !== "dumb" && state.ui !== "plain";
  return createTheme(themeOptions({ env: io.env, platform: io.platform, isTTY: io.stdout.isTTY === true, mode: rich ? "rich" : "line", ...(state.theme !== undefined ? { saved: state.theme } : {}) }));
}

/** A finished run with something to judge, or the reason there is none (printed). */
async function judgeableRun(io: ArenaIo, runId: string): Promise<RunRecord | undefined> {
  const record = await loadRun(runId);
  if (record === undefined) {
    errorLine(io, { en: `No saved arena run ${runId}. See freevibe arena history.`, es: `No hay ninguna carrera de la arena ${runId} guardada. Mira freevibe arena history.` });
    return undefined;
  }
  if (record.result === undefined) {
    errorLine(io, { en: `Run ${runId} has not finished (it is still running, or its process stopped before saving the results): judge it once it ends.`, es: `La carrera ${runId} no ha terminado (sigue en marcha o su proceso se paró antes de guardar los resultados): júzgala cuando acabe.` });
    return undefined;
  }
  if (!hasJudgeableWork(record)) {
    errorLine(io, judgeFailureMessage({ ok: false, reason: "nothing-to-judge" }));
    return undefined;
  }
  return record;
}

/** Shows the plan, then asks (or requires --yes) when the judge costs money; the exit code when it must not run. */
async function confirmJudge(io: ArenaIo, options: JudgeOptions, plan: JudgePlan, theme: Theme): Promise<number | undefined> {
  if (!options.json) writeLines(io.stdout, judgePlanLines(plan, viewContextFor(io, theme, printColumns(io.stdout))));
  const decision = confirmDecision({ needsConfirmation: judgeIsPaid(plan) }, { yes: options.yes, interactive: io.interactive() && !options.json });
  if (decision === "refuse") {
    io.stderr.write(`error ${judgeNeedsYesText(plan)}\n`);
    return EXIT_USAGE;
  }
  const answer = decision === "ask" ? await io.confirm(judgeConfirmQuestion(plan)) : "yes";
  if (answer === "interrupted") {
    io.stderr.write(`${tr({ en: "Cancelled: nothing sent, nothing spent.", es: "Cancelado: no se ha enviado nada ni se ha gastado nada." })}\n`);
    return EXIT_STOPPED;
  }
  if (answer === "no") {
    io.stderr.write(`${tr({ en: "Nothing sent, nothing spent.", es: "No se ha enviado nada ni se ha gastado nada." })}\n`);
    return EXIT_FAILED;
  }
  return undefined;
}

/** The model `auto` chose, for output that has no plan line (--json). */
function pickedLine(io: ArenaIo, model: string): void {
  io.stderr.write(`${clean(tr({ en: `AI judge (auto): ${model}`, es: `Juez IA (auto): ${model}` }))}\n`);
}

interface Shown {
  readonly record: RunRecord;
  readonly json: boolean;
  readonly theme: Theme;
}

/**
 * Prints a judge that did not give a saved verdict; returns its exit code. A verdict the disk refused is
 * still printed (it was paid for): on stdout as text, or with --json on the caller's own JSON line.
 */
function reportNotJudged(io: ArenaIo, judged: Exclude<Judged, { ok: true }>, capFlag: string, shown: Shown): number {
  if ("failure" in judged) {
    errorLine(io, judgeFailureText(judged.failure, capFlag));
    return judgeFailureCode(judged.failure);
  }
  errorLine(io, notSavedText(judged.saved, shown.record.runId, judged.costUsd));
  if (!shown.json) writeLines(io.stdout, arenaJudgeLines(shown.record, judged.verdict, viewContextFor(io, shown.theme, printColumns(io.stdout))));
  return EXIT_FAILED;
}

async function judgeWithLease(io: ArenaIo, options: JudgeOptions, record: RunRecord, state: AppState, lease: GatewayLease): Promise<number> {
  const live = await io.liveModels(lease.gateway);
  const capUsd = options.maxCostUsd ?? JUDGE_DEFAULT_MAX_USD;
  const raced = { task: record.spec.task, ...(record.spec.check === undefined ? {} : { check: record.spec.check }), models: record.result?.lanes.map((lane) => lane.model) ?? [] };
  const choice = chooseJudge(options.model, live, lease.gateway, raced, capUsd, "--max-cost");
  if (!choice.ok) {
    errorLine(io, choice.message);
    return EXIT_USAGE;
  }
  // The real prompt, built once: the plan and the question show its worst case, and this prompt is what is sent.
  const prepared = await prepareJudge({ record, model: choice.model, gateway: lease.gateway, liveModels: live, lang: getLang(), maxCostUsd: capUsd });
  if (!prepared.ok) {
    errorLine(io, judgeFailureText(prepared, "--max-cost"));
    return judgeFailureCode(prepared);
  }
  // With --json the plan line is not printed: an automatic pick is still named, on stderr.
  if (options.json && options.model === JUDGE_AUTO) pickedLine(io, choice.model);
  const theme = judgeTheme(io, options.plain || options.json, state);
  const replaces = record.judge === undefined ? {} : { replaces: record.judge.model };
  const refused = await confirmJudge(io, options, { model: choice.model, estimate: prepared.estimate, capUsd, entries: prepared.evidence.entries.length, ...replaces }, theme);
  if (refused !== undefined) return refused;
  const judged = await judgeAndSave({ io, record, prepared, gateway: lease.gateway, live });
  if (!judged.ok) {
    const code = reportNotJudged(io, judged, "--max-cost", { record, json: options.json, theme });
    if (options.json && "saved" in judged) io.stdout.write(`${JSON.stringify(judged.verdict)}\n`);
    return code;
  }
  if (options.json) io.stdout.write(`${JSON.stringify(judged.verdict)}\n`);
  else writeLines(io.stdout, arenaJudgeLines(judged.record, judged.verdict, viewContextFor(io, theme, printColumns(io.stdout))));
  return 0;
}

/** `freevibe arena judge <run> [model]`. */
export async function judgeCommand(io: ArenaIo, options: JudgeOptions): Promise<number> {
  const record = await judgeableRun(io, options.runId);
  if (record === undefined) return EXIT_FAILED;
  const state = await io.appState();
  let lease: GatewayLease;
  try {
    lease = await io.gateway(state);
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    errorLine(io, { en: `Could not start the model gateway: ${message}`, es: `No se pudo iniciar la pasarela de modelos: ${message}` });
    return EXIT_FAILED;
  }
  try {
    return await judgeWithLease(io, options, record, state, lease);
  } finally {
    await lease.close();
  }
}

/* ───────────────────────── After a race (--judge) ───────────────────────── */

/**
 * A race's judge, checked before the race: the model, room in its context for the task beside one entry
 * per raced model, and a cap that can hold even the smallest prompt's worst case (its answer alone at
 * the least `max_tokens`: judgeFloorCost), so a judge that would surely be refused never lets the race start. Its plan's worst
 * case is the whole prompt budget, never more than the cap: the entries do not exist yet, and judgeRun
 * refuses a real prompt over the cap.
 */
export function raceJudgePlan(requested: string, capUsd: number, live: readonly LiveModelInfo[], gateway: EmbeddedGateway, spec: JudgeTask): { readonly ok: true; readonly plan: JudgePlan } | { readonly ok: false; readonly message: Localized } {
  const choice = chooseJudge(requested, live, gateway, spec, capUsd, "--judge-max-cost");
  if (!choice.ok) return choice;
  const floor = judgeFloorCost(choice.info);
  if (!judgeFitsCap(floor, capUsd)) {
    return { ok: false, message: judgeFailureText({ ok: false, reason: "over-cap", worstCaseUsd: floor.worstCaseUsd, capUsd }, "--judge-max-cost") };
  }
  return { ok: true, plan: { model: choice.model, estimate: estimateJudgeCost(choice.info, { capUsd }), capUsd } };
}

export interface RaceJudge {
  readonly io: ArenaIo;
  readonly plan: JudgePlan;
  readonly result: ArenaResult;
  /** The user stopped the race (Ctrl+C): its entries are cut short, so it is not judged. */
  readonly stopped: boolean;
  readonly json: boolean;
  /** `--judge auto`: with --json the chosen model is named on stderr (there is no plan line). */
  readonly auto: boolean;
  readonly theme: Theme;
  readonly gateway: EmbeddedGateway;
  readonly live: readonly LiveModelInfo[];
}

type Skip = "stopped" | "no-finished-lane" | "nothing-to-judge" | "no-run";

const SKIPPED: Readonly<Record<Skip, Localized>> = {
  stopped: { en: "The race was stopped, so the AI judge did not run.", es: "La carrera se paró, así que el juez IA no ha actuado." },
  "no-finished-lane": { en: "No lane finished, so the AI judge did not run.", es: "Ningún carril terminó, así que el juez IA no ha actuado." },
  "nothing-to-judge": { en: "No model changed a text file, so the AI judge did not run.", es: "Ningún modelo cambió un archivo de texto, así que el juez IA no ha actuado." },
  "no-run": { en: "The race's results were not saved, so the AI judge did not run.", es: "Los resultados de la carrera no se guardaron, así que el juez IA no ha actuado." },
};

async function raceRecord(race: RaceJudge): Promise<RunRecord | Skip> {
  if (race.stopped || race.result.stoppedBy === "user") return "stopped";
  if (!race.result.lanes.some((lane) => lane.status === "finished")) return "no-finished-lane";
  const record = await loadRun(race.result.runId);
  if (record === undefined) return "no-run";
  return hasJudgeableWork(record) ? record : "nothing-to-judge";
}

/** `usd` rounded up to the cent as a --max-cost value (it must hold the figure); undefined past the flag's limit. */
function capWord(usd: number): string | undefined {
  // A sliver of floating-point error (0.07 * 100) is not rounded up.
  const cents = Math.ceil(usd * 100 - 1e-9) / 100;
  return Number.isFinite(cents) && cents <= JUDGE_CAP_FLAG_MAX_USD ? cents.toFixed(2) : undefined;
}

/**
 * The command that judges a run that was not judged after its race (the race is over: its flag is
 * --max-cost): the race's own judge when it was named (a bare command would let `auto` pick another),
 * and a cap that holds what is known: after an over-cap refusal the real prompt's worst case, else the
 * race's own cap when it was not the default.
 */
function retryText(race: RaceJudge, failure: JudgeFailure | undefined): Localized {
  const model = race.auto || failure?.reason === "task-too-long" ? "" : ` ${race.plan.model}`;
  const overCap = failure?.reason === "over-cap" && failure.worstCaseUsd !== undefined && Number.isFinite(failure.worstCaseUsd);
  const usd = overCap ? failure.worstCaseUsd : race.plan.capUsd === JUDGE_DEFAULT_MAX_USD ? undefined : race.plan.capUsd;
  const word = usd === undefined ? undefined : capWord(usd);
  const cap = word === undefined ? "" : ` --max-cost ${word}`;
  const command = `freevibe arena judge ${race.result.runId}${model}${cap}`;
  return { en: ` Judge it now: ${command}`, es: ` Júzgala ahora: ${command}` };
}

function skipped(race: RaceJudge, reason: Skip): void {
  const { io } = race;
  const later: Localized = { en: ` Judge it later: freevibe arena judge ${race.result.runId}`, es: ` Júzgala después: freevibe arena judge ${race.result.runId}` };
  const text: Localized = reason === "stopped" ? { en: `${SKIPPED[reason].en}${later.en}`, es: `${SKIPPED[reason].es}${later.es}` } : SKIPPED[reason];
  if (race.json) io.stdout.write(`${JSON.stringify({ type: "judge-failed", runId: race.result.runId, reason, message: tr(text) })}\n`);
  else io.stdout.write(`\n${clean(tr(text))}\n`);
}

/**
 * Judges the race that just ended (after its results are printed). Its outcome never changes the race's
 * exit code, not even an unexpected error (a disk that refuses the verdict): with --json it ends stdout
 * with one `judge-done` or `judge-failed` line.
 */
export async function judgeAfterRace(race: RaceJudge): Promise<void> {
  try {
    await judgeRace(race);
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    const text: Localized = { en: `The AI judge stopped with an error: ${message}`, es: `El juez IA se paró por un error: ${message}` };
    errorLine(race.io, text);
    if (race.json) race.io.stdout.write(`${JSON.stringify({ type: "judge-failed", runId: race.result.runId, reason: "error", message: clean(tr(text)) })}\n`);
  }
}

/** A race's judge that gave no saved verdict: its message, then the command that judges the run again. */
function raceNotJudged(race: RaceJudge, record: RunRecord, judged: Exclude<Judged, { ok: true }>): void {
  const { io } = race;
  const runId = record.runId;
  const failure = "failure" in judged ? judged.failure : undefined;
  const message = "failure" in judged ? judgeFailureText(judged.failure, "--max-cost") : notSavedText(judged.saved, runId, judged.costUsd);
  const retry = failure?.reason === "aborted" ? undefined : retryText(race, failure);
  const text: Localized = retry === undefined ? message : { en: `${message.en}${retry.en}`, es: `${message.es}${retry.es}` };
  errorLine(io, text);
  if ("saved" in judged && !race.json) writeLines(io.stdout, arenaJudgeLines(record, judged.verdict, viewContextFor(io, race.theme, printColumns(io.stdout))));
  if (!race.json) return;
  const line = "failure" in judged
    ? {
      reason: judged.failure.reason, message: tr(text),
      ...(judged.failure.costUsd !== undefined ? { costUsd: judged.failure.costUsd } : {}),
      ...(judged.failure.maybeCostUsd !== undefined ? { maybeCostUsd: judged.failure.maybeCostUsd } : {}),
    }
    : { reason: "not-saved", message: tr(text), costUsd: judged.costUsd, verdict: judged.verdict };
  io.stdout.write(`${JSON.stringify({ type: "judge-failed", runId, ...line })}\n`);
}

async function judgeRace(race: RaceJudge): Promise<void> {
  const { io } = race;
  const record = await raceRecord(race);
  if (typeof record === "string") {
    skipped(race, record);
    return;
  }
  if (!race.json) io.stdout.write("\n");
  else if (race.auto) pickedLine(io, race.plan.model);
  // The entries exist now: the real prompt is built and checked against the cap before anything is sent.
  const prepared = await prepareJudge({ record, model: race.plan.model, gateway: race.gateway, liveModels: race.live, lang: getLang(), maxCostUsd: race.plan.capUsd });
  const judged: Judged = prepared.ok
    ? await judgeAndSave({ io, record, prepared, gateway: race.gateway, live: race.live })
    : { ok: false, failure: prepared };
  if (judged.ok) {
    if (race.json) io.stdout.write(`${JSON.stringify({ type: "judge-done", runId: record.runId, verdict: judged.verdict })}\n`);
    else writeLines(io.stdout, arenaJudgeLines(judged.record, judged.verdict, viewContextFor(io, race.theme, printColumns(io.stdout))));
    return;
  }
  raceNotJudged(race, record, judged);
}
