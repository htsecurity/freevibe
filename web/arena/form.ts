/**
 * The new-run form (design "Web"): the task, a model picker from the live models with each price per
 * million tokens and a free badge (2 to 6), the starting folder (an empty one or a trusted project), the
 * caps and an optional check command. What was typed survives a re-render (a language switch). Paid
 * lanes show the worst case before the server asks for the owner's yes.
 */
import { challengeTools } from "./challenge-ui.js";
import { el } from "../dom.js";
import { t } from "../i18n.js";
import type { ArenaModelsWire } from "../../src/web/protocol-arena.js";
import type { StartRequest } from "./api.js";
import { apiPaid, worstCase, requestOf, type FormState } from "./form-model.js";
import { modelPicker } from "./picker.js";
import { usdCap } from "./model.js";

export { initialForm, type FormState } from "./form-model.js";

export interface FormContext {
  readonly code?: string;
  readonly models: ArenaModelsWire;
  readonly state: FormState;
  /** Keeps the latest state (the page holds it across re-renders). */
  readonly save: (state: FormState) => void;
  readonly submit: (request: StartRequest) => void;
  /** Shown under the start button (a refusal, the confirmation), or undefined. */
  readonly note?: HTMLElement;
  readonly busy: boolean;
}

function numberField(id: string, label: string, value: number, attrs: { readonly min: number; readonly max: number; readonly step: number }, onChange: (value: number) => void): HTMLElement {
  const input = el("input", { type: "number", id, required: true, className: "text-input ar-num", min: attrs.min, max: attrs.max, step: attrs.step, value: String(value), inputmode: "decimal" });
  input.addEventListener("input", () => {
    const parsed = Number(input.value);
    if (Number.isFinite(parsed) && parsed >= attrs.min && parsed <= attrs.max) onChange(parsed);
  });
  return el("div", { className: "ar-field" }, [el("label", { className: "field-label", for: id, text: label }), input]);
}

