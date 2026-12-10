import { z } from "zod";
import { estimateTokens } from "../context.js";
import { uniqueModels } from "../session-route.js";
import { addToolProgress, billAnswer, billingBlocks, reachableModels, splitRef, totalToolArgChars, UNFINISHED_ERRORS, unfinishedCounts, usageCounts, type Billing, type TokenCounts, type ToolArgChars } from "../spend.js";
import type { Localized } from "../../catalog/schema.js";
import type { AgentEvent, ChatEvent, ChatRequest, PreparedCall, Tool, ToolContext, ToolResult, Transport, TransportError } from "../types.js";

/** What a billed consult reports: the same counts the meter billed, for an /estadisticas row. */
export type ConsultRequestDone = Extract<AgentEvent, { type: "request-done" }>;

const ADVISOR_SYSTEM = [
  "You are freevibe's fast technical Advisor model.",
  "Give crisp, concrete, actionable engineering advice in 3–8 short bullets.",
  "Identify root causes, risks, edge cases, or better strategies. Do not write filler.",
].join(" ");

/** The main model asked to reflect when no advisor answered (no tools are sent either way). */
export const REFLECTION_SYSTEM = [
  "You are the coding agent itself, pausing to reflect without tools.",
  "Look at what was tried, name the most likely root cause, and give 2-3 short, concrete next steps that differ from what already failed.",
].join(" ");

export interface AdvisorConsultation {
  readonly ok: boolean;
  readonly model: string;
  readonly advice: string;
  /** Why it failed, short enough for a notice: `429`, an HTTP status, `empty` or the error kind. */
  readonly failure?: string;
}

/** `429` for a rate limit, the status of an HTTP error, else the error kind. */
export function failureLabel(error: TransportError): string {
  if (error.kind === "rate_limited") return "429";
  if (error.kind === "http") return String(error.status);
  return error.kind;
}

/** Shown in place of advice when the `/maxcost` ceiling stops a paid consult. */
export const ADVISOR_BUDGET_TEXT = "Advisor skipped: the session cost cap (/maxcost) is reached.";

export async function consultAdvisor(options: {
  readonly transport: Transport;
  readonly model: string;
  readonly question: string;
  readonly context?: string;
  readonly signal: AbortSignal;
  /** Replaces the advisor's system prompt (the main model's reflection). */
  readonly system?: string;
  /** The session's spend meter: the consult is refused at the ceiling (unless free) and billed after. */
  readonly billing?: Billing;
  /** Models `model` may reach (a registered route alias's chain), for the free check; default `[model]`. */
  readonly chain?: readonly string[];
  /** Called once with what the meter billed (finished, or served and then broken); never for a free-of-charge failure. */
  readonly onRequestDone?: (event: ConsultRequestDone) => void;
  /** Milliseconds now; Date.now by default. */
  readonly now?: () => number;
}): Promise<AdvisorConsultation> {
  if (options.billing !== undefined && billingBlocks(options.billing, options.chain ?? [options.model])) {
    return { ok: false, model: options.model, advice: ADVISOR_BUDGET_TEXT, failure: "budget" };
  }
  const userContent = options.context
    ? `${options.question}\n\nContext:\n${options.context.slice(0, 6_000)}`
    : options.question;
  const system = options.system ?? ADVISOR_SYSTEM;
  const request: ChatRequest = {
    model: options.model,
    stream: false,
    messages: [
      { role: "system", content: system },
      { role: "user", content: userContent },
    ],
  };

  const promptTokens = estimateTokens(system.length + userContent.length);
  const now = options.now ?? Date.now;
  const startedAt = now();
  const read = await readConsult(options.transport.send(request, options.signal), options.model);
  const billed = options.billing === undefined ? undefined : billConsult(options.billing, read, promptTokens);
  if (billed !== undefined) {
    options.onRequestDone?.({ type: "request-done", origin: splitRef(read.model), ...billed.counts, estimated: billed.estimated, reasoningChars: read.reasoningChars, latencyMs: Math.max(0, now() - startedAt) });
  }
  if (read.end.kind === "error") {
    return { ok: false, model: read.model, advice: `Advisor unavailable (${failureLabel(read.end.error)}).`, failure: failureLabel(read.end.error) };
  }
  const text = read.end.kind === "finish" ? read.end.finish.text.trim() : "";
  return {
    ok: text.length > 0,
    model: read.model,
    advice: text || "Advisor returned no guidance.",
    ...(text.length > 0 ? {} : { failure: "empty" }),
  };
}

