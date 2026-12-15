/**
 * The hub stream (web spec §2.7 HostEvent) for the whole page: the project list (sidebar and Recientes),
 * hub cards (the folder gate and other consents, shown at the top of every page), and the outcome of an
 * open this tab asked for. A fresh stream starts with a snapshot whose frames repeat one seq, so frames
 * are not deduplicated by seq here; a `reset` reconnects fresh and takes a new snapshot.
 */
import { byId, el, iconSpan } from "../dom.js";
import { lang,onLangChange, t } from "../i18n.js";
import type { HostEventWire, ProjectSummary, PromptWire, WireFrame } from "../../src/web/protocol.js";
import { createCardHost, type CardHost } from "./cards.js";
import { goToProject, heldText, noteHubAnswer, onHubClaim, ownsHubCard, takeLaunch, takeOutcome } from "./open.js";
import { pageTypingSource } from "./page-typing.js";
import { renderPickerRecents, showPickerNote } from "./picker.js";
import { revealText } from "./reveal.js";
import { initSideSessions, keepingFocus, refreshSideSessions, sideProjectItem } from "./side-sessions.js";
import { copyInfo, displayName, family } from "./parallel-data.js";
import { parallelRows } from "./parallel-tree.js";
import { openStream, type LiveStream } from "./stream.js";
import { heldByOf, isRecord, projectsOf, promptOf, str } from "./wire-check.js";

let projects: readonly ProjectSummary[] = [];
let pending: readonly PromptWire[] = [];
let lastSeq: number | undefined;
let stream: LiveStream | undefined;
let cards: CardHost | undefined;
let currentPid: string | undefined;
/** The folder gate's cards (§5.5). Other hub consents (S4's token rotation) stay in the page that asked. */
const HUB_CARD_KINDS = new Set(["consent/trust-folder", "consent/home-folder", "consent/refused-folder"]);
const projectListeners = new Set<(list: readonly ProjectSummary[]) => void>();
/** S7 IA local "Descargar": a running `ollama pull` (§8.3). */
const localProgressListeners = new Set<(event: { readonly pct: number; readonly phase: string }) => void>();

function stateOf(project: ProjectSummary): { readonly state: string; readonly label: string } {
  if (project.heldBy !== undefined) return { state: "held", label: t("projHeldBadge") };
  if (project.pendingPrompt) return { state: "waiting", label: t("projWaiting") };
  if (project.running) return { state: "running", label: t("projRunning") };
  if (project.live === "parked") return { state: "parked", label: t("projParked") };
  return { state: project.live, label: "" };
}

/** Use only the smallest distinct parent suffix. A full path remains available on demand. */
export function folderHint(project:Pick<ProjectSummary,"pid"|"name"|"displayPath">):string{
  if(copyInfo(project.pid))return "";
  const parts=(path:string)=>path.split(/[\\/]/u).filter(Boolean).slice(0,-1);
  const own=parts(project.displayPath);
  const others=projects.filter(p=>p.pid!==project.pid&&!p.chatOnly&&p.name.normalize("NFC")===project.name.normalize("NFC")).map(p=>parts(p.displayPath));
  if(!others.length)return "";
  for(let n=1;n<=Math.min(3,own.length);n++){
    const suffix=own.slice(-n).join("/");
    if(others.every(path=>suffix!==path.slice(-n).join("/")))return revealText(suffix);
  }
  const parent=own.at(-1);
    return (parent?revealText(parent)+" · ":"")+project.pid.slice(0,5);
}

function projectItem(project: ProjectSummary,copies:readonly ProjectSummary[]): HTMLElement {
  const hint=folderHint(project);
  const { state, label } = stateOf(project);
  const link = el("a", { href: `#/p/${project.pid}`, className: "proj-link", dataset: { pid: project.pid, state, key: `p:${project.pid}` }, title: revealText(project.displayPath) }, [
    iconSpan(project.chatOnly?"chat":"folder"),
    el("span", { className: "proj-link-name" },[revealText(displayName(project,lang()==="es")),
      hint?el("small",{className:"proj-parent",text:hint}):null]),
    label !== "" ? el("span", { className: "proj-badge", text: label }) : null,
  ]);
  if (project.pid === currentPid) link.setAttribute("aria-current", "page");
  // Its conversations, "Nueva conversación" and the fold button (S6-R1-01).
  const item=sideProjectItem(project,link);
  if(copies.length && item.querySelector(".proj-toggle")?.getAttribute("aria-expanded")!=="false")item.append(...parallelRows(copies,currentPid));
  return item;
}

export function renderProjects(): void {
  const shown = projects.filter((project) => project.live !== "closed");
  const anyWorking=shown.some(p=>p.running&&!p.pendingPrompt);
  document.getElementById("side")?.toggleAttribute("data-working",anyWorking);
  const ids=new Set(shown.map(p=>p.pid));
  const roots=shown.filter(p=>!ids.has(copyInfo(p.pid)?.parentPid??""));
  keepingFocus(() => byId("projects", HTMLElement).replaceChildren(...roots.map(project=>{
    const lastGroup=family(project.pid)[0]?.group;
    return projectItem(project,projects.filter(p=>{
      const copy=copyInfo(p.pid);
      return copy?.parentPid===project.pid && (p.live!=="closed" || copy.group===lastGroup && p.trusted);
    }));
  })));
  byId("projects-empty", HTMLElement).hidden = shown.length > 0;
  const known=new Set(projects.map(p=>p.pid));
  renderPickerRecents(projects.filter(p=>!known.has(copyInfo(p.pid)?.parentPid??"")).map(p=>({...p,name:displayName(p,lang()==="es")})));
}