export function renderForm(context: FormContext): HTMLElement {
  const { models } = context;
  let state = context.state;
  const count = el("span", { className: "ar-count ar-num" });
  const worst = el("p", { className: "ar-worst" });
  const start = el("button", { type: "submit", className: "btn btn-primary ar-start", text: t(context.busy ? "arStarting" : "arStart") });
  const locked = context.busy || context.note?.getAttribute("role") === "alertdialog";
  const need = el("p", { className: "ar-muted", role: "status" });
  const store = {
    locked,
    get: () => state,
    update(patch: Partial<FormState>) {
      state = { ...state, ...patch };
      context.save(state);
      refresh();
    },
  };
  const picker = modelPicker(models, store);
  const refresh = (): void => {
    picker.refresh();
    const rows = picker.rows();
    count.textContent = t("arPicked", { n: state.picked.length });
    const spend = worstCase(state, rows);
    const paid = state.picked.some(ref => apiPaid(ref, rows));
    const plans = new Set(rows.filter(row => row.account && state.picked.includes(row.ref)).map(row => row.providerName));
    const noBudget = paid && spend <= 0;
    const details = [];
    if (plans.size) details.push(t("arQuotaPicks", { models: [...plans].join(", ") }));
    if (paid) details.push(noBudget ? t("arBudgetNone") : t("arWorstPaid", { usd: usdCap(spend) }));
    worst.dataset.paid = String(paid);
    worst.textContent = details.join(" · ") || t(state.picked.length === 0 ? "arWorstNone" : "arWorstFree");
    start.disabled = locked || picker.loading() || noBudget || state.picked.length < models.minLanes || state.task.trim() === "";
    need.textContent = state.picked.length < models.minLanes ? t("arNeedModels", { n: models.minLanes }) : state.task.trim() === "" ? t("arTaskWait") : "";
    need.hidden = !need.textContent;
  };

  const task = el("textarea", { id: "ar-task", className: "text-input ar-task-input", rows: 3, maxlength: 20_000, placeholder: t("arTaskPh") });
  task.value = state.task;
  task.addEventListener("input", () => store.update({ task: task.value }));
  const folder = el("select", { id: "ar-folder" }, [
    el("option", { value: "", text: t("arFolderEmpty") }),
    ...models.projects.map((project) => el("option", { value: project.pid, text: project.name })),
  ]);
  folder.value = state.pid;
  folder.addEventListener("change", () => store.update({ pid: folder.value }));
  const check = el("input", { type: "text", id: "ar-check", className: "text-input", maxlength: 1_000, placeholder: t("arCheckPh"), autocomplete: "off", spellcheck: "false" });
  check.value = state.check;
  check.disabled = !models.checkAllowed;
  check.addEventListener("input", () => store.update({ check: check.value }));

  const blind = el("input", { type: "checkbox", id: "ar-blind", checked: state.blind, "aria-describedby": "ar-blind-note" });
  blind.addEventListener("change", () => store.update({ blind: blind.checked }));
  const advanced = el("details", { className: "ar-advanced", open: !!state.pid || !!state.check || state.maxCostUsd !== models.caps.maxCostUsd || state.minutes !== models.caps.minutes || state.maxRequests !== models.caps.maxRequests }, [
    el("summary", { text: t("arExtras") }),
  ]);
  const form = el("form", { className: "ar-form", novalidate: true }, [
    el("div", { className: "ar-field" }, [challengeTools(context.code, task), el("label", { className: "sr-only", for: "ar-task", text: t("arTask") }), task]),
    el("div", { className: "ar-field" }, [
      el("div", { className: "ar-field-head" }, [el("h2", { className: "ar-label", id: "ar-models-h", text: t("arModels") }), count]),
      el("p", { className: "ar-muted", text: t("arModelsNote", { min: models.minLanes, max: models.maxLanes }) }),
      ...picker.elements,
    ]),
    el("div", { className: "ar-toggle" }, [
      el("label", null, [blind, t("arBlind")]),
      el("p", { className: "ar-muted", id: "ar-blind-note", text: t("arBlindHint") }),
    ]),
    advanced,
    need,
    el("div", { className: "ar-go" }, [worst, start]),
    context.note,
  ]);
  advanced.append(
    el("div", { className: "ar-row" }, [
      el("div", { className: "ar-field ar-grow" }, [el("label", { className: "field-label", for: "ar-folder", text: t("arFolder") }), el("div", { className: "select-wrap" }, [folder, el("span", { className: "ic", dataset: { icon: "chevron" } })])]),
      numberField("ar-cost", t("arMaxCost"), state.maxCostUsd, { min: 0, max: 1_000, step: 0.05 }, (value) => store.update({ maxCostUsd: value })),
      numberField("ar-requests", t("arMaxRequests"), state.maxRequests, { min: 1, max: 1_000, step: 1 }, (value) => store.update({ maxRequests: Math.round(value) })),
      numberField("ar-minutes", t("arMinutes"), state.minutes, { min: 1, max: 720, step: 1 }, (value) => store.update({ minutes: value })),
    ]),
    el("div", { className: "ar-field" }, [
      el("label", { className: "field-label", for: "ar-check", text: t("arCheck") }),
      check,
      el("p", { className: "ar-muted", text: t(models.checkAllowed ? "arCheckNote" : "arCheckOff") }),
    ]),
  );
  for (const control of form.querySelectorAll("input,textarea,select,button")) {
    if (locked) {
      if (!context.note?.contains(control)) control.setAttribute("disabled", "");
    }
  }
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const invalid = form.querySelector<HTMLInputElement>("input[type=number]:invalid");
    if (invalid) {
      advanced.open = true;
      invalid.focus();
      invalid.reportValidity();
      return;
    }
    if (!start.disabled) context.submit(requestOf(state, picker.rows()));
  });
  refresh();
  return form;
}
