/**
 * One project's session (web spec §2.4 core loop, §2.7, §2.8): `/state` (snapshot, the newest transcript
 * page, the running turn's start seq, pending prompts and the queue, all redacted), the event stream
 * (replay after `x-fv-last-event`, a `reset` when the seq is gone; prompt frames as PromptWire, F17),
 * older transcript pages, input (202 run or queued), the queue, abort, and the read-only view of a stored
 * session (F14: it resumes nothing and keeps the live session's grants).
 *
 * S6: text, `!command` and `/slash` alike go to the service; input-guard.ts limits input to 5 a second and
 * refuses a `!` in chat-only or with `app.webShell` off (409), writing an audit line either way.
 */
import type { z } from "zod";
import { grantNative, hasNativeGrant, isNativeMode } from "../../direct/project-permissions.js";
import { accountModels, selectedModel } from "../../direct/project-models.js";
import { account } from "../../direct/client.js";
import { sessionIdSchema, type SessionStore } from "../../agent/session-store.js";
import type { SeqEvent } from "../../agent/service/service-event.js";
import { transcriptFromHistory } from "../../agent/service/transcript.js";
import { redactValue } from "../../agent/service/event-redact.js";
import { createSessionStore } from "../../agent/session-store.js";
import { revealInvisible } from "../../lib/sanitize.js";
import type { LiveProject } from "../live-project.js";
import { PlaneError, requireValid, sendEnvelope, sendOk, WEB_SMALL_BODY_BYTES } from "../pipeline.js";
import type { InputAcceptedWire, ProjectState, StatusWire, QueuedItemWire, TranscriptItemWire, TranscriptPage, WelcomeWire, WireFrame } from "../protocol.js";
import { steerBodySchema,abortBodySchema,agentAccessSchema, agentModelsSchema, inputBodySchema, optionalTranscriptQuerySchema, projectPath, stateQuerySchema, transcriptQuerySchema } from "../schemas.js";
import { projectTranscriptWire, promptWire, statusWire, transcriptWire, withNoticeText } from "../wire.js";
import { holdSubmission, duringAccountLookup } from "../project/parallel-lifecycle.js";
import { isParallelRoot, guardParallelInput } from "../project/parallel-guard.js";
import { previousWork } from "../../direct/work-store.js";
import { IMAGE_BODY_LIMIT } from "../../direct/input-images.js";
import { acpCatalog } from "../../direct/acp-session.js";
import { attachExtras,readRichInput,unsupportedImages,type RichInput } from "./rich-input.js";
import { acpAction, acpPlan } from "./acp.js";
import { perMessage } from "./addons.js";
import { lastEventOf } from "./events.js";
import { guardInput } from "./input-guard.js";
import { afterAcceptance } from "./drafts.js";
import { liveProject, pidOfRoute, viaHub, visitProject, webClient } from "./project-access.js";
import type { RouteContext, RouteSpec } from "./types.js";

/** §2.4: the first page is the newest 200 items; older pages hold 200 each. */
export const TRANSCRIPT_PAGE = 200;

const COPY = {
  closed: { es: "El proyecto se está cerrando.", en: "The project is closing." },
  noSession: { es: "No encuentro esa conversación en este proyecto.", en: "That conversation is not in this project." },
  noItem: { es: "Ese mensaje ya no está en la cola.", en: "That message is no longer queued." },
} as const;

function page(items: readonly TranscriptItemWire[], before?: number): TranscriptPage {
  const end = before === undefined ? items.length : Math.min(before, items.length);
  const start = Math.max(0, end - TRANSCRIPT_PAGE);
  return { items: items.slice(start, end), ...(start > 0 ? { before: String(start) } : {}) };
}

const redactorOf = (project: LiveProject): { redact: (text: string) => string } => ({ redact: project.session.redact });

