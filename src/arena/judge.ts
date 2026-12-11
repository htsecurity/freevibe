/**
 * The AI judge (design: docs/superpowers/specs/2026-12-10-arena-judge-design.md, "Call"): one model the
 * user picked reads every lane of a finished run as an anonymous entry and names the best one, why, and
 * what each entry gets wrong. prepareJudge checks everything and builds the real prompt with its worst
 * case before anything is sent, so the CLI and the web ask about exactly the figure that is enforced;
 * sendJudge sends it: one streamed request pinned to that model (the lane transport: no fallback,
 * resent only after a provider error status, which nothing was billed for), with `max_tokens`; streamed
 * because a provider path can close a request that sends no byte for 60 s (Kilo does), which cut a
 * non-streamed judge on a slow model before its answer was ready; marked `patientFirstToken`, so while the
 * provider sends keep-alive comments the gateway waits up to PATIENT_FIRST_DATA_MAX_MS (180 s) for the first
 * token instead of the 60 s after which a fallback route moves on (a silent provider still fails at 60 s); one
 * repair request when its JSON is invalid and the repair's own worst case still fits under the figure
 * the user confirmed (the worst case, never more than the cap) after what the first request really
 * cost. Its cost is the lanes' own `costOfCall` on what the provider reported; a request that left and
 * came back with nothing to bill from is reported as what it may have cost. judgeRun never writes: the
 * caller saves the verdict with saveJudge (store.ts), which keeps a vote cast while the judge was thinking.
 */
import { estimateTokens } from "../agent/context.js";
import type { EmbeddedGateway } from "../agent/gateway/embedded.js";
import { costOfCall } from "../agent/session-setup.js";
import { gatewayModelTargets } from "../agent/session-window.js";
import { splitRef, UNFINISHED_ERRORS, unfinishedCounts, usageCounts, type TokenCounts } from "../agent/spend.js";
import type { AttemptSummary, ChatEvent, ChatRequest, FinishReason, Transport, TransportError, WireMessage } from "../agent/types.js";
import type { Localized } from "../catalog/schema.js";
import type { Lang } from "../lib/lang.js";
import type { LiveModelInfo } from "../providers/live-catalog.js";
import { cleanText } from "./activity.js";
import { buildJudgeEvidence, hasJudgeableWork, type JudgeEvidence } from "./judge-input.js";
import {
  estimateJudgeCost, judgeBudget, judgeFitsCap, judgeModelProblem, judgePromptTokens, judgeRequestUsd, judgeView, validJudgeCap,
  JUDGE_DEFAULT_MAX_USD, JUDGE_MIN_ENTRY_CHARS, type JudgeEstimate,
} from "./judge-model.js";
import { judgeFixedChars, judgeMessages, messageChars, repairMessages } from "./judge-prompt.js";
import { cleanJudgeText, parseJudgeAnswer, type JudgeAnswer } from "./judge-schema.js";
import { withLaneTransport } from "./transport.js";
import { JUDGE_LETTERS, type JudgeLane, type JudgeVerdict, type RunRecord } from "./types.js";

const DETAIL_CHARS = 200;

export interface JudgeRunInput {
  readonly record: RunRecord;
  /** The judge model, `provider/modelId` (already chosen: see pickJudgeModel for `auto`). */
  readonly model: string;
  /** A running embedded gateway (its secrets are redacted from everything the judge reads). */
  readonly gateway: EmbeddedGateway;
  readonly liveModels: readonly LiveModelInfo[];
  /** The language of the judge's texts. */
  readonly lang: Lang;
  readonly signal: AbortSignal;
  readonly now?: () => number;
  /** The spend ceiling: a finite number of dollars, 0 or more (anything else is refused as over-cap); default JUDGE_DEFAULT_MAX_USD. */
  readonly maxCostUsd?: number;
}

export type JudgeFailureReason =
  | "not-finished" | "nothing-to-judge" | "unknown-model" | "not-pinnable" | "over-cap" | "task-too-long"
  | "upstream" | "invalid-answer" | "too-long" | "aborted";

