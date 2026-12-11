import { joinReasons, unavailableReason } from "./refusal.js";
import { arenaSpecInputSchema, DEFAULT_CHECK_SECONDS, DEFAULT_MAX_COST_USD, DEFAULT_MAX_REQUESTS, DEFAULT_MINUTES, } from "./types.js";
export const DEFAULT_LANES = 3;
/** A race started without --models gets at least this many lanes when that many models can race. */
export const MIN_DEFAULT_LANES = 2;
/** How many models that can race a refusal names. */
export const RACEABLE_SHOWN = 5;
/** Validates a caller's spec (strict) and fills every cap: per lane defaults to the total split evenly. */
export function parseArenaSpec(input) {
    const parsed = arenaSpecInputSchema.safeParse(input);
    if (!parsed.success) {
        // Field paths only: a task or command may hold something private.
        const fields = [...new Set(parsed.error.issues.map((issue) => issue.path.join(".") || "(root)"))];
        return { ok: false, error: { code: "invalid-spec", fields, message: { en: `Invalid arena settings: ${fields.join(", ")}.`, es: `Ajustes de la arena no válidos: ${fields.join(", ")}.` } } };
    }
    const { caps = {}, ...rest } = parsed.data;
    const maxCostUsd = caps.maxCostUsd ?? DEFAULT_MAX_COST_USD;
    const lanes = rest.models.length;
    const spec = {
        ...rest,
        caps: {
            maxCostUsd,
            maxCostPerLaneUsd: caps.maxCostPerLaneUsd ?? Math.floor((maxCostUsd / lanes) * 1_000_000) / 1_000_000,
            maxRequests: caps.maxRequests ?? DEFAULT_MAX_REQUESTS,
            minutes: caps.minutes ?? DEFAULT_MINUTES,
            checkSeconds: caps.checkSeconds ?? DEFAULT_CHECK_SECONDS,
        },
    };
    return { ok: true, spec };
}
/** A live model an arena lane may use: listed, eligible and able to call tools. */
export function arenaCapable(model) {
    return model.eligible && model.supportsTools;
}
/**
 * Checks every model of the spec. `targets(ref)` is the gateway's resolution of a model name
 * (session-window.ts gatewayModelTargets): a lane is pinned only when it resolves to itself alone.
 */
export function modelProblems(models, live, targets) {
    const known = new Map(live.map((model) => [model.ref, model]));
    const unknown = models.filter((ref) => {
        const model = known.get(ref);
        return model === undefined || !arenaCapable(model);
    });
    if (unknown.length > 0) {
        const why = joinReasons(unknown.map((ref) => unavailableReason(ref, live, { needsTools: true })));
        return {
            code: "unknown-model",
            models: unknown,
            message: { en: `Not available for the arena: ${why.en}.`, es: `No disponible para la arena: ${why.es}.` },
            raceable: raceableModels(live),
        };
    }
    const loose = models.filter((ref) => {
        const resolved = targets(ref);
        return resolved.length !== 1 || resolved[0] !== ref;
    });
    if (loose.length === 0)
        return undefined;
    return {
        code: "not-pinnable",
        models: loose,
        message: {
            en: `These names are routes, not one exact model, so the lane could be answered by another model: ${loose.join(", ")}.`,
            es: `Estos nombres son rutas, no un modelo exacto, así que otro modelo podría responder en su carril: ${loose.join(", ")}.`,
        },
    };
}
/**
 * A paid model with a $0 cap (the arena's or its lane's) could not send a single request: refuse it
 * before starting instead of running a lane that silently does nothing.
 */
export function capProblems(spec, live) {
    if (spec.caps.maxCostUsd > 0 && spec.caps.maxCostPerLaneUsd > 0)
        return undefined;
    const paid = spec.models.filter((ref) => live.find((model) => model.ref === ref)?.isFree !== true);
    if (paid.length === 0)
        return undefined;
    const field = spec.caps.maxCostUsd > 0 ? "caps.maxCostPerLaneUsd" : "caps.maxCostUsd";
    return {
        code: "invalid-spec",
        fields: [field],
        message: {
            en: `A $0 cost cap leaves nothing for the paid models (${paid.join(", ")}): raise the cap or pick free models.`,
            es: `Un tope de $0 no deja nada para los modelos de pago (${paid.join(", ")}): sube el tope o elige modelos gratis.`,
        },
    };
}
/** Up to `count` eligible tool-capable models from different providers: free first, best coder first. */
export function pickDefaultModels(live, count = DEFAULT_LANES) {
    const ranked = live
        .filter((model) => arenaCapable(model) && model.keyState !== "local")
        .sort((a, b) => Number(b.isFree) - Number(a.isFree) || b.coding - a.coding || (a.ref < b.ref ? -1 : 1));
    const providers = new Set();
    const picked = [];
    for (const model of ranked) {
        if (picked.length >= count)
            break;
        if (providers.has(model.providerId))
            continue;
        providers.add(model.providerId);
        picked.push(model.ref);
    }
    return picked;
}
/**
 * The worst case for the confirmation. Caps are checked after each answer, so a request already in
 * flight when a cap is reached is still paid: the real total can pass the cap by one request per lane.
 */
export function estimateWorstCase(spec, live) {
    const lanes = spec.models.map((ref) => {
        const info = live.find((model) => model.ref === ref);
        const isFree = info?.isFree === true;
        return {
            model: ref,
            isFree,
            inputPer1M: info?.inputPer1M ?? 0,
            outputPer1M: info?.outputPer1M ?? 0,
            capUsd: isFree ? 0 : Math.min(spec.caps.maxCostPerLaneUsd, spec.caps.maxCostUsd),
        };
    });
    const paid = lanes.reduce((sum, lane) => sum + lane.capUsd, 0);
    const worstCaseUsd = Math.min(spec.caps.maxCostUsd, paid);
    return { worstCaseUsd, needsConfirmation: lanes.some((lane) => !lane.isFree) && worstCaseUsd > 0, lanes };
}
/**
 * A few models that can race now, for a refusal to offer: capable, never local (as the terminal's
 * default), in picker order.
 */
export function raceableModels(live, count = RACEABLE_SHOWN) {
    return live.filter((model) => arenaCapable(model) && model.keyState !== "local").sort(arenaPickerOrder).slice(0, count).map((model) => model.ref);
}
/** The order models are offered in (the web picker, the fill below): free first, then the coding score, then the shown name. */
export function arenaPickerOrder(a, b) {
    return Number(b.isFree) - Number(a.isFree) || b.coding - a.coding || a.displayName.localeCompare(b.displayName);
}
/**
 * The lanes a race starts with when no models are named, shared by `freevibe arena` and the web page so
 * the two cannot drift: one model per provider (pickDefaultModels); when that gives fewer than `minLanes`
 * (one ready provider, as on a fresh install with only the keyless free models), the best `minLanes`
 * distinct capable models in picker order instead. Without `fillWithPaid` that fill takes free models
 * only, and when fewer than `minLanes` free ones can race the base pick stands as it is (one lane, which
 * may be paid when its provider has no free model). Fewer come back only when fewer can race.
 */
export function defaultArenaModels(live, options) {
    const picked = pickDefaultModels(live);
    if (picked.length >= options.minLanes)
        return picked;
    const pool = live
        .filter((model) => arenaCapable(model) && (options.fillFromLocal || model.keyState !== "local") && (options.fillWithPaid || model.isFree))
        .sort(arenaPickerOrder);
    if (!options.fillWithPaid && pool.length < options.minLanes)
        return picked;
    return pool.slice(0, options.minLanes).map((model) => model.ref);
}