function queueOf(project: LiveProject): readonly QueuedItemWire[] {
  return project.session.service.queuedItems().map((item) => ({
    id: item.id, text: project.session.redact(item.text), ...(project.session.steering?.()?.eligible(item.id)?{steerable:true as const}:{})
  }));
}

/** A service frame as it leaves the process: a prompt's diff is cut (F17); the rest was redacted by the log. */
function wireFrame(frame: SeqEvent, project: LiveProject): WireFrame {
  if (frame.e.type === "status") return { ...frame, e: { type: "status", status: statusWire(frame.e.status, project.session.noModelToRun()) } };
  if (frame.e.type==="queue") {
    const active=project.session.steering?.();
    if(active)return {...frame,e:{type:"queue",items:frame.e.items.map(row=>active.eligible(row.id)?{...row,steerable:true}:row)}};
  }
  if (frame.e.type !== "prompt-open") return withNoticeText(frame) as WireFrame;
  return { ...frame, e: { type: "prompt-open", prompt: promptWire(frame.e.prompt, redactorOf(project)) } } as WireFrame;
}

/** Transcript items the page draws as a conversation: with any of them the welcome card stays hidden (page.ts renderEmpty). */
const SAID: ReadonlySet<string> = new Set(["user", "assistant", "handoff"]);

/** The page shows the welcome card: not chat-only, and nothing said yet (notices alone keep it). */
function welcomeShown(project: LiveProject, items: readonly TranscriptItemWire[]): boolean {
  return !project.chatOnly && !items.some((item) => SAID.has(item.kind));
}

/** The welcome as sent: the once-only team line only on a card the page will show. */
function welcomeOf(project: LiveProject, items: readonly TranscriptItemWire[]): WelcomeWire | undefined {
  // SC-9 (S5-R2-06): the folder is spelled before the redaction below strips bidi controls.
  const welcome = project.session.welcome(revealInvisible(project.displayPath));
  if (welcome?.teamKept !== true || welcomeShown(project, items)) return welcome;
  return Object.fromEntries(Object.entries(welcome).filter(([key]) => key !== "teamKept")) as unknown as WelcomeWire;
}

export function projectState(project: LiveProject): ProjectState {
  const service = project.session.service;
  const position = service.stream();
  const first = page(projectTranscriptWire(project.session.transcript()));
  const snapshot = service.snapshot();
  const sessionId = project.session.sessionId();
  const welcome = welcomeOf(project, first.items);
  return {
    pid: project.pid,
    name: project.chatOnly ? "Solo chat" : project.root.split(/[\\/]/u).filter(Boolean).at(-1) ?? project.root,
    displayPath: project.displayPath,
    chatOnly: project.chatOnly,
    ...(snapshot !== undefined ? { snapshot: redactValue<StatusWire>(statusWire(snapshot, project.session.noModelToRun()), redactorOf(project)) } : {}),
    session: { ...(sessionId !== undefined ? { id: sessionId } : {}), resumed: project.session.resumed(),
      ...(sessionId && project.draftFrom?.successor===sessionId && !first.items.length && !project.session.resumed()?{draftFrom:project.draftFrom.id}:{}) },
    transcript: first.items,
    ...(first.before !== undefined ? { transcriptBefore: first.before } : {}),
    ...(position.turnStartSeq !== undefined ? { turn: { active: true as const, startSeq: position.turnStartSeq } } : {}),
    pending: service.pending().map((prompt) => promptWire(prompt, redactorOf(project))),
    queue: queueOf(project),
    ...(welcome !== undefined ? { welcome: redactValue(welcome, redactorOf(project)) } : {}),
    lastSeq: position.lastSeq,
  };
}

/**
 * "Your model team stays on" is owed once (FR-i, as the TUI's welcome): the welcome that carries it clears
 * app.json's flag, and every live project re-reads app.json, so whichever client shows it first is the only one.
 */