/** One consult's stream: who served it, its partial text, reasoning and tool-call arguments, and how it ended. */
interface ConsultRead {
  readonly model: string;
  readonly served: boolean;
  readonly partial: string;
  readonly reasoningChars: number;
  readonly toolArgChars: number;
  /** `ended`: the stream stopped with neither (no advice; billed as a broken stream, as in the loop). */
  readonly end:
    | { readonly kind: "finish"; readonly finish: Extract<ChatEvent, { type: "finish" }> }
    | { readonly kind: "error"; readonly error: TransportError }
    | { readonly kind: "ended" };
}

/** Reads a consult's stream up to its finish or error. */
async function readConsult(events: AsyncIterable<ChatEvent>, model: string): Promise<ConsultRead> {
  let servedModel = model;
  let served = false;
  let partial = "";
  let reasoningChars = 0;
  let toolChars: ToolArgChars = {};
  const read = (end: ConsultRead["end"]): ConsultRead => ({ model: servedModel, served, partial, reasoningChars, toolArgChars: totalToolArgChars(toolChars), end });
  for await (const event of events) {
    if (event.type === "served") {
      served = true;
      servedModel = `${event.provider}/${event.model}`;
    } else if (event.type === "text") {
      partial += event.text;
    } else if (event.type === "reasoning") {
      reasoningChars += event.chars;
    } else if (event.type === "tool-progress") {
      toolChars = addToolProgress(toolChars, event);
    } else if (event.type === "finish") {
      return read({ kind: "finish", finish: event });
    } else if (event.type === "error") {
      return read({ kind: "error", error: event.error });
    }
  }
  return read({ kind: "ended" });
}

/**
 * Bills a consult like the loop bills a request: a finished one from its usage (the estimates stand in, with
 * the reasoning counted as output), a served one that broke, stalled or was aborted like spend.ts
 * unfinishedCounts (the raw prompt estimate: a consult has no calibration; its partial text, reasoning and
 * tool-call arguments as output); others are free. Returns what it billed, undefined when nothing.
 */
function billConsult(billing: Billing, read: ConsultRead, promptTokens: number): { readonly counts: TokenCounts; readonly estimated: boolean } | undefined {
  const { end } = read;
  if (end.kind === "finish") {
    const counts = usageCounts(end.finish.usage, { promptTokens, completionTokens: estimateTokens(end.finish.text.length + read.reasoningChars) });
    billAnswer(billing, read.model, counts);
    return { counts, estimated: end.finish.usage === undefined };
  }
  const error: TransportError = end.kind === "ended" ? { kind: "stream_broken", partialText: read.partial } : end.error;
  if (!read.served || !UNFINISHED_ERRORS.has(error.kind)) return undefined;
  const output = read.partial === "" && error.kind === "stream_broken" ? error.partialText : read.partial;
  const counts = unfinishedCounts(promptTokens, output.length + read.reasoningChars + read.toolArgChars);
  billAnswer(billing, read.model, counts);
  return { counts, estimated: true };
}

const advisorSchema = z.object({
  question: z.string().min(1).max(2_000),
  context: z.string().max(8_000).optional(),
});
type AdvisorArgs = z.infer<typeof advisorSchema>;

