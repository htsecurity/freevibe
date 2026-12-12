/**
 * S7's project routes (web spec §2.4, §8.4, §8.5, §8.6, §8.8): the model switch, effort, the spend cap and
 * the goal, /privado, the advisor and /plan-uso, all through the project's AgentService (the only path:
 * a paid model, a paid coder or a plan applies only after its confirming answer). A consent the service
 * opened comes back as `awaiting-consent` with its PromptWire, so the page draws the card inline; the same
 * prompt reaches every tab through the stream. A busy project answers 409 `busy`: the model, /privado,
 * effort, goal, advisor, plan and plan apply never change a running turn (the TUI queues them until it ends); the cap
 * applies at once, since lowering it is how a user stops a turn's spending.
 */
import { allowedWithoutTeam, MODEL_TEAM_COPY, teamOn } from "../../agent/orchestrator/model-team.js";
import { ActivityBusyError } from "../../agent/service/activity.js";
import type { ActionResult } from "../../agent/service/action-result.js";
import { ACCEPT_ALL_SANDBOX_REFUSAL } from "../../agent/service/copy.js";
import { readAppState } from "../../app/app-state.js";
import type { LiveProject } from "../live-project.js";
import { PlaneError, requireValid, sendOk, WEB_SMALL_BODY_BYTES } from "../pipeline.js";
import type { PromptWire, WireLocalized } from "../protocol.js";
import { emptyBodySchema, projectPath } from "../schemas.js";
import { advisorAskBodySchema, budgetBodySchema, effortBodySchema, goalBodySchema, modelBodySchema, planBodySchema } from "../schemas-models.js";
import { promptWire } from "../wire.js";
import { planCardWire, type PlanCardWire, type PlanOutcomeWire } from "./plan-wire.js";
import { visitProject, webClient } from "./project-access.js";
import type { RouteContext, RouteSpec } from "./types.js";

const COPY = {
  busy: { es: "El agente está trabajando; espera a que termine o páralo.", en: "The agent is working; wait for it to finish or stop it." },
  noSession: { es: "El proyecto no tiene una sesión abierta.", en: "The project has no open session." },
  closed: { es: "El proyecto se está cerrando.", en: "The project is closing." },
  unknownModel: { es: "Ningún proveedor conectado ofrece ese modelo.", en: "No connected provider serves that model." },
  invalidBudget: { es: "El tope debe estar entre 0 y 10.000 $.", en: "The cap must be between $0 and $10,000." },
  invalidGoal: { es: "El objetivo es demasiado largo (máximo 2.000 caracteres).", en: "The goal is too long (2,000 characters at most)." },
  notPrompt: {
    es: "Un objetivo que empieza por ! o / no se puede arrancar: escríbelo como una petición al agente.",
    en: "A goal that starts with ! or / cannot be started: write it as a request to the agent.",
  },
  noAdvisor: { es: "No hay ningún modelo de asesor listo. Conecta una API en Proveedores.", en: "No advisor model is ready. Connect an API in Providers." },
  budget: { es: "Asesor omitido: se alcanzó el tope de gasto de la sesión.", en: "Advisor skipped: the session cost cap is reached." },
  paidAdvisor: {
    es: "Asesor no consultado: es de pago y esta sesión solo usa modelos gratis sin tope de gasto. Pon un tope en Gasto o elige un asesor gratis en Ajustes › Modelos.",
    en: "Advisor not asked: it is paid and this session uses only free models with no cost cap. Set a cap under Cost or pick a free advisor in Settings › Models.",
  },
  unknownPlan: { es: "Ese plan ya no está disponible; crea otro.", en: "That plan is no longer available; make a new one." },
  declined: { es: "Cancelado.", en: "Cancelled." },
  // S6's refusals (session tools) never come from these actions; the table names them all (§13 join).
  chatOnly: { es: "Este proyecto es solo chat: no toca archivos.", en: "This project is chat only: it touches no files." },
  changed: { es: "Eso ya no está disponible; vuelve a intentarlo.", en: "That is no longer available; try again." },
} as const satisfies Record<string, WireLocalized>;