async function teamNoticeSent(context: RouteContext, project: LiveProject): Promise<void> {
  await project.session.saveState((saved) => ({ ...saved, modelTeamNotice: undefined }));
  await Promise.all(context.services.hub.liveProjects().filter((other) => other !== project).map((other) => other.session.reloadState()));
}

async function state(context: RouteContext): Promise<void> {
  requireValid(stateQuerySchema, Object.fromEntries(context.url.searchParams));
  const project = await visitProject(context);
  project.touch();
  const sent = projectState(project);
  // An app.json that cannot be written must not fail the page: the flag then stays, so the line is said again later (FFW-RR-3).
  if (sent.welcome?.teamKept === true) await teamNoticeSent(context, project).catch(() => undefined);
  const work=sent.chatOnly?undefined:sent.turn?project.session.activeWork?.():sent.transcript.length?await previousWork(project.root,sent.session.id):undefined;
  sendOk<ProjectState>(context.res,work?{...sent,work:redactValue(work, redactorOf(project))}:sent);
}

async function events(context: RouteContext): Promise<void> {
  const after = lastEventOf(context);
  const project = liveProject(context);
  let stop: () => void = () => undefined;
  const stream = context.services.sse.open(context.res, project.pid, context.session?.key ?? "", () => stop());
  stop = project.watch((frame) => stream.send(wireFrame(frame, project)), after);
  if (stream.closed()) stop();
  void project.ended().then(() => stream.close());
}

async function transcript(context: RouteContext): Promise<void> {
  const { before } = requireValid(transcriptQuerySchema, Object.fromEntries(context.url.searchParams));
  const project = await visitProject(context);
  sendOk<TranscriptPage>(context.res, page(projectTranscriptWire(project.session.transcript()), Number(before)));
}

const refusedAccess = (): PlaneError => new PlaneError(409, "refused", {
  es: "Revisa Permisos en la conversación actual. Los modos nativos requieren herramientas locales activas y un proyecto fuera del entorno aislado.",
  en: "Review Permissions in this conversation. Native modes require local tools and a project outside the sandbox.",
});

// Authorization is separate from task text and bound to this live project, session and agent.
async function grantAccess(context: RouteContext): Promise<void> {
  const { agent, permission, sessionId } = requireValid(agentAccessSchema, context.body);
  const project = await visitProject(context);
  const owner = context.session?.key;
  if (isParallelRoot(project.root) || !owner || !isNativeMode(permission) || project.chatOnly || !(await context.services.features()).webShell
    || !context.services.auth.hasLiveSession(owner) || context.services.hub.live(project.pid) !== project
    || project.session.sessionId() !== sessionId || project.session.service.sandbox.current() !== undefined) throw refusedAccess();
  sendOk(context.res, { grant: grantNative(project, owner, sessionId, agent, permission) });
}

async function modelList(context: RouteContext): Promise<void> {
  const { agent } = requireValid(agentModelsSchema, context.body);
  const project = await visitProject(context);
  const { services, session } = context;
  if (!session || project.chatOnly || !(await services.features()).webShell || !services.auth.hasLiveSession(session.key)
    || services.hub.live(project.pid) !== project) throw refusedAccess();
  const models = await accountModels(project, agent);
  if (!services.auth.hasLiveSession(session.key) || services.hub.live(project.pid) !== project) throw refusedAccess();
  if (!models.length) throw new PlaneError(409, "refused", {
    es: "No se pudo leer la lista de modelos. Comprueba Mis cuentas y que el programa esté actualizado.",
    en: "Couldn't load the list of models. Check My accounts and update the local client.",
  });
  sendOk(context.res, { models });
}

async function input(context: RouteContext,rich?:RichInput): Promise<void> {
  const payload = rich?.submission??requireValid(inputBodySchema, context.body);
  const project = await visitProject(context);
  const release = isParallelRoot(project.root) ? holdSubmission(project.session) : undefined;
  try {
    await submit(context, project, payload,rich);
  } finally {
    release?.();
  }
}

