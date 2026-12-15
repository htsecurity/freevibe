/**
 * The session tools and composer controls over HTTP (web spec §2.4, S6): mode (menu and Shift+Tab),
 * sessions (new, list, resume, continue), compact and context, /init, changes and their diffs, undo,
 * the last output, command grants, thoughts, stats, security, loops and the ↑ history. Every answer comes
 * from the project's AgentService (the same rules the TUI follows) and every string leaving here passes
 * the project's redactor. A diff is fetched by an index `GET /changes` issued, never by a path (F13): any
 * other index is 400.
 */
import { redactValue } from "../../agent/service/event-redact.js";
import type { LiveProject } from "../live-project.js";
import type { ResumeOutcome } from "../../agent/service/session-lifecycle.js";
import { TOOLS_COPY } from "../../agent/service/copy-tools.js";
import { PlaneError, requireValid, sendEnvelope, sendOk, WEB_SMALL_BODY_BYTES } from "../pipeline.js";
import type {
  ActionResultWire, ChangedFileWire, CompactWire, ContextWire, FileDiffWire, InputAcceptedWire, ModeCycleWire, ResumeWire,
  SecurityWire, SessionSummaryWire, ThoughtAnswerWire, UndoPlanWire,
} from "../protocol.js";
import {
  diffBodySchema, emptyBodySchema, grantRevokeBodySchema, modeBodySchema, projectPath, resumeBodySchema, stateQuerySchema, thoughtQuerySchema, undoBodySchema,
} from "../schemas.js";
import { isParallelRoot } from "../project/parallel-guard.js";
import { savedEntries, savedText } from "../project/reopen-files.js";
import { previousWork } from "../../direct/work-store.js";
import { liveProject, visitProject, webClient } from "./project-access.js";
import type { RouteContext, RouteSpec } from "./types.js";

const COPY = {
  parallel:{es:"Las copias de trabajo en paralelo piden permiso para cambiar archivos.",en:"Parallel copies ask before changing files."},
  noDiff: { es: "Ese archivo ya no está en la lista de cambios. Vuelve a abrir Cambios.", en: "That file is no longer in the changes list. Open Changes again." },
  noThoughts: TOOLS_COPY.noThoughts,
  noStats: { es: "Aún no hay estadísticas de esta sesión.", en: "No statistics for this session yet." },
  chatOnlyInit: { es: "Solo chat en esta carpeta: /init necesita un proyecto.", en: "Chat only in this folder: /init needs a project." },
  closed: { es: "El proyecto se está cerrando.", en: "The project is closing." },
} as const;

const redactorOf = (project: LiveProject): { redact: (text: string) => string } => ({ redact: project.session.redact });
const safe = <T>(project: LiveProject, value: T): T => redactValue(value, redactorOf(project));
const noQuery = (context: RouteContext): void => { requireValid(stateQuerySchema, Object.fromEntries(context.url.searchParams)); };
const noBody = (context: RouteContext): void => { requireValid(emptyBodySchema, context.body); };

function resumeWire(outcome: ResumeOutcome): ResumeWire {
  if (outcome.status === "resumed") return { status: "resumed", id: outcome.id };
  return outcome.status === "none" ? { status: "none" } : { status: "refused", code: outcome.code };
}

async function setMode(context: RouteContext): Promise<void> {
  const { mode } = requireValid(modeBodySchema, context.body);
  const project = await visitProject(context);
  if(isParallelRoot(project.root))throw new PlaneError(409,"refused",COPY.parallel);
  project.touch();
  sendOk<ActionResultWire>(context.res, await project.session.service.setMode(mode, webClient(context)));
}

async function cycleMode(context: RouteContext): Promise<void> {
  noBody(context);
  const project = await visitProject(context);
  if(isParallelRoot(project.root))throw new PlaneError(409,"refused",COPY.parallel);
  project.touch();
  const service = project.session.service;
  const result = service.cycleMode(webClient(context));
  const mode = service.snapshot()?.mode;
  sendOk<ModeCycleWire>(context.res, { result, ...(mode !== undefined ? { mode } : {}) });
}

async function newSession(context: RouteContext): Promise<void> {
  noBody(context);
  const project = await visitProject(context);
  project.touch();
  sendOk<ActionResultWire>(context.res, await project.session.newSession());
}