type Refusal = Extract<ActionResult, { readonly status: "refused" }>["code"];

const REFUSALS: Readonly<Record<Refusal, readonly [number, WireLocalized]>> = {
  "no-session": [409, COPY.noSession],
  closed: [409, COPY.closed],
  "unknown-model": [409, COPY.unknownModel],
  "consent-declined": [409, COPY.declined],
  "invalid-budget": [400, COPY.invalidBudget],
  "invalid-goal": [400, COPY.invalidGoal],
  "not-a-prompt": [409, COPY.notPrompt],
  "no-advisor": [409, COPY.noAdvisor],
  budget: [409, COPY.budget],
  "paid-advisor": [409, COPY.paidAdvisor],
  // Accept all in a sandbox session (spec 2026-12-11); the mode route answers it in its ActionResult.
  "host-only": [409, ACCEPT_ALL_SANDBOX_REFUSAL],
  "unknown-plan": [404, COPY.unknownPlan],
  busy: [409, COPY.busy],
  "chat-only": [409, COPY.chatOnly],
  stale: [409, COPY.changed],
  unavailable: [409, COPY.changed],
};

function refusal(code: Refusal): PlaneError {
  const [status, text] = REFUSALS[code];
  return new PlaneError(status, status === 404 ? "not-found" : "refused", text);
}

/** A busy service is 409 `busy`; anything else is the pipeline's. */
async function unlessBusy<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error: unknown) {
    if (error instanceof ActivityBusyError) throw new PlaneError(409, "busy", COPY.busy);
    throw error;
  }
}

/** Idle-only routes: while a turn or another activity runs, 409 `busy` and nothing changes. */
function refuseWhileBusy(project: LiveProject): void {
  if (project.session.service.activity() !== undefined) throw new PlaneError(409, "busy", COPY.busy);
}

export type ActionResultWire =
  | { readonly status: "applied" }
  | { readonly status: "awaiting-consent"; readonly promptId: string; readonly prompt?: PromptWire }
  | { readonly status: "needs-key"; readonly provider: string };

/** An ActionResult on the wire; a refusal is an envelope error. */
function actionWire(project: LiveProject, result: ActionResult): ActionResultWire {
  if (result.status === "refused") throw refusal(result.code);
  if (result.status !== "awaiting-consent") return result;
  const prompt = project.session.service.pending().find((item) => item.id === result.promptId);
  return { ...result, ...(prompt ? { prompt: promptWire(prompt, { redact: project.session.redact }) } : {}) };
}

async function model(context: RouteContext): Promise<void> {
  const { ref, pin } = requireValid(modelBodySchema, context.body);
  const project = await visitProject(context);
  project.touch();
  refuseWhileBusy(project);
  // The TUI's rule (model-select.ts routeAllowed): with the team off only Privado and the local-only route run.
  // app.json, not the session's copy: a team switched off in another tab counts before the restart rereads it.
  if (!allowedWithoutTeam(ref) && !teamOn(await readAppState())) throw new PlaneError(409, "refused", MODEL_TEAM_COPY.routeNeedsTeam);
  sendOk(context.res, actionWire(project, await project.session.service.setModel(ref, webClient(context), { pin })));
}

async function effort(context: RouteContext): Promise<void> {
  const body = requireValid(effortBodySchema, context.body);
  const project = await visitProject(context);
  refuseWhileBusy(project);
  const result = await project.session.service.setEffort(body.effort);
  if (result.status === "refused") throw refusal(result.code);
  sendOk(context.res, { effort: body.effort });
}

async function budget(context: RouteContext): Promise<void> {
  const { usd } = requireValid(budgetBodySchema, context.body);
  const project = await visitProject(context);
  const result = await project.session.service.setBudget(usd ?? undefined);
  if (result.status === "refused") throw refusal(result.code);
  sendOk(context.res, { spentUsd: result.spentUsd, budgetUsd: result.budgetUsd ?? null });
}