export interface AdvisorToolDeps {
  readonly transport: Transport;
  readonly resolveModel: () => string | undefined;
  /** The app's spend meter: consults count toward `/maxcost` and stop at it. */
  readonly billing?: Billing;
  readonly onConsult?: (info: { readonly model: string; readonly reason: string; readonly advice: string }) => void;
  /** The session model: from a free one with no cap above $0 a paid advisor is never asked (spend.ts paidLinksAllowed). */
  readonly sessionModel?: () => string;
  /** Other advisors, in order, to ask instead when the advisor role is paid and the session is free. */
  readonly alternatives?: () => readonly string[];
  /** Called once with what the meter billed for a consult, so /stats shows it as an advisor row. */
  readonly onRequestDone?: (event: ConsultRequestDone) => void;
}

/** Shown to the model when a free session would have to pay for the advisor: nothing was sent. */
export const ADVISOR_PAID_TEXT = "Not sent: the advisor model is paid, this session uses only free models with no /maxcost spending cap, and no free advisor is available. Continue without the advisor.";

/** The tool card's reasons (ToolResult.reason): what the model reads above stays English. */
const PAID_REASON: Localized = {
  en: "Not sent: the advisor is paid and this session uses only free models with no /maxcost cap.",
  es: "No enviado: el asesor es de pago y esta sesión solo usa modelos gratis sin tope de gasto (/presupuesto).",
};
const NONE_REASON: Localized = { en: "No advisor model is ready.", es: "No hay ningún modelo asesor listo." };
const BUDGET_REASON: Localized = { en: "The session cost cap (/maxcost) is reached.", es: "Se alcanzó el tope de gasto de la sesión (/presupuesto)." };

type AdvisorPick = { readonly model: string } | { readonly blocked: "none" | "paid" };

/** The card's summary and reason for a consult that gave no advice (budget, an error or an empty answer). */
function failedConsult(res: AdvisorConsultation): Pick<ToolResult, "summary" | "reason"> {
  if (res.failure === "budget") return { summary: { en: "advisor skipped (cost cap)", es: "asesor omitido (tope de gasto)" }, reason: BUDGET_REASON };
  if (res.failure === "empty") {
    return { summary: { en: "advisor gave no guidance", es: "el asesor no ha dado ninguna recomendación" }, reason: { en: `${res.model} returned an empty answer.`, es: `${res.model} ha devuelto una respuesta vacía.` } };
  }
  const why = res.failure ?? "error";
  return { summary: { en: `advisor unavailable (${why})`, es: `asesor no disponible (${why})` }, reason: { en: `${res.model} did not answer.`, es: `${res.model} no ha respondido.` } };
}

/** The advisor role's model, or on a free session with no cap the first free one among it and the alternatives. */
function pickAdvisor(deps: AdvisorToolDeps): AdvisorPick {
  const model = deps.resolveModel();
  if (!model) return { blocked: "none" };
  const head = deps.sessionModel?.();
  if (deps.billing === undefined || head === undefined) return { model };
  const reachable = reachableModels(deps.billing, head, uniqueModels([model, ...(deps.alternatives?.() ?? [])]))[0];
  return reachable === undefined ? { blocked: "paid" } : { model: reachable };
}

