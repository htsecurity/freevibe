/**
 * Ajustes › Herramientas, the S8 part (web spec §2.6 tools): pick a tool, see exactly which files change
 * (the server's preview, token redacted), confirm, and read the outcome; the same for the IDE extension.
 */
import { el } from "../dom.js";
import { planeGet, planePost } from "../api.js";
import { adminChecks } from "../admin-checks.js";
import { checks } from "../envelope.js";
import { localized, onLangChange, t } from "../i18n.js";
import type { ApplyOutcomeWire, ConfigurePreview, IdePreview, ToolCardWire, ToolsCatalog } from "../../src/web/protocol-admin.js";
import { confirmThrough, setNote, sleep } from "./confirm-flow.js";

const POLL_MS = 500;
const MAX_POLLS = 120;
const node = (id: string): HTMLElement => document.getElementById(id) as HTMLElement;
const select = (id: string): HTMLSelectElement => document.getElementById(id) as HTMLSelectElement;

let preview: ConfigurePreview | undefined;
let ide: IdePreview | undefined;
let catalog: ToolsCatalog | undefined;

/** P39: "Configurar" picks the tool's target and shows its preview right away. */
async function configureFromCard(target: string): Promise<void> {
  select("tools-target").value = target;
  await showPreview();
  node("configure-title").scrollIntoView({ block: "start" });
}

function toolCard(tool: ToolCardWire): HTMLElement {
  const configure = tool.configureTarget !== undefined ? el("button", { type: "button", className: "btn btn-primary", dataset: { i18n: "toolsConfigure" }, text: t("toolsConfigure") }) : null;
  const target = tool.configureTarget;
  if (configure !== null && target !== undefined) configure.addEventListener("click", () => void configureFromCard(target));
  const web = tool.url !== undefined
    ? el("a", { className: "btn btn-ghost", href: tool.url, target: "_blank", rel: "noopener noreferrer" }, [t("toolsOpenWeb"), el("span", { className: "sr-only", text: ` ${t("opensNewTab")}` })])
    : null;
  return el("li", { className: "row tool-card" }, [
    el("h5", { className: "row-label", text: tool.name }),
    el("span", { className: "row-desc", text: localized(tool.summary) }),
    el("span", { className: "set-actions" }, [configure, web]),
  ]);
}

function renderCatalog(): void {
  if (catalog === undefined) return;
  node("tools-catalog").replaceChildren(...catalog.groups.map((group) => el("section", { className: "tool-group" }, [
    el("h4", { className: "group-title", text: localized(group.title) }),
    el("ul", { className: "rows" }, group.items.map(toolCard)),
  ])));
}

async function loadCatalog(): Promise<void> {
  const result = await planeGet("/app/api/tools/catalog", adminChecks.tools);
  node("tools-admin").hidden = !result.ok;
  if (!result.ok || catalog !== undefined) return;
  catalog = result.data;
  renderCatalog();
  select("tools-target").replaceChildren(...result.data.targets.filter((target) => target.mode !== "unsupported").map((target) => el("option", { value: target.id, text: target.name })));
  select("ide-editor").replaceChildren(...result.data.editors.map((editor) => el("option", { value: editor.id, text: editor.name })));
}

async function outcomeOf(previewId: string): Promise<ApplyOutcomeWire | undefined> {
  for (let poll = 0; poll < MAX_POLLS; poll += 1) {
    const result = await planeGet(`/app/api/tools/outcome/${previewId}`, adminChecks.outcome);
    if (result.ok && result.data.state !== "pending") return result.data;
    await sleep(POLL_MS);
  }
  return undefined;
}

const octal = (mode: number): string => `0${(mode & 0o777).toString(8)}`;

/** P40: every file the write touches: path, mode, what it had before (when it exists) and after. */
function fileNode(file: ConfigurePreview["files"][number]): HTMLElement {
  return el("li", { className: "row diff" }, [
    el("code", { className: "row-label", text: file.path }),
    file.before === undefined ? el("span", { className: "tag", text: t("toolsNewFile") }) : null,
    el("span", { className: "tag", text: t("toolsMode", { m: octal(file.mode) }) }),
    file.before !== undefined ? el("p", { className: "diff-label", text: t("toolsBefore") }) : null,
    file.before !== undefined ? el("pre", { className: "diff-before", text: file.before }) : null,
    el("p", { className: "diff-label", text: t("toolsAfter") }),
    el("pre", { className: "diff-after", text: file.after }),
  ]);
}