async function sessions(context: RouteContext): Promise<void> {
  noQuery(context);
  // A stale sidebar refresh may race an explicit park while opening three copies.
  // Listing is passive. Never wake the original and evict a copy validating its client.
  const project = liveProject(context);
  const listed = await project.session.service.sessions();
  const live=project.session.sessionId();
  const current=project.session.activeWork?.();
  // Only short, typed activity facts belong in the project tree. Keep file names,
  // tool parameters, grant IDs and results in their own conversation.
  const items:SessionSummaryWire[]=[];
  for(const item of listed){
    const board=live===item.id&&current?current:items.length<32||item.id===live?await previousWork(project.root,item.id):undefined;
    const activity=board?{owner:board.owner,state:board.state,model:board.model,at:board.at,files:board.files}:undefined;
    items.push(safe(project,{id:item.id,createdAt:item.createdAt,updatedAt:item.updatedAt,firstPrompt:item.firstPrompt,requests:item.requests,...(activity?{activity}:{})}));
  }
  sendOk<readonly SessionSummaryWire[]>(context.res,items);
}

async function resume(context: RouteContext): Promise<void> {
  const { sessionId } = requireValid(resumeBodySchema, context.body);
  const project = await visitProject(context);
  project.touch();
  sendOk<ResumeWire>(context.res, resumeWire(await project.session.resume(sessionId)));
}

async function continueLatest(context: RouteContext): Promise<void> {
  noBody(context);
  const project = await visitProject(context);
  project.touch();
  sendOk<ResumeWire>(context.res, resumeWire(await project.session.continueLatest()));
}

async function compact(context: RouteContext): Promise<void> {
  noBody(context);
  const project = await visitProject(context);
  project.touch();
  sendOk<CompactWire>(context.res, await project.session.service.compact());
}

/** `/init` (P15): the same input as typing it, so it queues behind a running turn. */
async function init(context: RouteContext): Promise<void> {
  noBody(context);
  const project = await visitProject(context);
  if (project.chatOnly) throw new PlaneError(409, "refused", COPY.chatOnlyInit);
  project.touch();
  const accepted = project.session.service.input("/init", webClient(context));
  if (accepted.status === "refused") throw new PlaneError(409, "refused", COPY.closed);
  const wire: InputAcceptedWire = accepted.status === "started" ? { accepted: "run" } : { accepted: "queued", position: accepted.position };
  sendEnvelope(context.res, 202, { ok: true, data: wire });
}

async function context_(context: RouteContext): Promise<void> {
  noQuery(context);
  const project = await visitProject(context);
  sendOk<ContextWire>(context.res, project.session.service.context());
}

async function changes(context: RouteContext): Promise<void> {
  noQuery(context);
  const project = await visitProject(context);
  sendOk<readonly ChangedFileWire[]>(context.res, [...project.session.service.changedFiles().map((file) => safe(project, file)),...savedEntries(project)]);
}

async function diff(context: RouteContext): Promise<void> {
  const { index, current } = requireValid(diffBodySchema, context.body);
  const project = await visitProject(context);
  if(current!==undefined){
    const text=await savedText(project,index,current);
    if(text===undefined)throw new PlaneError(400,"invalid",COPY.noDiff,["index"]);
    return sendOk(context.res,{current:true,text});
  }
  const found = project.session.service.diffAt(index);
  if (found === undefined) throw new PlaneError(400, "invalid", COPY.noDiff, ["index"]);
  sendOk<FileDiffWire>(context.res, safe(project, found));
}

async function undoPlan(context: RouteContext): Promise<void> {
  noQuery(context);
  const project = await visitProject(context);
  const view = await project.session.service.undoPlan();
  const wire: UndoPlanWire = view.status === "plan" ? safe(project, view.plan) : { unavailable: view.reason };
  sendOk<UndoPlanWire>(context.res, wire);
}

async function undo(context: RouteContext): Promise<void> {
  const { turnId } = requireValid(undoBodySchema, context.body);
  const project = await visitProject(context);
  project.touch();
  sendOk<ActionResultWire>(context.res, await project.session.service.undo(turnId));
}