export interface JudgeFailure {
  readonly ok: false;
  readonly reason: JudgeFailureReason;
  /** Sanitized, redacted technical detail in English (the JSON output, the audit line): the provider's error, the schema issue. */
  readonly detail?: string;
  /** The same detail for the user, in their language (a provider's own words stay quoted as they came). */
  readonly detailText?: Localized;
  /** What the requests already sent cost (invalid-answer, too-long, upstream, aborted after a request). */
  readonly costUsd?: number;
  /**
   * A request left and came back with nothing to bill from (a lost answer, a timeout, a stop): the most
   * the provider may have charged for it, on top of `costUsd`.
   */
  readonly maybeCostUsd?: number;
  /** invalid-answer: the repair request was not sent, because it could have gone past the confirmed figure. */
  readonly notRetried?: true;
  /** over-cap: the worst case and the cap it is over. */
  readonly worstCaseUsd?: number;
  readonly capUsd?: number;
}

export type JudgeRunResult = { readonly ok: true; readonly verdict: JudgeVerdict } | JudgeFailure;

const usd4 = (value: number | undefined): string => `$${(value ?? 0).toFixed(4)}`;

/** `capFixed`: the cap cannot be raised where the user is, so the sentence stops at the figures (the caller's hint says what to do). */
function overCapMessage(failure: JudgeFailure, capFixed = false): Localized {
  if (!validJudgeCap(failure.capUsd ?? 0)) return { en: "The judge's cost cap must be a number of dollars, 0 or more.", es: "El tope de coste del juez tiene que ser una cantidad en dólares, 0 o más." };
  if (!Number.isFinite(failure.worstCaseUsd ?? 0)) return { en: "No price is known for this model, so its cost cannot be capped: pick another judge.", es: "No se conoce el precio de este modelo, así que su coste no se puede limitar: elige otro juez." };
  const tail: Localized = capFixed ? { en: ".", es: "." } : { en: ": pick a cheaper model or raise the cap.", es: ": elige un modelo más barato o sube el tope." };
  return { en: `The judge could cost up to ${usd4(failure.worstCaseUsd)}, over its cap of ${usd4(failure.capUsd)}${tail.en}`, es: `El juez podría costar hasta ${usd4(failure.worstCaseUsd)}, por encima de su tope de ${usd4(failure.capUsd)}${tail.es}` };
}

function invalidAnswerMessage(failure: JudgeFailure): Localized {
  if (failure.notRetried === true) {
    return {
      en: "The judge did not answer in the expected format, and it was not asked again so as not to go past the cost you agreed to.",
      es: "El juez no respondió con el formato esperado y no se le volvió a preguntar para no pasar del coste que aceptaste.",
    };
  }
  return { en: "The judge did not answer in the expected format, even after a second try.", es: "El juez no respondió con el formato esperado, ni siquiera en el segundo intento." };
}

/** What a failure means for the user (judgeFailureText adds the detail, the cost and what to do next). */
export function judgeFailureMessage(failure: JudgeFailure): Localized {
  switch (failure.reason) {
    case "not-finished": return { en: "This run is still going: judge it once it ends.", es: "Esta carrera sigue en marcha: júzgala cuando termine." };
    case "nothing-to-judge": return { en: "No model changed a text file in this run: there is nothing to judge.", es: "Ningún modelo cambió un archivo de texto en esta carrera: no hay nada que juzgar." };
    case "unknown-model": return failure.detailText ?? { en: "That model is not available as a judge. See freevibe models.", es: "Ese modelo no está disponible como juez. Mira freevibe models." };
    case "not-pinnable": return failure.detailText ?? { en: "That name is a route, not one exact model: pick an exact model as the judge.", es: "Ese nombre es una ruta, no un modelo exacto: elige un modelo exacto como juez." };
    case "over-cap": return overCapMessage(failure);
    case "task-too-long": return {
      en: "The task is too long for this judge's context: no room would be left to read the results. Pick a model with a larger context.",
      es: "La tarea es demasiado larga para el contexto de este juez: no quedaría sitio para leer los resultados. Elige un modelo con más contexto.",
    };
    case "upstream": return { en: "The judge's provider returned an error.", es: "El proveedor del juez devolvió un error." };
    case "invalid-answer": return invalidAnswerMessage(failure);
    case "too-long": return { en: "The judge's answer was cut off at its length limit.", es: "La respuesta del juez se cortó al llegar a su límite de longitud." };
    case "aborted": return { en: "The judge was stopped; nothing was saved.", es: "Se ha parado el juez; no se ha guardado nada." };
  }
}