async function goal(context: RouteContext): Promise<void> {
  const body = requireValid(goalBodySchema, context.body);
  const project = await visitProject(context);
  refuseWhileBusy(project);
  const result = await project.session.service.setGoal(body.goal ?? undefined, webClient(context), {
    start: body.start, ...(body.budgetUsd !== undefined ? { budgetUsd: body.budgetUsd } : {}),
  });
  if (result.status === "refused") throw refusal(result.code);
  sendOk(context.res, { goal: result.goal ?? null, started: result.started });
}

async function makePrivate(context: RouteContext): Promise<void> {
  requireValid(emptyBodySchema, context.body);
  const project = await visitProject(context);
  refuseWhileBusy(project);
  sendOk(context.res, actionWire(project, await project.session.service.setPrivate(webClient(context))));
}

async function advisorAsk(context: RouteContext): Promise<void> {
  const { question } = requireValid(advisorAskBodySchema, context.body);
  const project = await visitProject(context);
  const result = await unlessBusy(() => project.session.service.askAdvisor(question));
  if (result.status === "refused") throw refusal(result.code);
  const redact = project.session.redact;
  sendOk(context.res, result.status === "answered"
    ? { model: redact(result.model), advice: redact(result.advice) }
    : { model: redact(result.model), failure: result.failure });
}

async function plan(context: RouteContext): Promise<void> {
  const request = requireValid(planBodySchema, context.body);
  const project = await visitProject(context);
  const result = await unlessBusy(() => project.session.service.plan(request));
  if (result.status === "refused") throw refusal(result.code);
  sendOk<PlanCardWire>(context.res, planCardWire(result.planId, result.plan, project.session.liveModels(), project.session.redact));
}

async function applyPlan(context: RouteContext): Promise<void> {
  requireValid(emptyBodySchema, context.body);
  const project = await visitProject(context);
  sendOk(context.res, actionWire(project, await unlessBusy(() => project.session.service.applyPlan(context.params[1] ?? "", webClient(context)))));
}

/** S7-R3-03: what became of the plan's last apply, so the Plan page says "applied" only when it ran. */
async function planOutcome(context: RouteContext): Promise<void> {
  const project = await visitProject(context);
  sendOk<PlanOutcomeWire>(context.res, { outcome: project.session.service.planOutcome(context.params[1] ?? "") });
}

async function spending(context: RouteContext): Promise<void> {
  const project = await visitProject(context);
  sendOk(context.res, project.session.spending());
}

export const SPENDING_ROUTES: readonly RouteSpec[] = [
  { method: "PUT", path: projectPath("model"), access: "session", bodyLimit: WEB_SMALL_BODY_BYTES, handle: model },
  { method: "PUT", path: projectPath("effort"), access: "session", bodyLimit: WEB_SMALL_BODY_BYTES, handle: effort },
  { method: "PUT", path: projectPath("budget"), access: "session", bodyLimit: WEB_SMALL_BODY_BYTES, handle: budget },
  { method: "PUT", path: projectPath("goal"), access: "session", bodyLimit: WEB_SMALL_BODY_BYTES, handle: goal },
  { method: "POST", path: projectPath("private"), access: "session", bodyLimit: WEB_SMALL_BODY_BYTES, handle: makePrivate },
  { method: "POST", path: projectPath("advisor/ask"), access: "session", bodyLimit: WEB_SMALL_BODY_BYTES * 2, handle: advisorAsk },
  { method: "POST", path: projectPath("plan"), access: "session", bodyLimit: WEB_SMALL_BODY_BYTES, handle: plan },
  { method: "POST", path: projectPath("plan/([A-Za-z0-9_-]{22})/apply"), access: "session", bodyLimit: WEB_SMALL_BODY_BYTES, handle: applyPlan },
  { method: "GET", path: projectPath("spending"), access: "session", handle: spending },
  { method: "GET", path: projectPath("plan/([A-Za-z0-9_-]{22})"), access: "session", handle: planOutcome },
];