async function showPreview(): Promise<void> {
  setNote(node("tools-note"), undefined);
  const result = await planePost("/app/api/tools/configure/preview", { tool: select("tools-target").value }, adminChecks.configurePreview);
  if (!result.ok) return setNote(node("tools-note"), t("provActionFailed"), "error");
  preview = result.data;
  const changed = preview.files.filter((file) => !file.unchanged);
  const writes = preview.status === "writes" && changed.length > 0;
  node("tools-apply").hidden = !writes;
  const parts: (HTMLElement | null)[] = [
    ...preview.notes.map((line) => el("p", { className: "group-note", text: localized(line) })),
    preview.status === "print-only" ? el("p", { className: "group-note", text: t("toolsPrintOnly") }) : null,
    preview.snippet !== undefined && preview.status !== "writes" ? el("pre", { className: "diff-after", text: preview.snippet }) : null,
    preview.status === "writes" && changed.length === 0 ? el("p", { className: "group-note", text: t("toolsUnchanged") }) : null,
    el("ul", { className: "rows" }, changed.map(fileNode)),
  ];
  node("tools-out").replaceChildren(...parts.filter((part): part is HTMLElement => part !== null));
}

async function apply(): Promise<void> {
  if (preview === undefined) return;
  const { previewId } = preview;
  const outcome = await confirmThrough(planePost("/app/api/tools/configure/apply", { previewId }, checks.consent), node("tools-card"), "tools-card-title");
  if (outcome === "failed") return setNote(node("tools-note"), t("provActionFailed"), "error");
  if (outcome !== "confirmed") return;
  node("tools-apply").hidden = true;
  const done = await outcomeOf(previewId);
  if (done?.state === "done") return setNote(node("tools-note"), t("toolsWritten"));
  setNote(node("tools-note"), t("toolsFailed", { r: done?.state === "failed" ? localized(done.reason) : "?" }), "error");
}

async function prepareIde(): Promise<void> {
  setNote(node("ide-note"), undefined);
  const result = await planePost("/app/api/tools/ide/preview", { editor: select("ide-editor").value }, adminChecks.idePreview);
  if (!result.ok) return setNote(node("ide-note"), t("provActionFailed"), "error");
  ide = result.data;
  node("ide-install").hidden = !ide.installable;
  node("ide-out").replaceChildren(
    ide.installable ? el("code", { className: "row-value", text: ide.command }) : el("p", { className: "group-note", text: t("toolsIdeNoCli") }),
    el("ol", { className: "steps" }, ide.steps.map((step) => el("li", { text: localized(step) }))),
  );
}

async function installIde(): Promise<void> {
  if (ide === undefined) return;
  const { previewId } = ide;
  const outcome = await confirmThrough(planePost("/app/api/tools/ide/apply", { previewId }, checks.consent), node("ide-card"), "ide-card-title");
  if (outcome === "failed") return setNote(node("ide-note"), t("provActionFailed"), "error");
  if (outcome !== "confirmed") return;
  node("ide-install").hidden = true;
  const done = await outcomeOf(previewId);
  setNote(node("ide-note"), done?.state === "done" ? t("toolsIdeDone") : t("toolsFailed", { r: done?.state === "failed" ? localized(done.reason) : "?" }), done?.state === "done" ? undefined : "error");
}

export function showToolsAdmin(): void {
  void loadCatalog();
}

export function initToolsAdmin(): void {
  node("tools-preview").addEventListener("click", () => void showPreview());
  node("tools-apply").addEventListener("click", () => void apply());
  node("ide-prepare").addEventListener("click", () => void prepareIde());
  node("ide-install").addEventListener("click", () => void installIde());
  onLangChange(renderCatalog);
}