async function submit(context: RouteContext, project: LiveProject, payload: z.output<typeof inputBodySchema>,rich?:RichInput): Promise<void> {
  const { text, clientMsgId, agent, permission, grant, model, skill, mcp, acp, sessionId } = payload;
  const before=project.session.sessionId();
  const copy=isParallelRoot(project.root);
  const sameChat=()=> {
    if(context.services.hub.live(project.pid)!==project || (sessionId!==undefined&&sessionId!==before) || project.session.sessionId()!==before)
      throw new PlaneError(409,"refused",copy?{
        es:"La copia dejó de estar activa antes del envío. Ábrela y revisa el borrador antes de volver a enviar.",
        en:"This copy was no longer active when sending. Open the copy and check the draft before sending again.",
      }:{es:"La conversación cambió antes del envío. Vuelve a abrirla y revisa la tarea.",en:"The conversation changed before sending. Reopen it and review the task."});
  };
  sameChat();
  guardParallelInput(project.root,{text,permission,acp,mcp,model});
  await guardInput(context, project, text, agent !== undefined || acp !== undefined);
  const by = webClient(context);
  const mode = permission ?? project.session.service.snapshot()?.mode;
  const additions=await perMessage(context, project, text, {skill,mcp}, !!acp || (!!permission && isNativeMode(permission)), mode === "plan");
  sameChat();
  const extras=attachExtras(context,project,additions,rich);
  const images=rich?.images;
  const ensureSlot=()=>{
    if(images&&(project.session.service.activity()||project.session.service.queuedItems().length))
      throw new PlaneError(409,"refused",{es:"Espera a que termine el turno antes de enviar imágenes. Siguen en el editor.",en:"Wait for the current turn before sending images. They are still in your draft."});
  };
  ensureSlot();
  if (acp) {
    const plan=await acpPlan(context,project,acp);
    if(images){
      const features=await acpCatalog(plan,project.root).catch(()=>undefined);
      if(!features?.images||!await plan.enabled())throw unsupportedImages();
    }
    project.session.noteClientMessage(by, clientMsgId, {acp:{...plan,...(images?{images}:{})}}, extras);
  } else if (agent !== undefined) {
    const { services } = context;
    const owner = context.session?.key;
    const selected = permission ?? (project.session.service.snapshot()?.mode === "plan" ? "plan" : "ask");
    const permitted = (): boolean => !isNativeMode(selected) || (project.session.service.sandbox.current() === undefined
      && hasNativeGrant(project, owner, project.session.sessionId(), agent, selected, grant));
    if (!permitted()) throw refusedAccess();
    const name = agent === "claude" ? "Claude" : "Codex";
    const enabled = async (): Promise<boolean> => owner !== undefined && (await services.features()).webShell
      && services.auth.hasLiveSession(owner) && services.hub.live(project.pid) === project && project.session.sessionId()===before && permitted();
    // A copy can be parked between the account check and the model lookup.
    // A stale project is not a request for elevated access on the original.
    const unavailable=(first=false):never=>{
      sameChat();
      if(copy)throw new PlaneError(409,"refused",{
        es:`No se pudo confirmar el acceso a ${name}. Abre esta copia y revisa la cuenta y el borrador antes de enviar.`,
        en:`Access to ${name} could not be confirmed. Open this copy and check the account and draft before sending.`,
      });
      if(first)throw new PlaneError(403, "forbidden", {
        es: "Activa las herramientas locales en Ajustes para usar tu cuenta.", en: "Enable local tools in Settings to use your account.",
      });
      throw refusedAccess();
    };
    if (!await enabled()) unavailable(true);
    const readAccount=()=>account(agent,project.root);
    const connection=copy?await duringAccountLookup(project,services.hub.refreshProjects,readAccount):await readAccount();
    if(!await enabled())unavailable();
    if(connection!=="ready"){
      const reason=connection==="signed-out"?{
        es:`Conecta ${name} en Mis cuentas. Revisa el borrador antes de enviar.`,
        en:`Connect ${name} in My accounts. Review the draft before sending.`,
      }:connection==="missing"?{
        es:`Instala el cliente de ${name} desde Mis cuentas. La tarea no se ha enviado.`,
        en:`Install ${name} from My accounts. The task was not sent.`,
      }:connection==="api"?{
        es:`${name} usa una clave de API. Para usar tu plan, elige el acceso con cuenta en el cliente oficial. Sin enviar.`,
        en:`${name} is using an API key. Sign in with an account in the official client to use your plan. Not sent.`,
      }:{
        es:`No se pudo confirmar la sesión de ${name}. Compruébala en Mis cuentas antes de enviar.`,
        en:`Could not verify the ${name} session. Check My accounts before sending.`,
      };
      throw new PlaneError(409,"refused",reason);
    }
    const models=model||images?await accountModels(project,agent):[];
    const matches=!model||selectedModel(models, model, selected === "claude-auto");
    const chosen=typeof matches==="object"?matches:models.find(m=>m.recommended);
    if(images&&chosen?.images===false)throw unsupportedImages();
    if (!await enabled()) unavailable();
    if (!matches) {
      throw new PlaneError(409, "refused", copy ? {
        es:`Ese modelo de ${name} no está disponible en esta copia. Abre el chat y revisa el modelo antes de enviar.`,
        en:`That ${name} model is unavailable for this copy. Open the chat and check the model before sending.`,
      } : {
        es: `Comprueba el modelo, el razonamiento y los permisos de ${name}. Revisa el borrador antes de enviar.`,
        en: `Check ${name}'s model, reasoning level and permissions. Review the draft before sending.`,
      });
    }
    project.session.noteClientMessage(by, clientMsgId, { who: agent, permission: selected, enabled, ...(images?{images}:{}), ...(model ? { model } : {}) }, extras);
  } else project.session.noteClientMessage(by, clientMsgId, undefined, extras);
  project.touch();
  sameChat();
  ensureSlot();
  const accepted = project.session.service.input(text, by);
  if (accepted.status === "refused") throw new PlaneError(409, "refused", COPY.closed);
  const pendingErase=await afterAcceptance(context,project,before,text,payload.assignmentDraft);
  const wire: InputAcceptedWire = accepted.status === "started" ? { accepted: "run" } : { accepted: "queued", position: accepted.position };
  sendEnvelope(context.res, 202, { ok: true, data: pendingErase?{...wire,draftPending:true}:wire });
}