const NEXT_STEP: Partial<Readonly<Record<JudgeFailureReason, Localized>>> = {
  upstream: { en: " Try again in a while or pick another model.", es: " Inténtalo de nuevo en un rato o elige otro modelo." },
  "invalid-answer": { en: " Try again or pick another model.", es: " Prueba otra vez o elige otro modelo." },
  "too-long": { en: " Pick another model (one that thinks less).", es: " Prueba con otro modelo (uno que piense menos)." },
};

export interface FailureTextOptions {
  /** How the cap is raised where the user is (a flag, or the terminal when the page cannot), after an over-cap refusal. */
  readonly capHint?: Localized;
  /**
   * The cap cannot be raised where the user is (the web page): the over-cap sentence does not tell them to
   * raise it, and `capHint` alone says what to do.
   */
  readonly capFixed?: boolean;
}

/**
 * The whole sentence a user reads for a failure, in both languages: the core's message, its detail (the
 * provider's own words quoted as they came), what it cost or may have cost, and what to do next.
 */
export function judgeFailureText(failure: JudgeFailure, options: FailureTextOptions = {}): Localized {
  const base = failure.reason === "over-cap" && options.capFixed === true ? overCapMessage(failure, true) : judgeFailureMessage(failure);
  const detail = failure.reason === "upstream" || failure.reason === "invalid-answer" ? failure.detailText : undefined;
  const withDetail = (sentence: string, shown: string | undefined): string => {
    if (shown === undefined || shown === "") return sentence;
    return `${sentence.replace(/[.]$/u, "")}: ${shown}${/[.!?…»”]$/u.test(shown) ? "" : "."}`;
  };
  const cap = failure.reason === "over-cap" && failure.worstCaseUsd !== undefined && Number.isFinite(failure.worstCaseUsd) && options.capHint !== undefined ? options.capHint : { en: "", es: "" };
  const spent = failure.costUsd !== undefined && failure.costUsd > 0 ? { en: ` It cost ${usd4(failure.costUsd)}.`, es: ` Ha costado ${usd4(failure.costUsd)}.` } : { en: "", es: "" };
  const maybe = failure.maybeCostUsd !== undefined && failure.maybeCostUsd > 0
    ? { en: ` It may have cost up to ${usd4(failure.maybeCostUsd)} more: a request got no answer to bill from.`, es: ` Puede haber costado hasta ${usd4(failure.maybeCostUsd)} más: una petición no devolvió nada con qué calcularlo.` }
    : { en: "", es: "" };
  const next = NEXT_STEP[failure.reason] ?? { en: "", es: "" };
  const line = (lang: Lang): string => `${withDetail(base[lang], detail?.[lang])}${cap[lang]}${spent[lang]}${maybe[lang]}${next[lang]}`;
  return { en: line("en"), es: line("es") };
}

interface Served {
  readonly provider: string;
  readonly model: string;
}

interface Exchange {
  readonly served: Served;
  readonly counts: TokenCounts;
  readonly costUsd: number;
  /** The request left and came back with nothing to bill from: it may still have been billed. */
  readonly unbilled: boolean;
  readonly end: { readonly kind: "answer"; readonly text: string; readonly reason: FinishReason } | { readonly kind: "error"; readonly error: TransportError };
}

interface Asked {
  readonly transport: Transport;
  readonly model: string;
  readonly info: LiveModelInfo;
  readonly pinned: Served;
  readonly maxTokens: number;
  /** The figure the user confirmed: the worst case, never more than the cap. The repair is sent only within it. */
  readonly ceilingUsd: number;
  readonly signal: AbortSignal;
}

/** The request's cost: what the provider reported (OpenRouter usage.cost) or the price table, as the lanes bill. */
function priced(served: Served, pinned: Served, counts: TokenCounts): number {
  return costOfCall({ provider: served.provider, model: served.model, requested: pinned.model, ...counts });
}

/** An attempt the provider answered with an error status (4xx, 5xx), or one never sent: nothing was billed. */
const attemptUnbilled = (attempt: AttemptSummary): boolean =>
  attempt.kind === "cooldown" || attempt.kind === "no_key" || (attempt.status !== undefined && attempt.status >= 400);

