/**
 * The arena's AI judge from the browser (judge-design "Web"): `POST /app/api/arena/runs/<runId>/judge`
 * asks one model to read every lane of a finished run and saves its verdict in run.json, and the models
 * route lists the models that can judge with their worst case. Synchronous: a judge answers in seconds to
 * a minute and the page shows progress meanwhile; the judge is aborted when the page goes away.
 *
 * Order of the checks, so the owner is never asked to pay for something that will then be refused: one
 * judge per run in flight, the run (404, 409 while it runs), the model (400), something to judge, then
 * prepareJudge builds the real prompt (a task too long for the model's context is a 400) and checks its
 * worst case against the cap. Only then a paid judge needs `confirmPaid`; the figure asked about is that
 * real prompt's worst case, never more than the cap, and it is the figure the judge stays within. The
 * page cannot raise the cap, so an over-cap refusal points to a cheaper model or the terminal's
 * --max-cost. Every failure's message is the whole localized sentence, with what it cost; a verdict the
 * disk refuses is still answered with a 500 that says what it cost, and audited.
 */
import { fill } from "../../agent/service/card-spec.js";
import { redactValue } from "../../agent/service/event-redact.js";
import {
  estimateJudgeCost, hasJudgeableWork, judgeFailureMessage, judgeFailureText, judgeFloorCost, judgeModelProblem, judgeView, loadRun, pickJudgeModel, prepareJudge, saveJudge, sendJudge,
  JUDGE_DEFAULT_MAX_USD, type JudgeFailure, type JudgeVerdict, type PreparedJudge, type RunRecord,
} from "../../arena/index.js";
import type { Lang } from "../../lib/lang.js";
import { PlaneError, requireValid, sendOk } from "../pipeline.js";
import type { WireLocalized } from "../protocol.js";
import type { ArenaJudgeFailureWire, ArenaJudgeModelWire, ArenaJudgeWire, ArenaModelsWire } from "../protocol-arena.js";
import type { RouteContext } from "../routes/types.js";
import { arenaJudgeBodySchema, type ArenaJudgeBody } from "./schemas.js";
import type { ArenaJudgeClaim, ArenaJudgeModels } from "./service.js";
import { judgeWire } from "./wire.js";

/** Characters of a provider's error kept in the answer's detail (already sanitized and redacted by the engine). */
const DETAIL_CHARS = 200;

export const JUDGE_COPY = {
  noRun: { es: "No encuentro esa carrera de la arena.", en: "That arena run was not found." },
  judging: { es: "Ya hay una IA juzgando esta carrera. Espera a que termine.", en: "An AI is already judging this run. Wait for it to finish." },
  noJudge: {
    es: "Ningún modelo conectado puede juzgar sin pasar del tope de {usd}. Conecta otro proveedor o elige un modelo.",
    en: "No connected model can judge within the {usd} cap. Connect another provider or pick a model.",
  },
  confirmPaid: {
    es: "El juez es de pago: puede costar hasta {usd}. Lo que cueste de verdad se guarda con su veredicto.",
    en: "This judge is paid: it can cost up to {usd}. What it really costs is saved with its verdict.",
  },
  notSaved: {
    es: "El juez respondió (costó {usd}), pero no se pudo guardar su veredicto: el disco no dejó escribirlo.",
    en: "The judge answered (it cost {usd}), but its verdict could not be saved: the disk refused to write it.",
  },
  /** After an over-cap refusal: the page has no cap control, the terminal does. */
  capHint: {
    es: " Aquí el tope es fijo: elige un modelo más barato o júzgala en el terminal con freevibe arena judge {runId} --max-cost.",
    en: " The cap is fixed here: pick a cheaper model, or judge it in the terminal with freevibe arena judge {runId} --max-cost.",
  },
} as const satisfies Record<string, WireLocalized>;

const usdText = (value: number): string => `$${value.toFixed(value > 0 && value < 0.01 ? 4 : 2)}`;

/**
 * A worst case the owner says yes to, rounded up (never down) at usdText's precision: the judge may spend
 * the unrounded figure, so the one asked about is never below it. The page's usdUpTo (web/arena/model.ts)
 * rounds the same way.
 */