async function steer(context:RouteContext):Promise<void>{
  const payload=requireValid(steerBodySchema,context.body);
  const project=liveProject(context);
  const active=project.session.steering?.();
  const unavailable=()=>new PlaneError(409,"refused",{
    es:"Grok ya no admite cambios en esta tarea. Revisa el chat y la cola antes de volver a enviar.",
    en:"Grok can no longer take updates on this task. Check the chat and queue before sending again.",
  });
  if(!active || project.session.sessionId()!==payload.sessionId || project.chatOnly || isParallelRoot(project.root))throw unavailable();
  await guardInput(context,project,payload.text??"update",true);
  if(project.session.steering?.()!==active || context.services.hub.live(project.pid)!==project)throw unavailable();
  const delivery=await active.submit(webClient(context),payload);
  if(delivery==="stale")throw unavailable();
  project.touch();
  const {text}=payload;
  const pending=text && (delivery==="sent"||delivery==="received")
    ? await afterAcceptance(context,project,payload.sessionId,text) : false;
  sendOk(context.res,{delivery,...(pending?{draftPending:true}:{})});
}

async function queue(context: RouteContext): Promise<void> {
  sendOk<readonly QueuedItemWire[]>(context.res, queueOf(await visitProject(context)));
}

async function removeQueued(context: RouteContext): Promise<void> {
  const project = await visitProject(context);
  if (!project.session.service.removeQueued(context.params[1] ?? "")) throw new PlaneError(404, "not-found", COPY.noItem);
  sendOk(context.res, { removed: true });
}

