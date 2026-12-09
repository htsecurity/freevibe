import { savedCeiling } from "../spend.js";
import type { EffortLevel } from "../types.js";
import type { ActionRefusal } from "./action-result.js";
import type { ClientRef } from "./prompt-broker.js";

/**
 * Effort, the spend ceiling and the goal (web spec §1.4 setEffort/setBudget/setGoal, §8.5, §8.8): the rules
 * both clients share, moved out of AppController. Each change goes live in the session first (the session's
 * effort, the spend meter's ceiling), is then saved through the port (app.json under its lock), and the
 * clients refresh the status. A ceiling of 0 means free models only (the TUI's `/maxcost 0`); `undefined`
 * removes it. A goal with `start` begins a text turn through the input queue: a goal that reads as a `!`
 * command or a slash command is refused, so this path never runs one.
 */

/** The most a ceiling may be (§2.10 BudgetBody, app.json budgetUsd). */
export const MAX_BUDGET_USD = 10_000;
/** The longest goal (§2.10 GoalBody, app.json goal). */
export const MAX_GOAL_CHARS = 2_000;

/** One saved change; the port writes exactly these fields. */
export type SpendingChange =
  | { readonly effort: EffortLevel }
  | { readonly budgetUsd: number | undefined }
  | { readonly goal: string | undefined };

/** The session's side of these settings (AppController for the TUI, the web project session). */
export interface SpendingPort {
  /** A session is open. */
  open(): boolean;
  applyEffort(effort: EffortLevel): void;
  /** The spend meter's ceiling (undefined: none; 0: free models only). */
  applyLimit(ceiling: number | undefined): void;
  /** What this run has spent so far (USD). */
  spent(): number;
  /** Saves the change (app.json); the clients read the saved state afterwards. */
  save(change: SpendingChange): Promise<void>;
}

export type SpendingRefusal = Extract<ActionRefusal, "no-session" | "closed" | "invalid-budget" | "invalid-goal" | "not-a-prompt">;
export type SpendingRefused = { readonly status: "refused"; readonly code: SpendingRefusal };

export type EffortResult = { readonly status: "applied" } | SpendingRefused;
export type BudgetResult = { readonly status: "applied"; readonly spentUsd: number; readonly budgetUsd?: number } | SpendingRefused;
export type GoalResult = { readonly status: "applied"; readonly goal?: string; readonly started: boolean } | SpendingRefused;

export interface GoalOptions {
  readonly budgetUsd?: number;
  readonly start?: boolean;
}

export interface SpendingControlDeps {
  readonly port: SpendingPort;
  /** The settings changed: clients refresh the status. */
  readonly changed: () => void;
  /** Starts the goal as `by`'s text turn (the service's input queue). */
  readonly startTurn: (text: string, by: ClientRef) => void;
}

export interface SpendingControl {
  setEffort(effort: EffortLevel): Promise<EffortResult>;
  setBudget(usd: number | undefined): Promise<BudgetResult>;
  setGoal(goal: string | undefined, by: ClientRef, options?: GoalOptions): Promise<GoalResult>;
}

const refused = (code: SpendingRefusal): SpendingRefused => ({ status: "refused", code });

/** A ceiling the meter can hold: undefined, or a finite number from 0 to MAX_BUDGET_USD. */
export function validBudget(usd: number | undefined): boolean {
  return usd === undefined || (Number.isFinite(usd) && usd >= 0 && usd <= MAX_BUDGET_USD);
}

/** Goal text the model gets as a prompt: never `!command` or `/command` (the TUI's classifyInput words). */
export function goalIsPrompt(goal: string): boolean {
  const text = goal.trim();
  return text !== "" && !text.startsWith("!") && !text.startsWith("/");
}

export function createSpendingControl(deps: SpendingControlDeps): SpendingControl {
  const { port } = deps;
  const applyBudget = async (usd: number | undefined): Promise<number | undefined> => {
    const ceiling = savedCeiling(usd);
    port.applyLimit(ceiling);
    await port.save({ budgetUsd: ceiling });
    return ceiling;
  };
  return {
    async setEffort(effort) {
      if (!port.open()) return refused("no-session");
      port.applyEffort(effort);
      await port.save({ effort });
      deps.changed();
      return { status: "applied" };
    },
    async setBudget(usd) {
      if (!port.open()) return refused("no-session");
      if (!validBudget(usd)) return refused("invalid-budget");
      const ceiling = await applyBudget(usd);
      deps.changed();
      return { status: "applied", spentUsd: port.spent(), ...(ceiling !== undefined ? { budgetUsd: ceiling } : {}) };
    },
    async setGoal(goal, by, options = {}) {
      if (!port.open()) return refused("no-session");
      if (goal !== undefined && goal.length > MAX_GOAL_CHARS) return refused("invalid-goal");
      if (!validBudget(options.budgetUsd)) return refused("invalid-budget");
      const start = options.start === true && goal !== undefined;
      // Checked before anything is saved: a refused start leaves the goal and the ceiling as they were.
      if (start && !goalIsPrompt(goal)) return refused("not-a-prompt");
      // `/goal text /maxcost n` sets the ceiling first, so the turn already runs under it.
      if (options.budgetUsd !== undefined) await applyBudget(options.budgetUsd);
      await port.save({ goal });
      deps.changed();
      if (start) deps.startTurn(goal, by);
      return { status: "applied", ...(goal !== undefined ? { goal } : {}), started: start };
    },
  };
}
