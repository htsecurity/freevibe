/**
 * Shape checks of S7's answers (web spec §2.6 ModelList, §2.4 ActionResult, spending): the page reads only
 * what it checked, so a wrong answer renders nothing rather than garbage. Pure.
 */
import type { ModelListWire, ModelRowWire, RouteRowWire } from "../../src/web/protocol-models.js";
import { isRecord } from "./wire-check.js";

const str = (value: unknown): value is string => typeof value === "string";
const num = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const bool = (value: unknown): value is boolean => typeof value === "boolean";

function rowOf(value: unknown): ModelRowWire | undefined {
  if (!isRecord(value) || !str(value.ref) || !str(value.name) || !str(value.provider) || !bool(value.free) || !num(value.inPer1M) || !num(value.outPer1M)) return undefined;
  if (value.group !== "free" && value.group !== "cheap" && value.group !== "premium") return undefined;
  return value as unknown as ModelRowWire;
}

function rowsOf(value: unknown): readonly ModelRowWire[] {
  return Array.isArray(value) ? value.flatMap((item) => rowOf(item) ?? []) : [];
}

function routesOf(value: unknown): readonly RouteRowWire[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item): RouteRowWire[] => (isRecord(item) && str(item.ref) && bool(item.enabled) ? [item as unknown as RouteRowWire] : []));
}

export function modelListOf(data: unknown): ModelListWire | undefined {
  if (!isRecord(data) || !num(data.total)) return undefined;
  const recommended = Array.isArray(data.recommended)
    ? data.recommended.flatMap((item): ModelListWire["recommended"][number][] => {
      const model = isRecord(item) ? rowOf(item.model) : undefined;
      return model ? [{ group: model.group, model }] : [];
    })
    : [];
  return {
    recommended, routes: routesOf(data.routes), models: rowsOf(data.models), connectOffers: rowsOf(data.connectOffers), total: data.total,
    ...(str(data.current) ? { current: data.current } : {}),
  };
}

export type ActionAnswer = { readonly status: "applied" } | { readonly status: "awaiting-consent"; readonly promptId: string } | { readonly status: "needs-key"; readonly provider: string };

export function actionOf(data: unknown): ActionAnswer | undefined {
  if (!isRecord(data)) return undefined;
  if (data.status === "applied") return { status: "applied" };
  if (data.status === "awaiting-consent" && str(data.promptId)) return { status: "awaiting-consent", promptId: data.promptId };
  if (data.status === "needs-key" && str(data.provider)) return { status: "needs-key", provider: data.provider };
  return undefined;
}

export interface SpendingView {
  readonly spentUsd: number;
  readonly budgetUsd?: number;
  readonly goal?: string;
  readonly requests: number;
  readonly tokens: number;
  readonly savingsUsd: number;
}

export function spendingOf(data: unknown): SpendingView | undefined {
  if (!isRecord(data) || !num(data.spentUsd) || !isRecord(data.stats)) return undefined;
  const stats = data.stats;
  const tokens = (num(stats.totalPromptTokens) ? stats.totalPromptTokens : 0) + (num(stats.totalCompletionTokens) ? stats.totalCompletionTokens : 0);
  return {
    spentUsd: data.spentUsd, ...(num(data.budgetUsd) ? { budgetUsd: data.budgetUsd } : {}), ...(str(data.goal) ? { goal: data.goal } : {}),
    requests: num(stats.totalRequests) ? stats.totalRequests : 0, tokens, savingsUsd: num(stats.estimatedSavingsUsd) ? stats.estimatedSavingsUsd : 0,
  };
}