/**
 * Whether a failure is known to have cost nothing: an error status came back, no provider was tried, or
 * our own gateway could not be reached. A timeout, a lost or broken answer and a stop are not: the
 * provider may have generated (and billed) the whole answer.
 */
function knownUnbilled(error: TransportError): boolean {
  switch (error.kind) {
    case "http": case "rate_limited": case "no_providers": case "network": return true;
    case "all_failed": return error.attempts.length > 0 && error.attempts.every(attemptUnbilled);
    case "stream_broken": case "stall": case "aborted": return false;
  }
}

/**
 * The judge's resend: only after the provider answered with a 5xx status (or every attempt was benched),
 * which nothing was billed for. A timeout or a lost answer is never resent: the request may have been
 * generated and billed in full, and three of them would pass the worst case the user agreed to.
 */
export function judgeResendable(error: TransportError): boolean {
  if (error.kind === "http") return error.status >= 500;
  if (error.kind !== "all_failed" || error.attempts.length === 0) return false;
  return error.attempts.every((attempt) => attempt.kind === "cooldown" || (attempt.status !== undefined && attempt.status >= 500));
}

/** Sends one request and reads it to its end. A served request that broke is billed as the lanes bill it. */
async function exchange(asked: Asked, messages: readonly WireMessage[]): Promise<Exchange> {
  const request: ChatRequest = { model: asked.model, stream: true, messages, maxTokens: asked.maxTokens, patientFirstToken: true };
  const promptTokens = judgePromptTokens(messageChars(messages));
  let served: Served | undefined;
  let outputChars = 0;
  let finish: Extract<ChatEvent, { type: "finish" }> | undefined;
  let error: TransportError | undefined;
  for await (const event of asked.transport.send(request, asked.signal)) {
    if (event.type === "served") served = { provider: event.provider, model: event.model };
    else if (event.type === "text") outputChars += event.text.length;
    else if (event.type === "reasoning") outputChars += event.chars;
    else if (event.type === "finish") finish = event;
    else if (event.type === "error") error = event.error;
  }
  const who = served ?? asked.pinned;
  if (finish !== undefined) {
    const counts = usageCounts(finish.usage, { promptTokens, completionTokens: estimateTokens(Math.max(outputChars, finish.text.length)) });
    return { served: who, counts, costUsd: priced(who, asked.pinned, counts), unbilled: false, end: { kind: "answer", text: finish.text.trim(), reason: finish.reason } };
  }
  const failure: TransportError = error ?? { kind: "stream_broken", partialText: "" };
  const charged = served !== undefined && UNFINISHED_ERRORS.has(failure.kind);
  const counts = charged ? unfinishedCounts(promptTokens, outputChars) : { promptTokens: 0, completionTokens: 0, cachedTokens: 0 };
  return { served: who, counts, costUsd: charged ? priced(who, asked.pinned, counts) : 0, unbilled: !charged && !knownUnbilled(failure), end: { kind: "error", error: failure } };
}

const ATTEMPT_WORDS: Readonly<Record<AttemptSummary["kind"], Localized>> = {
  rate_limited: { en: "rate limited", es: "límite de peticiones" },
  auth: { en: "the key was refused", es: "la clave fue rechazada" },
  not_found: { en: "model not found", es: "modelo no encontrado" },
  bad_request: { en: "request refused", es: "petición rechazada" },
  upstream: { en: "provider error", es: "error del proveedor" },
  network: { en: "network error", es: "error de red" },
  timeout: { en: "no answer in time", es: "sin respuesta a tiempo" },
  empty: { en: "empty answer", es: "respuesta vacía" },
  cooldown: { en: "model paused for a moment", es: "modelo en pausa un momento" },
  no_key: { en: "no key", es: "sin clave" },
};