export function usdUpToText(value: number): string {
  const safe = Number.isFinite(value) && value > 0 ? value : 0;
  const decimals = safe > 0 && safe < 0.01 ? 4 : 2;
  const scale = 10 ** decimals;
  // A sliver of floating-point error (0.07 * 100 is 7.000000000000001) is not rounded up.
  return `$${(Math.ceil(safe * scale - 1e-9) / scale).toFixed(decimals)}`;
}

/** Strongest first (coding, then general score), then the ref: pickJudgeModel's own order, so the page's default matches `auto`. */
function judgeOrder(a: ArenaJudgeModels["live"][number], b: ArenaJudgeModels["live"][number]): number {
  return b.coding - a.coding || b.general - a.general || (a.ref < b.ref ? -1 : 1);
}

/**
 * The models that can judge (live, eligible, pinnable, a local one only with tools, a context window
 * that holds the prompt), each with its whole-budget worst case, its floor, and whether `auto` may pick
 * it (pickJudgeModel's own test: so the page can prefer a model that did not race, as `auto` does). A
 * model with no known price is left out: its cost cannot be capped, so the judge would refuse it anyway.
 */
export function judgeChoices(models: ArenaJudgeModels): Pick<ArenaModelsWire, "judges" | "judgeDefault" | "judgeCapUsd"> {
  const localWindow = models.gateway.localWindow();
  const pinnable = (ref: string): boolean => judgeModelProblem(ref, models.live, models.targets, localWindow) === undefined;
  const capUsd = JUDGE_DEFAULT_MAX_USD;
  const usable = models.live.filter((model) => pinnable(model.ref) && estimateJudgeCost(model, { capUsd }).priceKnown).map((model) => judgeView(model, localWindow));
  const judges: ArenaJudgeModelWire[] = [...usable].sort(judgeOrder).map((model) => ({
    ref: model.ref, name: model.displayName, providerName: model.providerName, free: model.isFree,
    worstCaseUsd: estimateJudgeCost(model, { capUsd }).worstCaseUsd, floorUsd: judgeFloorCost(model).worstCaseUsd,
    ...(pickJudgeModel([model], [], capUsd, undefined, pinnable) === model.ref ? { auto: true as const } : {}),
  }));
  const judgeDefault = pickJudgeModel(usable, [], capUsd, undefined, pinnable);
  return { judges, ...(judgeDefault !== undefined ? { judgeDefault } : {}), judgeCapUsd: capUsd };
}

const refused = (message: WireLocalized, reason: ArenaJudgeFailureWire, extra: Readonly<Record<string, number | string>> = {}): PlaneError =>
  new PlaneError(409, "refused", message, undefined, undefined, { reason, ...extra });

/** The cost a failure already spent, for the detail and the audit line (absent when nothing was spent). */
const spentOf = (failure: JudgeFailure): { readonly costUsd?: number; readonly maybeCostUsd?: number } => ({
  ...(failure.costUsd !== undefined && failure.costUsd > 0 ? { costUsd: failure.costUsd } : {}),
  ...(failure.maybeCostUsd !== undefined && failure.maybeCostUsd > 0 ? { maybeCostUsd: failure.maybeCostUsd } : {}),
});

/** A judge that refused or failed, as the page reads it: the whole localized sentence, what it cost in the detail. */
function failureError(context: RouteContext, failure: JudgeFailure, runId: string): PlaneError {
  const message = failure.reason === "unknown-model" || failure.reason === "not-pinnable"
    ? judgeFailureMessage(failure)
    : judgeFailureText(failure, { capHint: fill(JUDGE_COPY.capHint, { runId }), capFixed: true });
  const text: WireLocalized = { es: message.es, en: message.en };
  switch (failure.reason) {
    case "not-finished": return new PlaneError(409, "busy", text);
    case "unknown-model":
    case "not-pinnable":
    case "task-too-long": return new PlaneError(400, "invalid", text, ["model"]);
    case "over-cap": return refused(text, "over-cap", {
      ...(failure.capUsd !== undefined && Number.isFinite(failure.capUsd) ? { capUsd: failure.capUsd } : {}),
      // Infinity (no known price) would reach the page as null: it is left out.
      ...(failure.worstCaseUsd !== undefined && Number.isFinite(failure.worstCaseUsd) ? { worstCaseUsd: failure.worstCaseUsd } : {}),
    });
    case "nothing-to-judge":
    case "aborted": return refused(text, failure.reason, spentOf(failure));
    case "upstream":
    case "invalid-answer":
    case "too-long": return new PlaneError(502, "rejected", text, undefined, undefined, {
      reason: failure.reason, ...spentOf(failure),
      ...(failure.detail !== undefined ? { detail: context.services.redact(failure.detail).slice(0, DETAIL_CHARS) } : {}),
    });
  }
}