async function abort(context: RouteContext): Promise<void> {
  const project = liveProject(context);
  const {sessionId,at}=requireValid(abortBodySchema,context.body??{});
  if((sessionId&&sessionId!==project.session.sessionId())||(at!==undefined&&at!==project.session.activeWork?.()?.at))throw new PlaneError(409,"refused",{
    es:"La tarea cambió. Abre su chat antes de intentar detenerla de nuevo.",
    en:"The task changed. Open its chat before trying to stop it again.",
  });
  const running = project.session.service.activity() !== undefined;
  project.session.service.abort();
  sendOk(context.res, { aborted: running });
}

/** F14: a stored session of this project, read from its file; the live session is not touched. */
async function readOnlySession(context: RouteContext): Promise<void> {
  const parsed = sessionIdSchema.safeParse(context.params[1]);
  const query = requireValid(optionalTranscriptQuerySchema, Object.fromEntries(context.url.searchParams));
  const root = await viaHub(() => context.services.hub.rootOf(pidOfRoute(context)));
  if (!parsed.success || root === undefined) throw new PlaneError(404, "not-found", COPY.noSession);
  const live = context.services.hub.live(pidOfRoute(context));
  const store: SessionStore = live?.session.store() ?? createSessionStore({ redactor: { redact: context.services.redact } });
  const listed = await store.list(root);
  if (!listed.some((summary) => summary.id === parsed.data)) throw new PlaneError(404, "not-found", COPY.noSession);
  const loaded = await store.load(parsed.data);
  if (!loaded.ok) throw new PlaneError(404, "not-found", COPY.noSession);
  const redactor = { redact: (text: string) => context.services.redact(live?.session.redact(text) ?? text) };
  const items = transcriptWire(transcriptFromHistory(loaded.session.entries, redactor));
  sendOk<TranscriptPage>(context.res, page(items, query.before === undefined ? undefined : Number(query.before)));
}

export const SESSION_ROUTES: readonly RouteSpec[] = [
  { method: "GET", path: projectPath("state"), access: "session", handle: state },
  { method: "GET", path: projectPath("events"), access: "session", handle: events },
  { method: "GET", path: projectPath("transcript"), access: "session", handle: transcript },
  { method: "POST", path: projectPath("acp"), access: "session", bodyLimit: WEB_SMALL_BODY_BYTES, handle: acpAction },
  { method: "POST", path: projectPath("agent-models"), access: "session", bodyLimit: WEB_SMALL_BODY_BYTES, handle: modelList },
  { method: "POST", path: projectPath("agent-access"), access: "session", bodyLimit: WEB_SMALL_BODY_BYTES, handle: grantAccess },
  { method: "POST", path: projectPath("input"), access: "session", handle: context=>input(context) },
  { method: "POST", path: projectPath("steer"), access:"session",bodyLimit:65536,handle:steer },
  { method: "POST", path: projectPath("input-rich"), access: "session", bodyLimit:IMAGE_BODY_LIMIT, handle: context=>input(context,readRichInput(context.body)) },
  { method: "GET", path: projectPath("queue"), access: "session", handle: queue },
  { method: "DELETE", path: projectPath("queue/([A-Za-z0-9_-]{22})"), access: "session", bodyLimit: WEB_SMALL_BODY_BYTES, handle: removeQueued },
  { method: "POST", path: projectPath("abort"), access: "session", bodyLimit: WEB_SMALL_BODY_BYTES, handle: abort },
  { method: "GET", path: projectPath("sessions/([A-Za-z0-9_-]{1,64})"), access: "session", handle: readOnlySession },
];