/** A provider error for the user: freevibe's words in their language, the provider's own words quoted as they came. */
function errorText(error: TransportError, secrets: readonly string[]): Localized {
  const quoted = (text: string): string => cleanText(text, secrets, DETAIL_CHARS);
  switch (error.kind) {
    case "http": {
      const said = quoted(error.message);
      return { en: `the provider answered HTTP ${error.status}${said === "" ? "" : `: “${said}”`}`, es: `el proveedor respondió HTTP ${error.status}${said === "" ? "" : `: «${said}»`}` };
    }
    case "network": return { en: `network error: “${quoted(error.message)}”`, es: `error de red: «${quoted(error.message)}»` };
    case "rate_limited": return { en: "the provider is rate limiting", es: "el proveedor está limitando las peticiones" };
    case "no_providers": return { en: "no provider can serve this model", es: "ningún proveedor puede servir este modelo" };
    case "all_failed": {
      const first = error.attempts[0];
      if (first === undefined) return { en: "every attempt failed", es: "todos los intentos fallaron" };
      const words = ATTEMPT_WORDS[first.kind];
      const status = first.status !== undefined ? ` (HTTP ${first.status})` : "";
      const said = quoted(first.message ?? "");
      return { en: `${words.en}${status}${said === "" ? "" : `: “${said}”`}`, es: `${words.es}${status}${said === "" ? "" : `: «${said}»`}` };
    }
    case "stream_broken": return { en: "the answer broke off", es: "la respuesta se cortó a medias" };
    case "stall": return { en: "the answer stalled", es: "la respuesta se quedó parada" };
    case "aborted": return { en: "stopped", es: "parado" };
  }
}

function errorDetail(error: TransportError, secrets: readonly string[]): string {
  return cleanText(rawErrorDetail(error), secrets, DETAIL_CHARS);
}

function rawErrorDetail(error: TransportError): string {
  if (error.kind === "http") return `http ${error.status}: ${error.message}`;
  if (error.kind === "network") return `network: ${error.message}`;
  const first = error.kind === "all_failed" ? error.attempts[0] : undefined;
  if (first === undefined) return error.kind;
  const status = first.status === undefined ? "" : ` http ${first.status}`;
  return `all_failed: ${first.kind}${status}${first.message === undefined ? "" : `: ${first.message}`}`;
}

interface Spent {
  readonly costUsd: number;
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly served: Served;
}

const addSpent = (spent: Spent | undefined, step: Exchange): Spent => ({
  costUsd: (spent?.costUsd ?? 0) + step.costUsd,
  promptTokens: (spent?.promptTokens ?? 0) + step.counts.promptTokens,
  completionTokens: (spent?.completionTokens ?? 0) + step.counts.completionTokens,
  served: step.served,
});

type Asking = { readonly ok: true; readonly answer: JudgeAnswer; readonly spent: Spent } | JudgeFailure;

/**
 * The repair request's worst case. Its prompt is estimated like the first one, scaled up (never down) by
 * how far the first request's reported prompt tokens ran past their estimate: base64 data, CJK text or
 * emoji tokenize far denser than JUDGE_CHARS_PER_TOKEN, and the first answer already shows by how much.
 * A long-prompt price tier applies to the scaled prompt (judgeRequestUsd).
 */
function repairWorstUsd(asked: Asked, first: readonly WireMessage[], step: Exchange, repair: readonly WireMessage[]): number {
  const scale = Math.max(1, step.counts.promptTokens / Math.max(1, judgePromptTokens(messageChars(first))));
  return judgeRequestUsd(asked.info, Math.ceil(judgePromptTokens(messageChars(repair)) * scale), asked.maxTokens);
}

/** A request that failed: upstream or aborted, with what it cost and what it may have cost. */
function failedStep(asked: Asked, step: Exchange & { readonly end: { readonly kind: "error" } }, spent: Spent, sent: readonly WireMessage[], secrets: readonly string[]): JudgeFailure {
  const aborted = step.end.error.kind === "aborted" || asked.signal.aborted;
  const maybe = step.unbilled ? judgeRequestUsd(asked.info, judgePromptTokens(messageChars(sent)), asked.maxTokens) : 0;
  return {
    ok: false, reason: aborted ? "aborted" : "upstream",
    ...(aborted ? {} : { detail: errorDetail(step.end.error, secrets), detailText: errorText(step.end.error, secrets) }),
    costUsd: spent.costUsd,
    ...(maybe > 0 && Number.isFinite(maybe) ? { maybeCostUsd: maybe } : {}),
  };
}

