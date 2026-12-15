/**
 * The home page's folder picker (web spec §5.5): [Elegir carpeta…] asks the computer's own folder dialog
 * (`POST /fs/pick`); Explorar lists folders by opaque token (`GET /fs/browse`, never a path in the URL);
 * [Crear carpeta nueva] makes one under ~/proyectos (`POST /fs/new-project`); Recientes open by pid. Every
 * way ends in open.ts. Outcomes show in the note under the buttons; a held folder offers Solo chat.
 */
import { planeDelete, planeGet, planePost } from "../api.js";
import { byId, el, iconSpan } from "../dom.js";
import { checks } from "../envelope.js";
import { t } from "../i18n.js";
import type { FsBrowseResponse, ProjectSummary } from "../../src/web/protocol.js";
import { goToProject, openProject, type OpenBody, type OpenOutcome } from "./open.js";
import { revealText } from "./reveal.js";
import { browseOf, newProjectOf, pickOf } from "./wire-check.js";

let listing: FsBrowseResponse | undefined;

const note = (): HTMLElement => byId("pick-note", HTMLElement);

function say(text: string | undefined, tone: "info" | "warn" | "error" = "info", extra?: HTMLElement): void {
  const node = note();
  node.hidden = text === undefined;
  node.dataset.tone = tone;
  node.replaceChildren(...(text === undefined ? [] : [el("span", { text }), ...(extra !== undefined ? [" ", extra] : [])]));
}

/** Shows what an open did, in `say`; a held folder gets [Solo chat] with the same body. */
export function showOutcome(outcome: OpenOutcome, body: OpenBody, show: typeof say = say): void {
  if (outcome.kind === "open") {
    show(undefined);
    goToProject(outcome.pid);
    return;
  }
  if (outcome.kind === "waiting") return show(t("pickerWaiting"));
  if (outcome.kind === "refused") return show(outcome.text, "error");
  const chat = el("button", { type: "button", className: "btn", text: t("chatOnlyButton") });
  chat.addEventListener("click", () => void open({ ...body, chatOnly: true }, show));
  show(outcome.text, "warn", chat);
}

async function open(body: OpenBody, show: typeof say = say): Promise<void> {
  showOutcome(await openProject(body), body, show);
}

async function choose(): Promise<void> {
  const button = byId("pick-choose", HTMLButtonElement);
  button.disabled = true;
  const result = await planePost("/app/api/fs/pick", {}, pickOf);
  button.disabled = false;
  if (!result.ok) return say(t("pickerFailed"), "error");
  if (result.data.path !== undefined) return open({ path: result.data.path });
  if (result.data.unavailable === true) {
    say(t("pickerUnavailable"), "warn");
    toggleBrowse(true);
  }
}

function entryNode(entry: FsBrowseResponse["entries"][number]): HTMLElement {
  const tags = [entry.git ? t("browseGit") : "", entry.protected ? t("browseProtected") : ""].filter(Boolean).join(" · ");
  const button = el("button", { type: "button", className: "browse-entry", disabled: entry.token === null }, [
    iconSpan("folder"),
    el("span", { className: "browse-name", text: revealText(entry.name) }),
    tags !== "" ? el("span", { className: "browse-tag", text: tags }) : null,
  ]);
  const token = entry.token;
  if (token !== null) button.addEventListener("click", () => void browse(token));
  return el("li", null, [button]);
}

function renderListing(data: FsBrowseResponse): void {
  listing = data;
  byId("browse-where", HTMLElement).textContent = revealText(data.display);
  byId("browse-up", HTMLButtonElement).disabled = data.parentToken === undefined;
  const list = byId("browse-list", HTMLElement);
  list.replaceChildren(...(data.entries.length > 0 ? data.entries.map(entryNode) : [el("li", { className: "browse-empty", text: t("browseEmpty") })]));
  const more = byId("browse-more", HTMLElement);
  more.hidden = data.truncated !== true;
  more.textContent = t("browseTruncated");
}

async function browse(token: string | undefined): Promise<void> {
  const query = new URLSearchParams({ ...(token !== undefined ? { token } : {}), hidden: byId("browse-hidden", HTMLInputElement).checked ? "1" : "0" });
  const result = await planeGet(`/app/api/fs/browse?${query.toString()}`, browseOf);
  if (!result.ok) return say(t("pickerFailed"), "error");
  renderListing(result.data);
}

function toggleBrowse(show: boolean): void {
  byId("browse", HTMLElement).hidden = !show;
  byId("pick-browse", HTMLElement).setAttribute("aria-expanded", String(show));
  if (show) toggleNew(false);
  if (show && listing === undefined) void browse(undefined);
}

