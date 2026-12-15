/**
 * The sessions sidebar (web spec §5.2, §11 S6 "sessions sidebar", P16, P17; S6-R1-01), in the Codex and
 * Claude desktop style: each project row has "Nueva conversación" and a fold button, and lists its
 * conversations under it (`GET /sessions`, newest first, the shown one marked). A click resumes one in one
 * click (`POST /resume`, then the project shows it); the conversation already on screen is never resumed
 * again (that drops its grants). A modified click or middle click follows the link: a read-only view (F14).
 *
 * Lists are fetched only for open projects: a parked project would wake up and park another, so it keeps
 * the list it had. Refusals (a task running) show under the project, where the user clicked.
 */
import { planeGet, planePost } from "../api.js";
import { byId, el, iconSpan } from "../dom.js";
import { lang, t } from "../i18n.js";
import type { ProjectSummary, SessionSummaryWire } from "../../src/web/protocol.js";
import { family, copyInfo } from "./parallel-data.js";
import { glyph, stateLamp, shortModel, clockMark } from "./thread-identity.js";
import { owner, states } from "./work-model.js";
import { closeDrawer } from "../views/shell.js";
import { sessionRefusalKey } from "./session-refusal.js";
import { relativeWhen, sideRowName, sideRowSpoken, sideSessionList, type SideSessionRow } from "./side-sessions-model.js";
import { isRecord, str } from "./wire-check.js";
import { actionResultOf, resumeOf, sessionsOf } from "./wire-tools.js";

interface Loaded {
  readonly sessions?: readonly SessionSummaryWire[];
  readonly failed?: boolean;
}

/** Per project: its last list, whether the user folded or unfolded it, "Ver todas", and a refusal note. */
const lists = new Map<string, Loaded>();
const folded = new Map<string, boolean>();
const showAll = new Set<string>();
const notes = new Map<string, string>();
/** The hub's last list, by pid. */
let known = new Map<string, ProjectSummary>();
const inFlight = new Set<string>();
const again = new Set<string>();
let shown: { readonly pid: string; readonly sessionId?: string } | undefined;
let rerender: () => void = () => undefined;

const api = (pid: string, path: string): string => `/app/api/projects/${pid}/${path}`;

/** Search only already-loaded summaries, including folded threads. A search never resumes a session. */
export function sessionMatches(pid:string):readonly SessionSummaryWire[] {
  return lists.get(pid)?.sessions??[];
}

/** A project whose conversations can be listed (stored ones; chat-only keeps none). */
const listable = (project: ProjectSummary): boolean => !project.chatOnly && project.heldBy === undefined;
const fetchable = (project: ProjectSummary): boolean => listable(project) && project.live === "open";

function isOpen(project: ProjectSummary): boolean {
  return folded.get(project.pid) === false || (folded.get(project.pid) === undefined && (project.pid===shown?.pid || project.live==="open" || !!shown && project.pid===copyInfo(shown.pid)?.parentPid || family(project.pid).length>0));
}

async function load(pid: string): Promise<void> {
  if (inFlight.has(pid)) {
    again.add(pid);
    return;
  }
  inFlight.add(pid);
  try {
    do {
      again.delete(pid);
      if(known.get(pid)?.live!=="open")break;
      const result = await planeGet(api(pid, "sessions"), sessionsOf);
      if(known.get(pid)?.live!=="open"||!result.ok&&result.status===404)break;
      lists.set(pid, result.ok ? { sessions: result.data } : { ...lists.get(pid), failed: true });
    } while (again.has(pid));
  } finally {
    inFlight.delete(pid);
  }
  rerender();
}

/** The hub list changed (a turn started or ended, a project opened or closed): unfolded lists are read again. */
export function refreshSideSessions(projects: readonly ProjectSummary[]): void {
  known = new Map(projects.map((project) => [project.pid, project]));
  for (const pid of [...lists.keys()]) if (known.get(pid)?.live === "closed" || !known.has(pid)) lists.delete(pid);
  for (const project of projects) if (fetchable(project) && isOpen(project)) void load(project.pid);
}

/** Reads `pid`'s list if it is open and unfolded (never wakes a parked project). */
function loadIfOpen(pid: string): void {
  const project = known.get(pid);
  if (project !== undefined && fetchable(project) && isOpen(project)) void load(pid);
}