/** The first request, and the repair request when its JSON is invalid and the repair still fits the confirmed figure. */
async function ask(asked: Asked, messages: readonly WireMessage[], evidence: JudgeEvidence, secrets: readonly string[]): Promise<Asking> {
  const letters = evidence.entries.map((entry) => entry.letter);
  let spent: Spent | undefined;
  let sent = messages;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const step = await exchange(asked, sent);
    spent = addSpent(spent, step);
    if (step.end.kind === "error") return failedStep(asked, { ...step, end: step.end }, spent, sent, secrets);
    if (step.end.reason === "length") return { ok: false, reason: "too-long", costUsd: spent.costUsd };
    const parsed = parseJudgeAnswer(step.end.text, letters, secrets);
    if (parsed.ok) return { ok: true, answer: parsed.answer, spent };
    const detailText = { en: cleanText(parsed.issueText.en, secrets, DETAIL_CHARS), es: cleanText(parsed.issueText.es, secrets, DETAIL_CHARS) };
    if (attempt === 1) return { ok: false, reason: "invalid-answer", detail: cleanText(parsed.issue, secrets, DETAIL_CHARS), detailText, costUsd: spent.costUsd };
    const repair = repairMessages(messages, step.end.text, parsed.issue);
    if (spent.costUsd + repairWorstUsd(asked, sent, step, repair) > asked.ceilingUsd) {
      return {
        ok: false, reason: "invalid-answer", notRetried: true, detailText, costUsd: spent.costUsd,
        detail: cleanText(`not retried (a second request could go past the confirmed cost): ${parsed.issue}`, secrets, DETAIL_CHARS),
      };
    }
    sent = repair;
  }
  return { ok: false, reason: "invalid-answer", costUsd: spent?.costUsd ?? 0 };
}

function verdictOf(input: JudgeRunInput, evidence: JudgeEvidence, answer: JudgeAnswer, spent: Spent, secrets: readonly string[]): JudgeVerdict {
  const laneOf = new Map<string, number>(evidence.entries.map((entry) => [entry.letter, entry.lane]));
  const lanes = evidence.entries.flatMap((entry): JudgeLane[] => {
    const judged = answer.entries.find((item) => item.id === entry.letter);
    return judged === undefined ? [] : [{ lane: entry.lane, letter: entry.letter, score: judged.score, verdict: judged.verdict, strengths: judged.strengths, problems: judged.problems }];
  }).sort((a, b) => a.lane - b.lane);
  const winner = answer.winner === null ? undefined : laneOf.get(answer.winner);
  return {
    model: input.model,
    servedBy: cleanJudgeText(`${spent.served.provider}/${spent.served.model}`, secrets, 300) || input.model,
    at: (input.now ?? Date.now)(),
    lang: input.lang,
    costUsd: spent.costUsd,
    promptTokens: spent.promptTokens,
    completionTokens: spent.completionTokens,
    truncated: evidence.truncated,
    ...(winner === undefined ? {} : { winner }),
    summary: answer.summary,
    lanes,
  };
}

/** A judge ready to send: its real prompt and the worst case of that prompt, checked against the cap. */
export interface PreparedJudge {
  readonly ok: true;
  readonly model: string;
  /** The model as the judge sees it (a local model's window is the gateway's num_ctx). */
  readonly info: LiveModelInfo;
  readonly evidence: JudgeEvidence;
  readonly messages: readonly WireMessage[];
  readonly maxTokens: number;
  readonly capUsd: number;
  /** The real prompt's worst case: the figure shown before a paid judge is confirmed. */
  readonly estimate: JudgeEstimate;
  /** What the user confirms and what the repair request must stay within: the worst case, never more than the cap. */
  readonly ceilingUsd: number;
}

/** What a judge's prompt holds besides the entries: the run's task and check, the language and how many entries. */
export interface JudgeTaskInput {
  readonly lang: Lang;
  readonly task: string;
  readonly check?: string;
  /** How many entries (the run's lanes, one per raced model). */
  readonly lanes: number;
  readonly secrets: readonly string[];
}

/**
 * Characters left for the entries on `info` (already judgeView'd) once the fixed prompt (system message,
 * task, check) is paid for; undefined when each entry would get less than JUDGE_MIN_ENTRY_CHARS, so a
 * verdict would rest on no evidence ("task-too-long"). Known before a race starts: the race checks it
 * then, and prepareJudge again with the same numbers.
 */