function failedText(e: Readonly<Record<string, unknown>>): string | undefined {
  if (e.reason === "cancelled") return undefined;
  if (e.reason === "locked") return heldText(heldByOf(e.heldBy));
  if (e.reason === "limit") return t("limitProjects");
  if (e.reason === "refused") return t("openRefused");
  return t("pickerFailed");
}

function onOutcome(e: Readonly<Record<string, unknown>>): void {
  const promptId = str(e.promptId);
  const chain = str(e.chain);
  // Only the tab that asked (or answered a card of the chain) follows the outcome; a launch that opened with
  // no card has neither id and reaches only the launching session, whose tab that signed in follows it.
  const mine = promptId !== undefined || chain !== undefined ? takeOutcome(promptId, chain) : takeLaunch();
  if (!mine) return;
  if (e.type === "project-opened" && typeof e.pid === "string") {
    showPickerNote(undefined);
    goToProject(e.pid);
    return;
  }
  const text = failedText(e);
  showPickerNote(text, e.reason === "locked" ? "warn" : "error");
}

function onHostEvent(e: HostEventWire | Readonly<Record<string, unknown>>): void {
  switch (e.type) {
    case "projects":
      projects = projectsOf(e.items) ?? projects;
      refreshSideSessions(projects);
      renderProjects();
      for (const listener of projectListeners) listener(projects);
      return;
    case "prompt-open": {
      const prompt = promptOf(e.prompt);
      if (prompt === undefined || prompt.scope.kind !== "hub" || !HUB_CARD_KINDS.has(prompt.kind)) return;
      pending = [...pending.filter((item) => item.id !== prompt.id), prompt];
      cards?.sync(pending, new Set());
      return;
    }
    case "prompt-closed":
      pending = pending.filter((item) => item.id !== e.id);
      if (typeof e.id === "string") cards?.drop(e.id);
      return;
    case "project-opened":
    case "project-open-failed":
      return onOutcome(e);
    case "local-progress":
      if (typeof e.pct === "number" && typeof e.phase === "string") for (const listener of localProgressListeners) listener({ pct: e.pct, phase: e.phase });
      return;
    default:
      return;
  }
}

function onFrame(frame: WireFrame): void {
  lastSeq = Math.max(lastSeq ?? frame.seq, frame.seq);
  if (frame.e.type === "reset") {
    restart();
    return;
  }
  if (isRecord(frame.e)) onHostEvent(frame.e);
}

function restart(): void {
  stream?.close();
  lastSeq = undefined;
  pending = [];
  cards?.clear();
  stream = openStream("/app/api/events", { after: () => lastSeq, onFrame });
}

/** The pid shown now, for the sidebar's current mark. */
export function markCurrentProject(pid: string | undefined): void {
  if (currentPid === pid) return;
  currentPid = pid;
  renderProjects();
}

export function knownProject(pid: string): ProjectSummary | undefined {
  return projects.find((project) => project.pid === pid);
}

export function onProjects(listener: (list: readonly ProjectSummary[]) => void): void {
  projectListeners.add(listener);
}

/** S7: every `local-progress` frame (IA local's download bar). */
export function onLocalProgress(listener: (event: { readonly pct: number; readonly phase: string }) => void): void {
  localProgressListeners.add(listener);
}

/** A page key for the hub card (Esc and ↑↓ from the composer); true when used. */
export function routeHubKey(event: KeyboardEvent): boolean {
  return cards?.routeKey(event) ?? false;
}

export function hubCardOpen(): boolean {
  return cards?.current() !== undefined;
}

/** Focus sits in the hub card: a route change leaves it there (polish F2), so 1 and Enter still answer it. */
export function hubCardHoldsFocus(): boolean {
  const node = cards?.current()?.node;
  return node !== undefined && node.contains(document.activeElement);
}

/** Folds another tab's hub card: this page's own card just arrived (S5-R3-01, one question at a time). */
export function foldForeignHubCard(): void {
  cards?.foldForeign();
}

/** The open hub card is one this tab did not ask for (S5-R2-01): page keys are not its keys. */
export function hubCardForeign(): boolean {
  return cards?.foreign() ?? false;
}

/** Starts the hub stream once there is an app session; stops it when the session ends. */
export function startHub(): void {
  if (stream !== undefined) return;
  const region = byId("hub-cards", HTMLElement);
  if (cards === undefined) {
    cards = createCardHost(region, pageTypingSource(region), (_id, _value, prompt) => noteHubAnswer(prompt), ownsHubCard);
    onHubClaim(() => cards?.reclaim());
  }
  restart();
}

export function stopHub(): void {
  stream?.close();
  stream = undefined;
  pending = [];
  cards?.clear();
}

export function initHub(): void {
  initSideSessions(renderProjects);
  onLangChange(renderProjects);
}
