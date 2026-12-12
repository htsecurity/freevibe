/**
 * The S7 ports of a web project's AgentService (web spec §1.4, §8): the model switch, effort, cap and goal,
 * the advisor, and /plan-uso, as AppController provides them to the TUI. Each saved change goes through
 * `save` (app.json under its lock; the session reads the saved state afterwards).
 */
import type { EmbeddedGateway } from "../../agent/gateway/embedded.js";
import type { AgentSession } from "../../agent/loop.js";
import { gatewayPrivacyInput } from "../../agent/model-privacy.js";
import { createAdvisorPort, type AdvisorPort } from "../../agent/service/advisor-control.js";
import { consentFor } from "../../agent/service/consent.js";
import { keepsSessionModel } from "../../agent/service/kept-model.js";
import { keyOffersFor } from "../../agent/service/key-offers.js";
import { rememberLocalPick } from "../../agent/service/local-models.js";
import type { ModelPort } from "../../agent/service/model-control.js";
import { MODEL_TEAM_COPY, teamOn } from "../../agent/orchestrator/model-team.js";
import { buildPlan } from "../../agent/service/plan-build.js";
import type { ServiceEvent } from "../../agent/service/service-event.js";
import type { PlanChange, PlanPort } from "../../agent/service/plan-control.js";
import type { SpendingPort } from "../../agent/service/spending-control.js";
import { savedCeiling, type Billing, type SpendMeter } from "../../agent/spend.js";
import type { SessionStatsTracker } from "../../agent/stats.js";
import type { AppState } from "../../app/app-state.js";
import type { Lang } from "../../lib/lang.js";
import { freevibePaths } from "../../lib/paths.js";
import type { LiveModelInfo } from "../../providers/live-catalog.js";
import type { ProjectRoles } from "./roles.js";

export interface PortSources {
  readonly gateway: EmbeddedGateway;
  readonly root: string;
  readonly chatOnly: boolean;
  readonly session: () => AgentSession | undefined;
  readonly state: () => AppState;
  /** Saves a change to app.json (under its lock) and keeps the saved state. */
  readonly save: (change: (state: AppState) => AppState) => Promise<void>;
  readonly liveModels: () => readonly LiveModelInfo[];
  readonly roles: ProjectRoles;
  readonly spend: SpendMeter;
  readonly stats: SessionStatsTracker;
  readonly billing: () => Billing;
  readonly lang: () => Lang;
  readonly clock: () => number;
  /** Reopens the session keeping its grants (a role change without a coder switch). */
  readonly reopen: () => Promise<void>;
  /** A line every client of this project gets (the plan turned the model team on). */
  readonly publish: (event: Extract<ServiceEvent, { readonly type: "info" }>) => void;
}

const open = (sources: PortSources) => (): boolean => sources.session() !== undefined;

export function webModelPort(sources: PortSources): ModelPort {
  const { gateway } = sources;
  return {
    current: () => sources.session()?.model(),
    live: sources.liveModels,
    offers: () => keyOffersFor(gateway.runtime(), sources.clock()),
    runtime: () => gateway.runtime(),
    async apply(ref, pin) {
      sources.session()?.setModel(ref);
      if (sources.chatOnly) return;
      const { root } = sources;
      await sources.save((state) => ({
        ...state,
        projectModels: pin ? { ...state.projectModels, [root]: ref } : Object.fromEntries(Object.entries(state.projectModels).filter(([key]) => key !== root)),
      }));
    },
    localReady: () => gateway.localInfo()?.capabilities.includes("tools") ?? false,
    // A picked local Ollama model becomes config.localModel (the service restarts the gateway after the turn).
    rememberLocal: (ref) => rememberLocalPick(ref, gateway.runtime()),
  };
}

export function webSpendingPort(sources: PortSources): SpendingPort {
  return {
    open: open(sources),
    applyEffort: (effort) => sources.session()?.setEffort(effort),
    applyLimit: (ceiling) => sources.spend.setLimit(ceiling),
    spent: () => sources.spend.spent(),
    save: (change) => sources.save((state) => ({ ...state, ...change })),
  };
}

export function webAdvisorPort(sources: PortSources): AdvisorPort {
  const { gateway } = sources;
  return createAdvisorPort({
    open: open(sources),
    sessionModel: () => sources.session()?.model() ?? "",
    advisorRole: () => sources.roles.resolve("advisor"),
    runtime: () => gateway.runtime(),
    seams: () => ({ privacyOf: gatewayPrivacyInput(gateway).privacyOf, localInfo: gateway.localInfo() }),
    transport: gateway.transport,
    billing: sources.billing,
    stats: sources.stats,
  });
}

/**
 * The plan goes live: saved (a plan turns the model team on), effort and cap in the session, then the coder
 * unless the session keeps its model. When the team was off the session reopens with its fallback and helpers
 * (a coder switch alone does not), and one line says the team is on (the TUI's #applyPlanChange).
 */
async function applyPlanChange(sources: PortSources, models: ModelPort, change: PlanChange): Promise<void> {
  const wasOff = !teamOn(sources.state());
  await sources.save((state) => ({ ...state, ...change }));
  const session = sources.session();
  session?.setEffort(change.effort);
  if (change.budgetUsd !== undefined) sources.spend.setLimit(savedCeiling(change.budgetUsd));
  const coder = change.roleModels.coder;
  const current = session?.model() ?? "";
  // The plan-apply card already carried the paid consent for this coder (plan-control.ts).
  const switched = coder !== undefined && coder !== current && !keepsSessionModel(current, sources.gateway.runtime());
  if (switched) await models.apply(coder, true);
  if (!switched || wasOff) await sources.reopen();
  if (wasOff) sources.publish({ type: "info", tone: "ok", text: MODEL_TEAM_COPY.planOn });
}

export function webPlanPort(sources: PortSources, models: ModelPort): PlanPort {
  const { gateway } = sources;
  return {
    open: open(sources),
    build: (request, signal) => buildPlan({
      runtime: () => gateway.runtime(), localInfo: () => gateway.localInfo(), transport: gateway.transport,
      // §0.2-6: the planner stays within the session's privacy, as every helper.
      // With the team off the plan's own candidate is another model: the session's one model plans (none when
      // there is no model to run: the data plan, no request).
      planner: (candidate) => (teamOn(sources.state()) ? sources.roles.helpers().planner(candidate) : sources.roles.single()),
      liveModels: sources.liveModels, marketCacheDir: freevibePaths().cache, lang: sources.lang,
      preference: () => sources.state().tierPreference, budgetUsd: () => sources.state().budgetUsd,
      // §3.4 T-PEND-5: the paid rule and the meter, as every helper request.
      spending: { billing: sources.billing, head: () => sources.session()?.model() ?? "", onRequestDone: (event) => sources.stats.recordRequestDone(event, "planner") },
    }, request, signal),
    // The saved coder is global: a private or local session keeps its model, but the paid line still shows.
    paidCoder: (plan) => {
      const coder = plan.assignments.coder;
      if (coder === undefined) return false;
      return consentFor(coder, sources.liveModels(), gateway.runtime(), keyOffersFor(gateway.runtime(), sources.clock())).kind !== "none";
    },
    apply: (change) => applyPlanChange(sources, models, change),
  };
}