export function createAskAdvisorTool(deps: AdvisorToolDeps): Tool<AdvisorArgs> {
  return {
    name: "ask_advisor",
    kind: "read",
    def: {
      type: "function",
      function: {
        name: "ask_advisor",
        description: "Consult the fast Advisor model (e.g. Haiku/Flash-Lite) for architecture review, debugging second opinion, or breaking a stuck loop.",
        parameters: {
          type: "object",
          properties: {
            question: { type: "string", description: "Specific question or dilemma for the advisor" },
            context: { type: "string", description: "Relevant error, file summary, or trade-off context" },
          },
          required: ["question"],
        },
      },
    },
    parse(raw) {
      const parsed = advisorSchema.safeParse(typeof raw === "string" ? JSON.parse(raw) : raw);
      return parsed.success ? { ok: true, args: parsed.data } : { ok: false, error: "Expected {question: string, context?: string}." };
    },
    async prepare(args): Promise<PreparedCall<AdvisorArgs>> {
      const pick = pickAdvisor(deps);
      if ("blocked" in pick) {
        return pick.blocked === "paid"
          ? { name: "ask_advisor", args, refusal: ADVISOR_PAID_TEXT, refusalReason: PAID_REASON }
          : { name: "ask_advisor", args, refusal: "No advisor model is configured or ready.", refusalReason: NONE_REASON };
      }
      return { name: "ask_advisor", args };
    },
    async execute(args, context: ToolContext): Promise<ToolResult> {
      const pick = pickAdvisor(deps);
      if ("blocked" in pick && pick.blocked === "paid") {
        return { ok: false, content: ADVISOR_PAID_TEXT, summary: { en: "advisor skipped (paid, free session)", es: "asesor omitido (de pago, sesión gratis)" }, reason: PAID_REASON };
      }
      if ("blocked" in pick) {
        return { ok: false, content: "No advisor model available.", summary: { en: "no advisor", es: "sin asesor" }, reason: NONE_REASON };
      }
      const { model } = pick;
      const res = await consultAdvisor({
        transport: deps.transport,
        model,
        question: context.redactor.redact(args.question),
        ...(args.context ? { context: context.redactor.redact(args.context) } : {}),
        signal: context.signal,
        ...(deps.billing ? { billing: deps.billing } : {}),
        ...(deps.onRequestDone ? { onRequestDone: deps.onRequestDone } : {}),
      });
      if (res.ok) deps.onConsult?.({ model: res.model, reason: args.question.slice(0, 80), advice: res.advice });
      const content = context.redactor.redact(`[Advisor: ${res.model}]\n${res.advice}`);
      // One request went out unless the cost cap stopped it first: the turn summary adds it.
      const helper = { role: "advisor" as const, requests: res.failure === "budget" ? 0 : 1 };
      if (!res.ok) return { ok: false, content, ...failedConsult({ ...res, model: context.redactor.redact(res.model) }), helper };
      return { ok: true, content, summary: { en: `advised by ${res.model}`, es: `consejo de ${res.model}` }, helper };
    },
  };
}

/** What a billed one-shot helper request needs: the session's meter and where its stats row goes. */
export interface HelperBilling {
  readonly billing: () => Billing;
  /** Called once with what the meter billed (as a consult's onRequestDone). */
  readonly onRequestDone: (event: ConsultRequestDone) => void;
  readonly now?: () => number;
}

/**
 * `inner` with every request billed like a consult (the /plan-uso planner, web spec §3.4 T-PEND-5): the
 * events are read to their end, billed through the meter (billConsult), reported, then replayed. The
 * caller decides beforehand whether the request may go out (reachableModels, billingBlocks).
 */
export function billedTransport(inner: Transport, options: HelperBilling): Transport {
  return {
    async *send(request: ChatRequest, signal: AbortSignal): AsyncIterable<ChatEvent> {
      const now = options.now ?? Date.now;
      const startedAt = now();
      const events: ChatEvent[] = [];
      for await (const event of inner.send(request, signal)) events.push(event);
      const read = await readConsult(replay(events), request.model);
      const promptChars = request.messages.reduce((sum, message) => sum + (typeof message.content === "string" ? message.content.length : 0), 0);
      const billed = billConsult(options.billing(), read, estimateTokens(promptChars));
      if (billed !== undefined) {
        options.onRequestDone({ type: "request-done", origin: splitRef(read.model), ...billed.counts, estimated: billed.estimated, reasoningChars: read.reasoningChars, latencyMs: Math.max(0, now() - startedAt) });
      }
      yield* events;
    },
  };
}

async function* replay(events: readonly ChatEvent[]): AsyncIterable<ChatEvent> {
  yield* events;
}
