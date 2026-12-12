/**
 * S7's settings (web spec §2.6, §8.3, P25, P27, P32, P33, P34): the local context (`/local contexto N`),
 * "Pensar más" (`/pensar`), the automatic advisor (`/advisor on|off`), subtasks (`/subtareas on|off`) and
 * "Equipo de modelos" (`modelTeam`, spec 2026-12-11)
 * through `PUT /app/api/settings` (settings.ts hands a body without `lang` here), and the /loops card as
 * `GET /projects/:pid/loops`. Each field is saved to app.json under its lock, audited by name, and every
 * live project restarts so the next request uses it (D21: now when idle, after the running turn otherwise;
 * the restart rereads app.json, restarts the gateway with the context and thinking, and reopens the session
 * with its grants kept, which rebuilds the advisor and subtask tools).
 */
import { z } from "zod";
import type { LoopKind } from "../../agent/loop-detector.js";
import { readAppState, updateAppState, type AppState } from "../../app/app-state.js";
import { requireValid, sendOk } from "../pipeline.js";
import { projectPath } from "../schemas.js";
import { visitProject } from "./project-access.js";
import type { RestartReason } from "../../agent/service/session-lifecycle.js";
import type { AgentHub } from "../hub.js";
import type { RouteContext, RouteSpec } from "./types.js";

/** §8.3: the context field's range (the TUI's /local contexto). */
export const MIN_LOCAL_CTX = 4_096;
export const MAX_LOCAL_CTX = 1_048_576;

export const agentSettingsBodySchema = z
  .object({
    localNumCtx: z.number().int().min(MIN_LOCAL_CTX).max(MAX_LOCAL_CTX).optional(),
    thinking: z.boolean().optional(),
    autoAdvisor: z.boolean().optional(),
    autoSubtasks: z.boolean().optional(),
    /** "Equipo de modelos" (spec 2026-12-11), as /ajustes → Avanzado. */
    modelTeam: z.boolean().optional(),
  })
  .strict()
  .refine((body) => Object.keys(body).length > 0, { message: "nothing to change" });

export type AgentSettingsBody = z.infer<typeof agentSettingsBodySchema>;
export type SettingsRestart = "none" | "now" | "after-turn";

/** A body for this route: an object without `lang` (S4's language switch keeps its own path). */
export function isAgentSettingsBody(body: unknown): boolean {
  return typeof body === "object" && body !== null && !Array.isArray(body) && !("lang" in body);
}

/** D21 for every live project: none open, one busy (after its turn), or all idle (now). */
export function restartLiveProjects(hub: Pick<AgentHub, "liveProjects" | "restartAll">, reason: RestartReason): SettingsRestart {
  const live = hub.liveProjects();
  if (live.length === 0) return "none";
  const busy = live.some((project) => project.session.service.activity() !== undefined);
  hub.restartAll(reason);
  return busy ? "after-turn" : "now";
}

function restartAfterSave(context: RouteContext): SettingsRestart {
  return restartLiveProjects(context.services.hub, "settings");
}

export async function saveAgentSettings(context: RouteContext): Promise<void> {
  const body = requireValid(agentSettingsBodySchema, context.body);
  // Choosing the team setting answers the once-only "your team stays on" line (the TUI's setModelTeam).
  await updateAppState((state): AppState => ({ ...state, ...body, ...(body.modelTeam !== undefined ? { modelTeamNotice: undefined } : {}) }));
  await context.services.audit.write("settings.change", { fields: Object.keys(body).sort().join(",") });
  sendOk(context.res, { ...body, restart: restartAfterSave(context) });
}

/** The detectors the TUI's /loops names, in its order. */
const LOOP_DETECTORS: readonly LoopKind[] = ["exact-repeat", "oscillation", "error-thrash", "no-progress", "text-repeat"];

export interface LoopsWire {
  readonly detectors: readonly LoopKind[];
  readonly autoAdvisor: boolean;
  readonly advisorModel?: string;
}

async function loops(context: RouteContext): Promise<void> {
  requireValid(z.object({}).strict(), Object.fromEntries(context.url.searchParams));
  const project = await visitProject(context);
  const advisorModel = project.session.roles().resolve("advisor");
  const redact = project.session.redact;
  sendOk<LoopsWire>(context.res, {
    detectors: LOOP_DETECTORS,
    autoAdvisor: (await readAppState()).autoAdvisor,
    ...(advisorModel !== undefined ? { advisorModel: redact(advisorModel) } : {}),
  });
}

export const LOOPS_ROUTES: readonly RouteSpec[] = [
  { method: "GET", path: projectPath("loops"), access: "session", handle: loops },
];