/** The project page shows `sessionId` of `pid` (live or read-only); undefined when no project is shown. */
export function markShownSession(pid: string | undefined, sessionId: string | undefined): void {
  const next = pid === undefined ? undefined : { pid, ...(sessionId !== undefined ? { sessionId } : {}) };
  if (shown?.pid === next?.pid && shown?.sessionId === next?.sessionId) return;
  const changedProject = shown?.pid !== next?.pid;
  shown = next;
  if (pid !== undefined && (changedProject || sessionId !== undefined)) {
    notes.delete(pid);
    loadIfOpen(pid);
  }
  rerender();
}

/** After a pick: the project shows (a hash change moves focus), or, already shown, the composer takes focus. */
function showProject(pid: string): void {
  const target = `#/p/${pid}`;
  if (window.location.hash !== target) {
    window.location.hash = target;
    return;
  }
  closeDrawer(false);
  document.getElementById("proj-prompt")?.focus();
}

function refused(pid: string, code: string | undefined): void {
  notes.set(pid, t(sessionRefusalKey(code)));
  rerender();
  // A conversation that no longer exists leaves the list at once (S6-R3-06).
  if (code === "not-found") void load(pid);
}

/** The project's current conversation, from `/state` (a project not on screen). */
async function currentOf(pid: string): Promise<string | undefined> {
  const result = await planeGet(api(pid, "state"), (data) => (isRecord(data) && isRecord(data.session) ? { id: str(data.session.id) } : undefined));
  return result.ok ? result.data.id : undefined;
}

async function resume(pid: string, sessionId: string): Promise<void> {
  notes.delete(pid);
  const current = shown?.pid === pid && shown.sessionId !== undefined && window.location.hash === `#/p/${pid}` ? shown.sessionId : await currentOf(pid);
  if (current === sessionId) return showProject(pid);
  const result = await planePost(api(pid, "resume"), { sessionId }, resumeOf);
  if (result.ok && result.data.status === "resumed") return showProject(pid);
  refused(pid, result.ok && result.data.status === "refused" ? result.data.code : undefined);
}

async function startNew(pid: string): Promise<void> {
  notes.delete(pid);
  const result = await planePost(api(pid, "new"), {}, actionResultOf);
  if (result.ok && result.data.status !== "refused") return showProject(pid);
  refused(pid, result.ok && result.data.status === "refused" ? result.data.code : undefined);
}

function whenText(at: number): string {
  const when = relativeWhen(at, Date.now());
  if (when.kind === "now") return t("sideNow");
  if (when.kind === "date") return new Date(when.at).toLocaleDateString(lang() === "es" ? "es-ES" : "en-GB", { day: "numeric", month: "short" });
  return t(when.unit === "minute" ? "sideMinutes" : when.unit === "hour" ? "sideHours" : "sideDays", { n: when.value });
}

function sessionRow(pid: string, row: SideSessionRow): HTMLElement {
  const project=known.get(pid);
  const isLive=project?.currentSession===row.id;
  const summary=lists.get(pid)?.sessions?.find(s=>s.id===row.id);
  const info=(isLive&&project?.activity)||summary?.activity;
  const label=row.label??t("sessionUntitled");
  const status=isLive&&project?.pendingPrompt?"waiting":isLive&&project?.running?"running":info?.state==="running"?"unconfirmed":info?.state;
  const state=status==="waiting"?(lang()==="es"?"Tu permiso":"Permission"):status?states[status][lang()==="es"?0:1]:"";
  const model=info?shortModel(info):"";
  const extra=[info&&owner[info.owner],model,state].filter(Boolean).join(" · ");
  // The first line is for the task. Provider, state and time stay anchored below it.
  // The name is the row's own text (a2#7): the requests sit between title and time for screen readers only.
  const link = el("a", {
    href: `#/p/${pid}/s/${row.id}`, className: "side-session", title: [sideRowName(row, whenText(row.updatedAt), t),extra].filter(Boolean).join("\n"),"aria-description":extra||undefined, "aria-current": row.current ? "true" : null,
    dataset: { key: `s:${pid}:${row.id}`, session: row.id, state:status??"quiet" },
  }, [
    stateLamp(status,state), glyph(info?.owner),
    el("span", { className: "side-session-title", text: label }),
    el("span", { className: "sr-only", text: sideRowSpoken(row, t) }),
    el("span",{className:"thread-model","aria-hidden":"true",text:[model,state].filter(Boolean).join(" · ")}),
    el("span", { className: "side-session-when",dataset:{when:String(row.updatedAt)}, "aria-hidden":"true",text:clockMark(row.updatedAt,lang()==="es") }),
    el("span",{className:"sr-only",text:whenText(row.updatedAt)}),
  ]);
  link.addEventListener("click", (event) => {
    // A new tab or window (or a middle click) gets the read-only view of the link (F14).
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    void resume(pid, row.id);
  });
  return el("li", null, [link]);
}