async function audit(context: RouteContext, outcome: "saved" | "refused", fields: Readonly<Record<string, string | number>>): Promise<void> {
  await context.services.audit.write(outcome === "saved" ? "arena.judge" : "arena.judge.refused", fields);
}

/** Refuses with an audit line (the model and the reason; what was spent when a request went out). */
async function refuse(context: RouteContext, runId: string, model: string | undefined, error: PlaneError, reason: string, costUsd?: number): Promise<never> {
  await audit(context, "refused", { runId, ...(model !== undefined ? { model } : {}), reason, ...(costUsd !== undefined ? { costUsd } : {}) });
  throw error;
}

/** The run to judge: 404 when unknown, 409 while it is still going (here, or with no result saved yet). */
async function finishedRecord(context: RouteContext, runId: string): Promise<RunRecord> {
  const handle = context.services.arena.handle(runId);
  const record = await loadRun(runId);
  if (record === undefined && handle === undefined) throw new PlaneError(404, "not-found", JUDGE_COPY.noRun);
  const going = (handle !== undefined && handle.snapshot().result === undefined) || record?.result === undefined;
  if (going || record === undefined) throw failureError(context, { ok: false, reason: "not-finished" }, runId);
  return record;
}

/**
 * The judge model (asked for, or the engine's pick within the cap, models not in the race first) once
 * it can judge this run, then its real prompt and worst case (prepareJudge): refused here, audited,
 * before anything is asked or sent.
 */
async function prepared(context: RouteContext, record: RunRecord, body: ArenaJudgeBody, models: ArenaJudgeModels, lang: Lang): Promise<PreparedJudge> {
  const { runId } = record;
  const capUsd = body.maxCostUsd ?? JUDGE_DEFAULT_MAX_USD;
  const localWindow = models.gateway.localWindow();
  const pinnable = (ref: string): boolean => judgeModelProblem(ref, models.live, models.targets, localWindow) === undefined;
  const model = body.model ?? pickJudgeModel(models.live, record.spec.models, capUsd, undefined, pinnable);
  if (model === undefined) return refuse(context, runId, undefined, refused(fill(JUDGE_COPY.noJudge, { usd: usdText(capUsd) }), "no-judge"), "no-judge");
  const problem = judgeModelProblem(model, models.live, models.targets, localWindow);
  if (problem !== undefined || !models.live.some((item) => item.ref === model)) {
    const text = problem?.message ?? judgeFailureMessage({ ok: false, reason: "unknown-model" });
    return refuse(context, runId, model, new PlaneError(400, "invalid", { es: text.es, en: text.en }, ["model"]), problem?.reason ?? "unknown-model");
  }
  if (!hasJudgeableWork(record)) return refuse(context, runId, model, failureError(context, { ok: false, reason: "nothing-to-judge" }, runId), "nothing-to-judge");
  const ready = await prepareJudge({ record, model, gateway: models.gateway, liveModels: models.live, lang, maxCostUsd: capUsd });
  if (!ready.ok) return refuse(context, runId, model, failureError(context, ready, runId), ready.reason);
  return ready;
}

