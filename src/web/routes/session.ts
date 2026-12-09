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
import { sessionIdSchema, type SessionStore } from "../../agent/session-store.js";
import type { SeqEvent } from "../../agent/service/service-event.js";
import { transcriptFromHistory } from "../../agent/service/transcript.js";
import { redactValue } from "../../agent/service/event-redact.js";
import { createSessionStore } from "../../agent/session-store.js";
import { revealInvisible } from "../../lib/sanitize.js";
import type { LiveProject } from "../live-project.js";
import { PlaneError, requireValid, sendEnvelope, sendOk, WEB_SMALL_BODY_BYTES } from "../pipeline.js";
import type { InputAcceptedWire, ProjectState, StatusWire, QueuedItemWire, TranscriptItemWire, TranscriptPage, WireFrame } from "../protocol.js";
import { inputBodySchema, optionalTranscriptQuerySchema, projectPath, stateQuerySchema, transcriptQuerySchema } from "../schemas.js";
import { projectTranscriptWire, promptWire, statusWire, transcriptWire, withNoticeText } from "../wire.js";
import { lastEventOf } from "./events.js";
import { guardInput } from "./input-guard.js";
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
  return project.session.service.queuedItems().map((item) => ({ id: item.id, text: project.session.redact(item.text) }));
}

/** A service frame as it leaves the process: a prompt's diff is cut (F17); the rest was redacted by the log. */
function wireFrame(frame: SeqEvent, project: LiveProject): WireFrame {
  if (frame.e.type === "status") return { ...frame, e: { type: "status", status: statusWire(frame.e.status) } };
  if (frame.e.type !== "prompt-open") return withNoticeText(frame) as WireFrame;
  return { ...frame, e: { type: "prompt-open", prompt: promptWire(frame.e.prompt, redactorOf(project)) } } as WireFrame;
}

export function projectState(project: LiveProject): ProjectState {
  const service = project.session.service;
  const position = service.stream();
  const first = page(projectTranscriptWire(project.session.transcript()));
  const snapshot = service.snapshot();
  const sessionId = project.session.sessionId();
  // SC-9 (S5-R2-06): the folder is spelled before the redaction below strips bidi controls.
  const welcome = project.session.welcome(revealInvisible(project.displayPath));
  return {
    pid: project.pid,
    name: project.chatOnly ? "Solo chat" : project.root.split(/[\\/]/u).filter(Boolean).at(-1) ?? project.root,
    displayPath: project.displayPath,
    chatOnly: project.chatOnly,
    ...(snapshot !== undefined ? { snapshot: redactValue<StatusWire>(statusWire(snapshot), redactorOf(project)) } : {}),
    session: { ...(sessionId !== undefined ? { id: sessionId } : {}), resumed: project.session.resumed() },
    transcript: first.items,
    ...(first.before !== undefined ? { transcriptBefore: first.before } : {}),
    ...(position.turnStartSeq !== undefined ? { turn: { active: true as const, startSeq: position.turnStartSeq } } : {}),
    pending: service.pending().map((prompt) => promptWire(prompt, redactorOf(project))),
    queue: queueOf(project),
    ...(welcome !== undefined ? { welcome: redactValue(welcome, redactorOf(project)) } : {}),
    lastSeq: position.lastSeq,
  };
}

async function state(context: RouteContext): Promise<void> {
  requireValid(stateQuerySchema, Object.fromEntries(context.url.searchParams));
  const project = await visitProject(context);
  project.touch();
  sendOk<ProjectState>(context.res, projectState(project));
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

async function input(context: RouteContext): Promise<void> {
  const { text, clientMsgId } = requireValid(inputBodySchema, context.body);
  const project = await visitProject(context);
  await guardInput(context, project, text);
  const by = webClient(context);
  project.session.noteClientMessage(by, clientMsgId);
  project.touch();
  const accepted = project.session.service.input(text, by);
  if (accepted.status === "refused") throw new PlaneError(409, "refused", COPY.closed);
  const wire: InputAcceptedWire = accepted.status === "started" ? { accepted: "run" } : { accepted: "queued", position: accepted.position };
  sendEnvelope(context.res, 202, { ok: true, data: wire });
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
  { method: "POST", path: projectPath("input"), access: "session", handle: input },
  { method: "GET", path: projectPath("queue"), access: "session", handle: queue },
  { method: "DELETE", path: projectPath("queue/([A-Za-z0-9_-]{22})"), access: "session", bodyLimit: WEB_SMALL_BODY_BYTES, handle: removeQueued },
  { method: "POST", path: projectPath("abort"), access: "session", bodyLimit: WEB_SMALL_BODY_BYTES, handle: abort },
  { method: "GET", path: projectPath("sessions/([A-Za-z0-9_-]{1,64})"), access: "session", handle: readOnlySession },
];