function listBody(project: ProjectSummary): HTMLElement[] {
  const loaded = lists.get(project.pid);
  if (loaded?.sessions === undefined) return loaded?.failed === true ? [el("li", { className: "side-hint", text: t("sideFailed") })] : [];
  if (loaded.sessions.length === 0 && family(project.pid).length) return [];
  if (loaded.sessions.length === 0) return [el("li", { className: "side-hint", text: t("sideEmpty") })];
  const all = showAll.has(project.pid);
  const list = sideSessionList(loaded.sessions, shown?.pid === project.pid ? shown.sessionId : undefined, all);
  const more = list.hidden > 0 || all
    ? el("button", { type: "button", className: "side-more", dataset: { key: `m:${project.pid}` }, text: all ? t("sideShowLess") : t("sideShowAll", { n: list.rows.length + list.hidden }) })
    : null;
  more?.addEventListener("click", () => {
    if (all) showAll.delete(project.pid);
    else showAll.add(project.pid);
    rerender();
  });
  return [...list.rows.map((row) => sessionRow(project.pid, row)), ...(more !== null ? [el("li", null, [more])] : [])];
}

function newButton(project: ProjectSummary): HTMLElement | null {
  if (project.heldBy !== undefined || (project.live !== "open" && project.live !== "parked")) return null;
  const label = t("sideNewIn", { name: project.name });
  const button = el("button", { type: "button", className: "icon-btn proj-new", "aria-label": label, title: label, dataset: { key: `n:${project.pid}` } }, [iconSpan("plus")]);
  button.addEventListener("click", () => void startNew(project.pid));
  return button;
}

function toggleButton(project: ProjectSummary, open: boolean): HTMLElement | null {
  if (!listable(project) || (project.live !== "open" && lists.get(project.pid)?.sessions === undefined && !family(project.pid).length)) return null;
  const label = t("sideToggle", { name: project.name });
  const button = el("button", {
    type: "button", className: "icon-btn proj-toggle", "aria-label": label, title: label, "aria-expanded": String(open),
    "aria-controls": `side-sessions-${project.pid}`, dataset: { key: `t:${project.pid}` },
  }, [iconSpan("chevron")]);
  button.addEventListener("click", () => {
    folded.set(project.pid, open);
    if (!open) loadIfOpen(project.pid);
    rerender();
  });
  return button;
}

/** The sidebar item of `project`: its row (`link`, new, fold) and, unfolded, its conversations and a note. */
export function sideProjectItem(project: ProjectSummary, link: HTMLElement): HTMLElement {
  const toggle = toggleButton(project, isOpen(project));
  const open = toggle !== null && isOpen(project);
  const note = notes.get(project.pid);
  return el("li", { className: "proj-item", dataset: { pid: project.pid } }, [
    el("div", { className: "proj-row" }, [link, newButton(project), toggle]),
    open && project.branch ? el("div",{className:"side-branch",title:project.branch},[iconSpan("fork"),el("span",{text:project.branch})]):null,
    open ? el("ul", { className: "side-sessions", id: `side-sessions-${project.pid}` }, listBody(project)) : null,
    note !== undefined ? el("p", { className: "side-note", role: "status", text: note }) : null,
  ]);
}

/** Re-renders the project list keeping keyboard focus on the same control (the list is redrawn whole). */
export function keepingFocus(draw: () => void): void {
  const root = byId("projects", HTMLElement);
  const active = document.activeElement;
  const key = active instanceof HTMLElement && root.contains(active) ? active.dataset.key : undefined;
  draw();
  if (key === undefined) return;
  const next = [...root.querySelectorAll<HTMLElement>("[data-key]")].find((node) => node.dataset.key === key);
  next?.focus({preventScroll:true});
}

export function initSideSessions(draw: () => void): void {
  rerender = draw;
  const refreshTimes=()=>{if(!document.hidden)for(const e of document.querySelectorAll<HTMLElement>(".side-session-when[data-when]"))e.textContent=clockMark(Number(e.dataset.when),lang()==="es");};
  document.addEventListener("visibilitychange",refreshTimes);
  setInterval(refreshTimes,60_000);
}
