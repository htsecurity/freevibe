import { estimateCacheSavingsUsd, estimateCallCostUsd, estimateCallCostUsdCached, freeByRequestedModel, modelCostProfile } from "./orchestrator/pricing.js";
/** Rows priced from the table, cache writes included, when no price function is given (the app passes the meter's). */
const tableCost = (usage) => freeByRequestedModel(usage.provider, usage.model, usage.requested) ? 0 : estimateCallCostUsdCached(`${usage.provider}/${usage.model}`, usage.promptTokens, usage.completionTokens, usage.cachedTokens, usage.cacheWriteTokens ?? 0);
/** A loop counts as resolved when no new trigger comes within this many steps. */
const LOOP_RESOLVED_STEPS = 5;
export class SessionStatsTracker {
    #startedAt;
    #rows = new Map();
    #tools = new Map();
    #files = new Set();
    #turns = 0;
    #linesAdded = 0;
    #linesRemoved = 0;
    #commandsRun = 0;
    #subtasksRun = 0;
    #advisorCalls = 0;
    #webCalls = 0;
    #loopsDetected = 0;
    #loopsResolved = 0;
    /** Steps since the last unresolved trigger; undefined when none is pending. */
    #stepsSinceLoop;
    #providerSwitches = 0;
    #baselineRef;
    /** The app's spend meter total: the snapshot reports it so the footer and /estadisticas agree. */
    #spentUsd;
    /** Prices each row: the app passes the meter's own costOfCall, so the rows add up to the meter. */
    #costOf;
    constructor(now = Date.now(), spentUsd, costOf = tableCost) {
        this.#startedAt = now;
        this.#spentUsd = spentUsd;
        this.#costOf = costOf;
    }
    setBaselineModel(ref) {
        this.#baselineRef = ref;
    }
    recordRequest(input) {
        const ref = `${input.provider}/${input.model}`;
        // Free by its own price, or asked of a model known to be free and served by one with no paid price.
        const ownFree = modelCostProfile(ref).isFree;
        const routedFree = !ownFree && freeByRequestedModel(input.provider, input.model, input.requested);
        // A model reached through a free router and the same model asked for directly are two rows (one is free).
        const key = `${input.role}\0${ref}${routedFree ? "\0free" : ""}`;
        const cached = Math.max(0, Math.min(input.cachedTokens ?? 0, input.promptTokens));
        const cost = this.#costOf({
            provider: input.provider,
            model: input.model,
            ...(input.requested === undefined ? {} : { requested: input.requested }),
            promptTokens: input.promptTokens,
            completionTokens: input.completionTokens,
            cachedTokens: cached,
            ...(input.cacheWriteTokens === undefined ? {} : { cacheWriteTokens: input.cacheWriteTokens }),
            ...(input.costUsd === undefined ? {} : { costUsd: input.costUsd }),
        });
        const existing = this.#rows.get(key);
        if (existing) {
            existing.requests += 1;
            existing.promptTokens += input.promptTokens;
            existing.completionTokens += input.completionTokens;
            existing.cachedTokens += cached;
            existing.tokensEstimated ||= input.estimated;
            existing.reasoningChars += input.reasoningChars ?? 0;
            existing.totalLatencyMs += Math.max(0, input.latencyMs);
            existing.costUsd += cost;
        }
        else {
            this.#rows.set(key, {
                ref,
                provider: input.provider,
                model: input.model,
                ...(input.requested === undefined ? {} : { requested: input.requested }),
                role: input.role,
                requests: 1,
                promptTokens: input.promptTokens,
                completionTokens: input.completionTokens,
                cachedTokens: cached,
                tokensEstimated: input.estimated,
                reasoningChars: input.reasoningChars ?? 0,
                totalLatencyMs: Math.max(0, input.latencyMs),
                costUsd: cost,
                isFree: ownFree || routedFree,
            });
        }
    }
    /** One `request-done` (the loop's, or a subtask child's) as a row: the same numbers the meter billed. */
    recordRequestDone(event, role) {
        this.recordRequest({
            provider: event.origin.provider,
            model: event.origin.served ?? event.origin.model,
            ...(event.origin.served === undefined ? {} : { requested: event.origin.model }),
            role,
            promptTokens: event.promptTokens,
            completionTokens: event.completionTokens,
            cachedTokens: event.cachedTokens,
            ...(event.cacheWriteTokens === undefined ? {} : { cacheWriteTokens: event.cacheWriteTokens }),
            ...(event.costUsd === undefined ? {} : { costUsd: event.costUsd }),
            estimated: event.estimated,
            reasoningChars: event.reasoningChars,
            latencyMs: event.latencyMs,
        });
    }
    observeEvent(event) {
        switch (event.type) {
            case "request-done":
                this.recordRequestDone(event, "coder");
                break;
            case "tool-end": {
                const name = event.name ?? "tool";
                this.#tools.set(name, (this.#tools.get(name) ?? 0) + 1);
                if (name === "web_search" || name === "web_fetch")
                    this.#webCalls += 1;
                if (event.result.diff) {
                    this.#files.add(event.result.diff.path);
                    this.#linesAdded += event.result.diff.added;
                    this.#linesRemoved += event.result.diff.removed;
                }
                if (event.result.command && !event.declined)
                    this.#commandsRun += 1;
                break;
            }
            case "advisor":
                this.#advisorCalls += 1;
                break;
            case "subtask-end":
                this.#subtasksRun += 1;
                break;
            case "notice":
                if (event.notice.kind === "loop-detected")
                    this.#loopDetected();
                if (event.notice.kind === "provider-switch")
                    this.#providerSwitches += 1;
                break;
            case "step-start":
                this.#loopStep();
                break;
            case "turn-end":
                this.#turns += 1;
                this.#loopTurnEnded(event.summary.stoppedBy === "done");
                break;
            default:
                break;
        }
    }
    /** A new trigger: the pending one (if any) was not resolved. */
    #loopDetected() {
        this.#loopsDetected += 1;
        this.#stepsSinceLoop = 0;
    }
    #loopStep() {
        if (this.#stepsSinceLoop === undefined)
            return;
        this.#stepsSinceLoop += 1;
        if (this.#stepsSinceLoop < LOOP_RESOLVED_STEPS)
            return;
        this.#loopsResolved += 1;
        this.#stepsSinceLoop = undefined;
    }
    /** A turn that ends done resolves the pending trigger; one that ends otherwise leaves it unresolved. */
    #loopTurnEnded(done) {
        if (this.#stepsSinceLoop === undefined)
            return;
        if (done)
            this.#loopsResolved += 1;
        this.#stepsSinceLoop = undefined;
    }
    snapshot(options) {
        const now = options.now ?? Date.now();
        const rows = [...this.#rows.values()].sort((a, b) => b.requests - a.requests || b.costUsd - a.costUsd);
        let totalRequests = 0;
        let totalPromptTokens = 0;
        let totalCompletionTokens = 0;
        let totalCachedTokens = 0;
        let cacheSavingsUsd = 0;
        let totalReasoningChars = 0;
        let totalLatencyMs = 0;
        let totalCostUsd = 0;
        let hypotheticalFlagshipUsd = 0;
        const baseline = this.#baselineRef ?? rows.find((r) => !r.isFree)?.ref;
        for (const r of rows) {
            totalRequests += r.requests;
            totalPromptTokens += r.promptTokens;
            totalCompletionTokens += r.completionTokens;
            totalCachedTokens += r.cachedTokens;
            // A free row saved no money through the cache, whatever the served model's list price would be.
            cacheSavingsUsd += r.isFree ? 0 : estimateCacheSavingsUsd(r.ref, r.promptTokens, r.cachedTokens);
            totalReasoningChars += r.reasoningChars;
            totalLatencyMs += r.totalLatencyMs;
            totalCostUsd += r.costUsd;
            if (baseline) {
                hypotheticalFlagshipUsd += estimateCallCostUsd(baseline, r.promptTokens, r.completionTokens);
            }
        }
        // One counter: with the app's meter the total is what /maxcost counts (advisor consults included).
        totalCostUsd = this.#spentUsd?.() ?? totalCostUsd;
        return {
            startedAt: this.#startedAt,
            elapsedMs: Math.max(0, now - this.#startedAt),
            turns: this.#turns,
            totalRequests,
            totalPromptTokens,
            totalCompletionTokens,
            totalCachedTokens,
            cacheSavingsUsd,
            totalReasoningChars,
            avgLatencyMs: totalRequests > 0 ? Math.round(totalLatencyMs / totalRequests) : 0,
            totalCostUsd,
            estimatedSavingsUsd: Math.max(0, hypotheticalFlagshipUsd - totalCostUsd),
            ...(options.budgetUsd !== undefined ? { budgetUsd: options.budgetUsd } : {}),
            effort: options.effort,
            filesEdited: this.#files.size,
            linesAdded: this.#linesAdded,
            linesRemoved: this.#linesRemoved,
            commandsRun: this.#commandsRun,
            subtasksRun: this.#subtasksRun,
            advisorCalls: this.#advisorCalls,
            webCalls: this.#webCalls,
            loopsDetected: this.#loopsDetected,
            loopsResolved: this.#loopsResolved,
            loopsBroken: this.#loopsDetected,
            providerSwitches: this.#providerSwitches,
            byModel: rows.map((r) => ({ ...r })),
            byTool: Object.fromEntries(this.#tools),
        };
    }
}