/** A paid judge waits for the owner's yes to the real prompt's worst case (never more than the cap: the judge stays within it). */
function askToPay(ready: PreparedJudge, body: ArenaJudgeBody): void {
  if (ready.estimate.isFree || ready.ceilingUsd <= 0 || body.confirmPaid === true) return;
  const worstCaseUsd = ready.ceilingUsd;
  throw new PlaneError(409, "refused", fill(JUDGE_COPY.confirmPaid, { usd: usdUpToText(worstCaseUsd) }), undefined, undefined, { needsConfirmation: true, worstCaseUsd });
}

/** Runs the judge, aborted when the page goes away (its connection closes before the answer was sent). */
async function runJudge(context: RouteContext, record: RunRecord, ready: PreparedJudge, models: ArenaJudgeModels, claim: ArenaJudgeClaim, lang: Lang): Promise<JudgeVerdict | undefined> {
  const { res } = context;
  let left = false;
  const gone = (): void => {
    if (res.writableFinished) return;
    left = true;
    claim.abort();
  };
  res.on("close", gone);
  try {
    const result = await sendJudge({
      record, model: ready.model, gateway: models.gateway, liveModels: models.live, lang, signal: claim.signal, maxCostUsd: ready.capUsd,
    }, ready);
    if (result.ok) return result.verdict;
    const spent = spentOf(result);
    await audit(context, "refused", { runId: record.runId, model: ready.model, reason: result.reason, ...spent });
    // Nobody is left to answer when the page went away.
    if (result.reason === "aborted" && left) return undefined;
    throw failureError(context, result, record.runId);
  } finally {
    res.off("close", gone);
  }
}

/** Saves the verdict; a refusal or a disk that will not write it is audited with what the judge cost. */
async function saved(context: RouteContext, runId: string, verdict: JudgeVerdict): Promise<ArenaJudgeWire> {
  let stored: Awaited<ReturnType<typeof saveJudge>>;
  try {
    stored = await saveJudge(runId, verdict);
  } catch {
    const text = fill(JUDGE_COPY.notSaved, { usd: usdText(verdict.costUsd) });
    return refuse(context, runId, verdict.model, new PlaneError(500, "internal", text, undefined, undefined, { reason: "not-saved", costUsd: verdict.costUsd }), "save-error", verdict.costUsd);
  }
  if (!stored.ok) {
    if (stored.reason === "no-run") return refuse(context, runId, verdict.model, new PlaneError(404, "not-found", JUDGE_COPY.noRun), "save-no-run", verdict.costUsd);
    if (stored.reason === "running") return refuse(context, runId, verdict.model, failureError(context, { ok: false, reason: "not-finished" }, runId), "save-running", verdict.costUsd);
    const text = fill(JUDGE_COPY.notSaved, { usd: usdText(verdict.costUsd) });
    return refuse(context, runId, verdict.model, new PlaneError(500, "internal", text, undefined, undefined, { reason: "not-saved", costUsd: verdict.costUsd }), `save-${stored.reason}`, verdict.costUsd);
  }
  await audit(context, "saved", { runId, model: verdict.model, servedBy: verdict.servedBy, costUsd: verdict.costUsd, ...(verdict.winner !== undefined ? { winner: verdict.winner } : {}) });
  return judgeWire(stored.record.judge ?? verdict);
}

export async function judge(context: RouteContext): Promise<void> {
  const body = requireValid(arenaJudgeBodySchema, context.body);
  const runId = context.params[0] ?? "";
  // The verdict is written in the page's language when it sends one (a launch language is never saved on the server).
  const lang = body.lang ?? context.services.lang();
  // Reserved before anything else is awaited: a second click while one judge thinks never pays twice.
  const claim = context.services.arena.claimJudge(runId);
  if (claim === undefined) throw new PlaneError(409, "busy", JUDGE_COPY.judging);
  try {
    const record = await finishedRecord(context, runId);
    const models = await context.services.arena.judgeModels();
    const ready = await prepared(context, record, body, models, lang);
    askToPay(ready, body);
    const verdict = await runJudge(context, record, ready, models, claim, lang);
    if (verdict === undefined) return;
    const wire = await saved(context, runId, verdict);
    sendOk(context.res, redactValue(wire, { redact: context.services.redact }));
  } finally {
    claim.release();
  }
}
