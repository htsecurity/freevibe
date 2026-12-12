/**
 * Ajustes › Modelos › Roles (web spec §8.7, P30): one row per role with its model, price badge and
 * "manual"/"automático", a model list with "Automático" on top, the strategy segmented control and
 * "Volver todo a automático". A paid coder answers with a consent card drawn here; the role is saved by
 * the server only after "Activar". Prices come from the target project's live list.
 */
import { planeGet, planePost, planePut } from "../api.js";
import { byId, el, iconSpan } from "../dom.js";
import { checks } from "../envelope.js";
import type { MessageKey } from "../i18n-strings.js";
import { localized, t } from "../i18n.js";
import { ROUTE_KEYS } from "../project/labels.js";
import { priceLabel } from "../project/model-format.js";
import { modelListOf } from "../project/model-data.js";
import type { ModelRowWire } from "../../src/web/protocol-models.js";
import { showInlineConsent } from "./inline-consent.js";
import { applyOf, rolesOf, type RoleName, type RoleRow, type RolesView } from "./settings-data.js";
import { targetProject } from "./target-project.js";

const AUTO = "auto";

export const ROLE_KEYS: Readonly<Record<RoleName, MessageKey>> = {
  architect: "roleArchitect", coder: "roleCoder", advisor: "roleAdvisor", worker: "roleWorker", reviewer: "roleReviewer",
};

let models: readonly ModelRowWire[] = [];

function note(key: MessageKey | undefined): void {
  byId("roles-note", HTMLElement).textContent = key === undefined ? "" : t(key);
}

const pidQuery = (): string => {
  const pid = targetProject()?.pid;
  return pid === undefined ? "" : `?pid=${pid}`;
};

const withPid = <T extends object>(body: T): T & { pid?: string } => {
  const pid = targetProject()?.pid;
  return pid === undefined ? body : { ...body, pid };
};

function nameOf(ref: string): string {
  // freevibe's own routes read as the composer reads them ("Automático"), S7-R4-01.
  const route = ROUTE_KEYS[ref];
  if (route !== undefined) return t(route);
  return models.find((model) => model.ref === ref)?.name ?? ref.split("/").at(-1) ?? ref;
}

function originKey(row: RoleRow): MessageKey {
  if (row.manual) return "roleManual";
  return row.freeStart === true ? "roleAutoFree" : "roleAuto";
}

/** `team` false: a saved role is kept for the model team (the terminal's «se aplica con Equipo de modelos»). */
function describe(row: RoleRow, team: boolean): string {
  const model = row.model !== undefined ? nameOf(row.model) : t("roleNone");
  const price = row.free !== undefined && row.inPer1M !== undefined && row.outPer1M !== undefined ? [priceLabel(row.free, row.inPer1M, row.outPer1M)] : [];
  return [model, ...price, t(originKey(row)), ...(row.manual && !team ? [t("roleWithTeam")] : [])].join(" · ");
}

function modelSelect(row: RoleRow): HTMLElement {
  const label = t("roleModelFor", { role: t(ROLE_KEYS[row.role]) });
  const known = row.manual && row.model !== undefined && !models.some((model) => model.ref === row.model) ? [row.model] : [];
  const options = [
    el("option", { value: AUTO, text: t("roleAutoOption") }),
    ...known.map((ref) => el("option", { value: ref, text: ref })),
    ...models.map((model) => el("option", { value: model.ref, text: `${model.name} · ${priceLabel(model.free, model.inPer1M, model.outPer1M, model.priceGuessed === true)}` })),
  ];
  const select = el("select", { "aria-label": label, dataset: { role: row.role } }, options);
  select.value = row.manual && row.model !== undefined ? row.model : AUTO;
  select.addEventListener("change", () => void saveRole(row.role, select.value));
  return el("div", { className: "select-wrap" }, [select, iconSpan("chevron")]);
}

function render(view: RolesView): void {
  byId("roles", HTMLElement).replaceChildren(...view.roles.map((row) => el("li", { className: "row role-row", dataset: { role: row.role } }, [
    el("span", { className: "row-label", text: t(ROLE_KEYS[row.role]) }),
    el("span", { className: "row-desc role-model", text: describe(row, view.modelTeam !== false) }),
    el("span", { className: "row-actions role-pick" }, [modelSelect(row)]),
  ])));
  for (const button of document.querySelectorAll<HTMLElement>("#strategy [data-strategy]")) {
    button.setAttribute("aria-pressed", String(button.dataset.strategy === view.strategy));
  }
}

export async function loadRoles(): Promise<void> {
  const [list, roles] = await Promise.all([planeGet(`/app/api/models${pidQuery()}`, modelListOf), planeGet(`/app/api/roles${pidQuery()}`, rolesOf)]);
  models = list.ok ? list.data.models : [];
  if (roles.ok) render(roles.data);
}

async function saveRole(role: RoleName, model: string): Promise<void> {
  note(undefined);
  const result = await planePut(`/app/api/roles/${role}`, withPid({ model }), applyOf);
  if (!result.ok) {
    await loadRoles();
    // The server's reason (a paid coder with no open project to price it), else the generic line.
    if (result.message !== undefined) byId("roles-note", HTMLElement).textContent = localized(result.message);
    else note("roleFailed");
    return;
  }
  if (result.data.status === "applied") {
    note("roleSaved");
    await loadRoles();
    return;
  }
  note("roleConsent");
  showInlineConsent(byId("roles-card", HTMLElement), "roles-card-title", result.data, (value, ok) => {
    note(ok && value === "activate" ? "roleSaved" : undefined);
    void loadRoles();
  });
}

async function saveStrategy(preference: string): Promise<void> {
  const result = await planePut("/app/api/roles/strategy", { preference }, checks.any);
  note(result.ok ? "roleSaved" : "roleFailed");
  await loadRoles();
}

async function resetRoles(): Promise<void> {
  const result = await planePost("/app/api/roles/reset", {}, checks.any);
  note(result.ok ? "rolesResetDone" : "roleFailed");
  await loadRoles();
}

export function initRoles(): void {
  for (const button of document.querySelectorAll<HTMLElement>("#strategy [data-strategy]")) {
    button.addEventListener("click", () => void saveStrategy(button.dataset.strategy ?? "balanced"));
  }
  byId("roles-reset", HTMLButtonElement).addEventListener("click", () => void resetRoles());
}