async function output(context: RouteContext): Promise<void> {
  noQuery(context);
  const project = await visitProject(context);
  const text = project.session.service.output();
  sendOk<{ readonly text: string | null }>(context.res, { text: text === undefined ? null : project.session.redact(text) });
}

async function grants(context: RouteContext): Promise<void> {
  noQuery(context);
  const project = await visitProject(context);
  sendOk<readonly string[]>(context.res, project.session.service.grants().map((grant) => project.session.redact(grant)));
}

async function revokeGrant(context: RouteContext): Promise<void> {
  const { command } = requireValid(grantRevokeBodySchema, context.body);
  const project = await visitProject(context);
  project.touch();
  sendOk<{ readonly revoked: boolean }>(context.res, { revoked: project.session.service.revokeGrant(command) });
}

async function thoughts(context: RouteContext): Promise<void> {
  const { n } = requireValid(thoughtQuerySchema, Object.fromEntries(context.url.searchParams));
  const project = await visitProject(context);
  const service = project.session.service;
  const thought = service.thoughts(n === undefined ? 1 : Number(n));
  // S6-R1-12: no thought yet is an answer (200 null); only an `n` past the last one is 404.
  if (thought === undefined && service.thoughts(1) === undefined) return sendOk<ThoughtAnswerWire>(context.res, { thought: null, total: 0 });
  if (thought === undefined) throw new PlaneError(404, "not-found", COPY.noThoughts);
  sendOk<ThoughtAnswerWire>(context.res, { ...thought, text: project.session.redact(thought.text) });
}

async function stats(context: RouteContext): Promise<void> {
  noQuery(context);
  const project = await visitProject(context);
  const snapshot = project.session.service.stats();
  if (snapshot === undefined) throw new PlaneError(404, "not-found", COPY.noStats);
  sendOk(context.res, safe(project, snapshot));
}

async function security(context: RouteContext): Promise<void> {
  noQuery(context);
  const project = await visitProject(context);
  sendOk<SecurityWire>(context.res, safe(project, project.session.service.security()));
}

async function history(context: RouteContext): Promise<void> {
  noQuery(context);
  const project = await visitProject(context);
  const entries = await project.session.service.inputHistory();
  sendOk<readonly string[]>(context.res, entries.map((entry) => project.session.redact(entry)));
}

const small = { bodyLimit: WEB_SMALL_BODY_BYTES } as const;

export const SESSION_TOOL_ROUTES: readonly RouteSpec[] = [
  { method: "PUT", path: projectPath("mode"), access: "session", ...small, handle: setMode },
  { method: "POST", path: projectPath("mode/cycle"), access: "session", ...small, handle: cycleMode },
  { method: "POST", path: projectPath("new"), access: "session", ...small, handle: newSession },
  { method: "GET", path: projectPath("sessions"), access: "session", handle: sessions },
  { method: "POST", path: projectPath("resume"), access: "session", ...small, handle: resume },
  { method: "POST", path: projectPath("continue"), access: "session", ...small, handle: continueLatest },
  { method: "POST", path: projectPath("compact"), access: "session", ...small, handle: compact },
  { method: "POST", path: projectPath("init"), access: "session", ...small, handle: init },
  { method: "GET", path: projectPath("context"), access: "session", handle: context_ },
  { method: "GET", path: projectPath("changes"), access: "session", handle: changes },
  { method: "POST", path: projectPath("changes/diff"), access: "session", ...small, handle: diff },
  { method: "GET", path: projectPath("undo"), access: "session", handle: undoPlan },
  { method: "POST", path: projectPath("undo"), access: "session", ...small, handle: undo },
  { method: "GET", path: projectPath("output"), access: "session", handle: output },
  { method: "GET", path: projectPath("grants"), access: "session", handle: grants },
  { method: "DELETE", path: projectPath("grants"), access: "session", handle: revokeGrant },
  { method: "GET", path: projectPath("thoughts"), access: "session", handle: thoughts },
  { method: "GET", path: projectPath("stats"), access: "session", handle: stats },
  { method: "GET", path: projectPath("security"), access: "session", handle: security },
  // GET loops is S7's (agent-settings.ts LOOPS_ROUTES): it reads the saved switch, which a live session only
  // takes after its D21 restart (§13 join).
  { method: "GET", path: projectPath("history"), access: "session", handle: history },
];