export function judgeEntriesRoom(info: LiveModelInfo, input: JudgeTaskInput): number | undefined {
  const letters = JUDGE_LETTERS.slice(0, input.lanes);
  const base = { task: input.task, ...(input.check === undefined ? {} : { check: input.check }), secrets: input.secrets };
  const room = judgeBudget(info).promptChars - judgeFixedChars(input.lang, base, letters);
  return room < JUDGE_MIN_ENTRY_CHARS * letters.length ? undefined : room;
}

/** The judge's prepared inputs: the run, the model and the cap, without the signal (nothing is sent). */
export type JudgePrepareInput = Pick<JudgeRunInput, "record" | "model" | "gateway" | "liveModels" | "lang" | "maxCostUsd">;

/**
 * Everything checked before a request: the run, the model, the room the task leaves for the entries,
 * the evidence, the real prompt and its worst case against the cap. Reads the lane copies; sends nothing.
 * The CLI and the web call it before asking, so the figure they ask about is the one sendJudge enforces.
 */
export async function prepareJudge(input: JudgePrepareInput): Promise<PreparedJudge | JudgeFailure> {
  const { record } = input;
  if (record.result === undefined) return { ok: false, reason: "not-finished" };
  if (!hasJudgeableWork(record)) return { ok: false, reason: "nothing-to-judge" };
  const capUsd = input.maxCostUsd ?? JUDGE_DEFAULT_MAX_USD;
  if (!validJudgeCap(capUsd)) return { ok: false, reason: "over-cap", capUsd };
  const localWindow = input.gateway.localWindow();
  const problem = judgeModelProblem(input.model, input.liveModels, (ref) => gatewayModelTargets(input.gateway, ref), localWindow);
  const listed = input.liveModels.find((model) => model.ref === input.model);
  if (problem !== undefined || listed === undefined) {
    return { ok: false, reason: problem?.reason ?? "unknown-model", detail: problem?.message.en ?? input.model, ...(problem !== undefined ? { detailText: problem.message } : {}) };
  }
  const info = judgeView(listed, localWindow);
  const secrets = input.gateway.secrets();
  const base = { task: record.spec.task, ...(record.spec.check === undefined ? {} : { check: record.spec.check }), secrets };
  const entriesChars = judgeEntriesRoom(info, { ...base, lang: input.lang, lanes: record.result.lanes.length });
  if (entriesChars === undefined) return { ok: false, reason: "task-too-long" };
  const evidence = await buildJudgeEvidence({ record, judgeModel: input.model, secrets, entriesChars });
  const messages = judgeMessages(input.lang, { ...base, entries: evidence.entries });
  // `max_tokens` is fitted to this prompt under the cap (judgeOutputTokens): the estimate's is the one sent.
  const estimate = estimateJudgeCost(info, { capUsd, promptChars: messageChars(messages) });
  if (!judgeFitsCap(estimate, capUsd)) return { ok: false, reason: "over-cap", worstCaseUsd: estimate.worstCaseUsd, capUsd };
  return { ok: true, model: input.model, info, evidence, messages, maxTokens: estimate.maxTokens, capUsd, estimate, ceilingUsd: Math.min(estimate.worstCaseUsd, capUsd) };
}

/** Sends a prepared judge (see prepareJudge); never writes. */
export async function sendJudge(input: JudgeRunInput, ready: PreparedJudge): Promise<JudgeRunResult> {
  if (input.signal.aborted) return { ok: false, reason: "aborted" };
  // Split like a lane splits its model: the provider is everything before the first slash.
  const pinned: Served = splitRef(ready.model);
  const transport = withLaneTransport(input.gateway, pinned.provider, pinned.model, judgeResendable).transport;
  const secrets = input.gateway.secrets();
  const asked = await ask({ transport, model: ready.model, info: ready.info, pinned, maxTokens: ready.maxTokens, ceilingUsd: ready.ceilingUsd, signal: input.signal }, ready.messages, ready.evidence, secrets);
  if (!asked.ok) return asked;
  return { ok: true, verdict: verdictOf(input, ready.evidence, asked.answer, asked.spent, secrets) };
}

/** Judges a finished run; nothing is sent when it refuses (not-finished, nothing-to-judge, the model, task-too-long, over-cap). */
export async function judgeRun(input: JudgeRunInput): Promise<JudgeRunResult> {
  const ready = await prepareJudge(input);
  if (!ready.ok) return ready;
  return sendJudge(input, ready);
}
