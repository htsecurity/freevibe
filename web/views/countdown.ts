/** Live countdowns ("descansando 2 min"): each node keeps its absolute end time and is redrawn every second. */
import { el } from "../dom.js";
import { formatDuration } from "../format.js";
import { isMessageKey } from "../i18n-strings.js";
import { t } from "../i18n.js";

const TICK_MS = 1000;

export function countdown(until: number, template: string, model?: string): HTMLSpanElement {
  return el("span", { className: "countdown", dataset: { until: String(until), template, ...(model !== undefined ? { model } : {}) } });
}

export function tick(): void {
  const now = Date.now();
  for (const node of document.querySelectorAll<HTMLElement>(".countdown")) {
    const template = node.dataset.template ?? "";
    if (!isMessageKey(template)) continue;
    const left = Math.max(0, Number(node.dataset.until ?? 0) - now);
    const vars: Record<string, string> = { t: formatDuration(left, t) };
    if (node.dataset.model !== undefined) vars.m = node.dataset.model;
    const text = t(template, vars);
    if (node.textContent !== text) node.textContent = text;
  }
}

export function startTicking(): void {
  window.setInterval(tick, TICK_MS);
}