function toggleNew(show: boolean): void {
  byId("new-folder", HTMLElement).hidden = !show;
  byId("pick-new", HTMLElement).setAttribute("aria-expanded", String(show));
  if (show) {
    toggleBrowse(false);
    byId("new-name", HTMLInputElement).focus();
  }
}

async function createFolder(): Promise<void> {
  const name = byId("new-name", HTMLInputElement).value.trim();
  const button = byId("new-create", HTMLButtonElement);
  if (button.disabled) return;
  if (name === "") {
    say(t("needName"), "warn");
    byId("new-name", HTMLInputElement).focus();
    return;
  }
  button.disabled = true;
  const result = await planePost("/app/api/fs/new-project", { name }, newProjectOf);
  button.disabled = false;
  if (!result.ok) return say(t("newFailed"), "error");
  byId("new-name", HTMLInputElement).value = "";
  await open({ path: result.data.path });
}

/** P83 (`-c`): a closed project with stored conversations reopens with the last one. */
function continueButton(project: ProjectSummary): HTMLElement | null {
  if (project.live !== "closed" || project.chatOnly || project.sessionCount === 0) return null;
  const button = el("button", { type: "button", className: "btn btn-ghost recent-continue", "aria-label": t("recentContinueLabel", { name: revealText(project.name) }), text: t("recentContinue") });
  button.addEventListener("click", () => void open({ pid: project.pid, continueLast: true }));
  return button;
}

function recentNode(project: ProjectSummary): HTMLElement {
  const openButton = el("button", { type: "button", className: "recent-open pick-recent" }, [
    el("span", { className: "pick-recent-name", text: revealText(project.name) }),
    el("span", { className: "pick-recent-path", text: revealText(project.displayPath) }),
  ]);
  openButton.addEventListener("click", () => {
    if (project.live === "closed") void open({ pid: project.pid });
    else goToProject(project.pid);
  });
  const remove = el("button", { type: "button", className: "icon-btn recent-del", "aria-label": t("recentRemove", { name: revealText(project.name) }) }, [iconSpan("close")]);
  remove.addEventListener("click", () => void planeDelete(`/app/api/projects/${project.pid}/recent`, checks.any));
  return el("li", { className: "pick-row" }, [openButton, continueButton(project), remove]);
}

/** Recientes: every project the hub knows, newest first (the hub stream keeps it current). */
export function renderPickerRecents(projects: readonly ProjectSummary[]): void {
  const sorted = [...projects].sort((a, b) => (b.lastOpenedAt ?? 0) - (a.lastOpenedAt ?? 0));
  byId("pick-recents", HTMLElement).replaceChildren(...sorted.map(recentNode));
  byId("pick-recents-empty", HTMLElement).hidden = sorted.length > 0;
}

/** A hub card this tab asked for ended without a project (cancelled, held, refused). */
export function showPickerNote(text: string | undefined, tone: "info" | "warn" | "error" = "info"): void {
  say(text, tone);
}

/** Only call on an explicit user click. Navigating to a guard page never opens a picker. */
export function startWatchingFolder(writer?: "codex" | "claude"): void {
  const request = byId("pick-guard", HTMLButtonElement);
  if (writer) request.dataset.writer = writer;
  else delete request.dataset.writer;
  request.setAttribute("aria-pressed", "true");
  byId("guard-hint", HTMLElement).hidden = false;
  toggleNew(false);
  if (!byId("pick-choose", HTMLButtonElement).disabled) void choose();
}

export function initPicker(): void {
  const guard = byId("pick-guard", HTMLButtonElement);
  guard.addEventListener("click", () => {
    if (guard.getAttribute("aria-pressed") !== "true") { startWatchingFolder(); return; }
    guard.setAttribute("aria-pressed", "false");
    delete guard.dataset.writer;
    byId("guard-hint", HTMLElement).hidden = true;
  });
  byId("pick-choose", HTMLButtonElement).addEventListener("click", () => void choose());
  byId("pick-browse", HTMLButtonElement).addEventListener("click", () => toggleBrowse(byId("browse", HTMLElement).hidden === true));
  byId("browse-close", HTMLButtonElement).addEventListener("click", () => toggleBrowse(false));
  byId("browse-up", HTMLButtonElement).addEventListener("click", () => void browse(listing?.parentToken));
  byId("browse-hidden", HTMLInputElement).addEventListener("change", () => void browse(listing?.token));
  byId("browse-open", HTMLButtonElement).addEventListener("click", () => {
    if (listing !== undefined) void open({ browseToken: listing.token });
  });
  byId("pick-new", HTMLButtonElement).addEventListener("click", () => toggleNew(byId("new-folder", HTMLElement).hidden === true));
  byId("new-create", HTMLButtonElement).addEventListener("click", () => void createFolder());
  byId("new-name", HTMLInputElement).addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || event.isComposing) return;
    event.preventDefault();
    void createFolder();
  });
}
