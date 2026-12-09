import { savedCeiling } from "../spend.js";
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
const refused = (code) => ({ status: "refused", code });
/** A ceiling the meter can hold: undefined, or a finite number from 0 to MAX_BUDGET_USD. */
export function validBudget(usd) {
    return usd === undefined || (Number.isFinite(usd) && usd >= 0 && usd <= MAX_BUDGET_USD);
}
/** Goal text the model gets as a prompt: never `!command` or `/command` (the TUI's classifyInput words). */
export function goalIsPrompt(goal) {
    const text = goal.trim();
    return text !== "" && !text.startsWith("!") && !text.startsWith("/");
}
export function createSpendingControl(deps) {
    const { port } = deps;
    const applyBudget = async (usd) => {
        const ceiling = savedCeiling(usd);
        port.applyLimit(ceiling);
        await port.save({ budgetUsd: ceiling });
        return ceiling;
    };
    return {
        async setEffort(effort) {
            if (!port.open())
                return refused("no-session");
            port.applyEffort(effort);
            await port.save({ effort });
            deps.changed();
            return { status: "applied" };
        },
        async setBudget(usd) {
            if (!port.open())
                return refused("no-session");
            if (!validBudget(usd))
                return refused("invalid-budget");
            const ceiling = await applyBudget(usd);
            deps.changed();
            return { status: "applied", spentUsd: port.spent(), ...(ceiling !== undefined ? { budgetUsd: ceiling } : {}) };
        },
        async setGoal(goal, by, options = {}) {
            if (!port.open())
                return refused("no-session");
            if (goal !== undefined && goal.length > MAX_GOAL_CHARS)
                return refused("invalid-goal");
            if (!validBudget(options.budgetUsd))
                return refused("invalid-budget");
            const start = options.start === true && goal !== undefined;
            // Checked before anything is saved: a refused start leaves the goal and the ceiling as they were.
            if (start && !goalIsPrompt(goal))
                return refused("not-a-prompt");
            // `/goal text /maxcost n` sets the ceiling first, so the turn already runs under it.
            if (options.budgetUsd !== undefined)
                await applyBudget(options.budgetUsd);
            await port.save({ goal });
            deps.changed();
            if (start)
                deps.startTurn(goal, by);
            return { status: "applied", ...(goal !== undefined ? { goal } : {}), started: start };
        },
    };
}
