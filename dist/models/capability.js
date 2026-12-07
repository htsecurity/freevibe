import { looseKey, splitMarketId } from "./market.js";
export const NEW_WINDOW_DAYS = 21;
export const EXPIRY_WINDOW_DAYS = 30;
const DAY_MS = 86_400_000;
/** Unmeasured models older than this lose part of their estimate: the market moved on. */
const STALE_ESTIMATE_DAYS = 270;
const STALE_ESTIMATE_FACTOR = 0.7;
/** A free model nobody benchmarked starts here (roughly the weakest measured free models). */
const UNMEASURED_FREE_PRIOR = 8;
/**
 * Price → intelligence prior used when the list has too few measured models to fit its own
 * (fitted on 71 measured paid models of the 2026-12-06 OpenRouter list: $1/M ≈ 30, $8/M ≈ 46).
 */
const DEFAULT_PRICE_LINE = { a: 29.9, b: 18.05 };
const CONFIDENCE = {
    measured: 1,
    arena: 0.8,
    family: 0.6,
    price: 0.4,
    none: 0.25,
};
const CODE_ARENA = "models:codecategories";
const AGENT_ARENAS = ["agents:fullstack", "agents:webapps"];
const DOMAIN_ARENAS = {
    web: ["models:website", "models:uicomponent", "agents:webapps", "agents:fullstack"],
    game: ["models:gamedev", "agents:agenticgamedev", "agents:godotgamedev"],
    mobile: ["agents:mobileapps", "agents:androidnative"],
    data: ["models:dataviz", "agents:spreadsheet"],
    "3d": ["models:3d", "agents:blender3d"],
};
/** Least-squares fit y = a + b·x; undefined with fewer than `minPoints` points or a flat x. */
function fitLine(points, minPoints = 5) {
    if (points.length < minPoints)
        return undefined;
    const n = points.length;
    const mx = points.reduce((s, [x]) => s + x, 0) / n;
    const my = points.reduce((s, [, y]) => s + y, 0) / n;
    let sxx = 0;
    let sxy = 0;
    for (const [x, y] of points) {
        sxx += (x - mx) ** 2;
        sxy += (x - mx) * (y - my);
    }
    if (sxx === 0)
        return undefined;
    const b = sxy / sxx;
    return { a: my - b * mx, b };
}
const apply = (line, x) => line.a + line.b * x;
const clampScore = (n) => Math.round(Math.max(0, Math.min(100, n)) * 10) / 10;
const mean = (values) => values.length === 0 ? undefined : values.reduce((s, v) => s + v, 0) / values.length;
/** Blended USD per 1M tokens, weighted like an agent turn (prompt-heavy). */
export function blendedPrice(m) {
    if (!m.price)
        return undefined;
    return (m.price.inputPer1M * 3 + m.price.outputPer1M) / 4;
}
const isFreePriced = (m) => m.price !== undefined && m.price.inputPer1M === 0 && m.price.outputPer1M === 0;
/** `vendor/line` with versions, sizes and dates removed: `z-ai/glm-5.3-flash` → `z-ai/glm-flash`. */
export function familyKey(id) {
    const { baseId, vendor } = splitMarketId(id);
    const last = baseId.split("/").at(-1) ?? baseId;
    const tokens = last
        .toLowerCase()
        .split(/[-_.]/u)
        .filter((t) => t.length > 0)
        .filter((t) => !/^\d+$/u.test(t))
        .filter((t) => !/^a?\d+(?:\.\d+)?[bmk]$/u.test(t))
        .filter((t) => !/^v?\d+(?:\.\d+)*$/u.test(t))
        .map((t) => t.replace(/\d+(?:\.\d+)*$/u, ""))
        .filter((t) => t.length > 0);
    return `${vendor}/${tokens.join("-")}`;
}
/** Billions of parameters stated in the id (`…-120b`, `…-550b-a55b` → 550). */
export function paramsFromId(id) {
    const match = /(?:^|[-_/])(\d+(?:\.\d+)?)b(?:$|[-_:])/iu.exec(id);
    return match?.[1] ? Number(match[1]) : undefined;
}
function calibrate(models) {
    const measured = models.filter((m) => typeof m.intelligence === "number" && !m.isAlias && !m.variant);
    const pairs = (pick) => measured.flatMap((m) => {
        const x = pick(m);
        return x === undefined ? [] : [[x, m.intelligence]];
    });
    const agentElo = (m) => mean(AGENT_ARENAS.flatMap((k) => (m.arena[k] !== undefined ? [m.arena[k]] : [])));
    const domain = new Map();
    for (const key of new Set(Object.values(DOMAIN_ARENAS).flat())) {
        const line = fitLine(pairs((m) => m.arena[key]));
        if (line)
            domain.set(key, line);
    }
    const paid = (m) => {
        const p = blendedPrice(m);
        return p !== undefined && p > 0 ? Math.log10(p) : undefined;
    };
    const codeElo = fitLine(pairs((m) => m.arena[CODE_ARENA]));
    const agent = fitLine(pairs(agentElo));
    const engineering = fitLine(pairs((m) => m.engineering));
    const price = fitLine(pairs(paid), 12) ?? DEFAULT_PRICE_LINE;
    return {
        ...(codeElo ? { codeElo } : {}),
        ...(agent ? { agentElo: agent } : {}),
        ...(engineering ? { engineering } : {}),
        ...(price ? { price } : {}),
        domain,
    };
}
function directEstimate(m, cal) {
    if (typeof m.intelligence === "number")
        return { general: m.intelligence, source: "measured" };
    const elo = m.arena[CODE_ARENA];
    if (elo !== undefined && cal.codeElo)
        return { general: apply(cal.codeElo, elo), source: "arena" };
    return undefined;
}
function priceEstimate(m, cal) {
    const p = blendedPrice(m);
    if (p !== undefined && p > 0 && cal.price)
        return { general: apply(cal.price, Math.log10(p)), source: "price" };
    return { general: UNMEASURED_FREE_PRIOR, source: "none" };
}
function codingFrom(m, general, cal, domain) {
    const parts = [general];
    if (m.engineering !== undefined && cal.engineering)
        parts.push(apply(cal.engineering, m.engineering));
    if (m.arena[CODE_ARENA] !== undefined && cal.codeElo)
        parts.push(apply(cal.codeElo, m.arena[CODE_ARENA]));
    const agent = mean(AGENT_ARENAS.flatMap((k) => (m.arena[k] !== undefined ? [m.arena[k]] : [])));
    if (agent !== undefined && cal.agentElo)
        parts.push(apply(cal.agentElo, agent));
    const base = mean(parts) ?? general;
    if (!domain)
        return base;
    const domainScores = DOMAIN_ARENAS[domain].flatMap((key) => {
        const line = cal.domain.get(key);
        const elo = m.arena[key];
        return line && elo !== undefined ? [apply(line, elo)] : [];
    });
    const domainScore = mean(domainScores);
    return domainScore === undefined ? base : base * 0.65 + domainScore * 0.35;
}
/**
 * Computes signals for every market model. Variants (`:free`, `:tee`) and aliases inherit the
 * measurements of their base model when they have none of their own.
 */
export function analyzeMarket(models, options) {
    const cal = calibrate(models);
    const byBase = new Map();
    for (const m of models)
        if (!m.isAlias && !m.variant)
            byBase.set(m.baseId, m);
    const byLooseBase = new Map();
    for (const m of byBase.values())
        byLooseBase.set(looseKey(m.baseId), m);
    // Pass 1: direct measurements (own, or inherited from the base model of a variant/alias).
    const drafts = new Map();
    for (const m of models) {
        const own = directEstimate(m, cal);
        const base = byBase.get(m.baseId) ?? byLooseBase.get(looseKey(m.baseId));
        const inherited = !own && base && base !== m ? directEstimate(base, cal) : undefined;
        const draft = own ?? inherited;
        if (draft)
            drafts.set(m.id, draft);
    }
    // Pass 2: family siblings for the rest, then a price prior.
    const direct = new Set(drafts.keys());
    const families = new Map();
    for (const m of models) {
        const key = familyKey(m.id);
        families.set(key, [...(families.get(key) ?? []), m]);
    }
    for (const m of models) {
        if (drafts.has(m.id))
            continue;
        const siblings = (families.get(familyKey(m.id)) ?? []).filter((s) => s !== m && direct.has(s.id));
        const created = m.createdMs ?? 0;
        const older = siblings.filter((s) => (s.createdMs ?? 0) <= created).sort((a, b) => (b.createdMs ?? 0) - (a.createdMs ?? 0))[0];
        const newer = siblings.filter((s) => (s.createdMs ?? 0) > created);
        let draft;
        if (older)
            draft = { general: drafts.get(older.id)?.general ?? 0, source: "family" };
        else if (newer.length > 0)
            draft = { general: Math.min(...newer.map((s) => drafts.get(s.id)?.general ?? 0)) - 3, source: "family" };
        else
            draft = priceEstimate(m, cal);
        if (draft.source !== "family") {
            // A free model and its paid twin are the same weights: keep the price prior off the free one.
            draft = isFreePriced(m) && draft.source === "price" ? { general: UNMEASURED_FREE_PRIOR, source: "none" } : draft;
        }
        const ageDays = m.createdMs ? (options.now - m.createdMs) / DAY_MS : Number.POSITIVE_INFINITY;
        const aged = ageDays > STALE_ESTIMATE_DAYS ? { ...draft, general: draft.general * STALE_ESTIMATE_FACTOR } : draft;
        drafts.set(m.id, aged);
    }
    const out = new Map();
    for (const m of models) {
        const draft = drafts.get(m.id) ?? { general: UNMEASURED_FREE_PRIOR, source: "none" };
        const general = clampScore(draft.general);
        const base = byBase.get(m.baseId);
        const codingSource = m.engineering !== undefined || Object.keys(m.arena).length > 0 || !base ? m : base;
        const coding = clampScore(codingFrom(codingSource, general, cal, options.domain));
        const paramsB = paramsFromId(m.baseId);
        out.set(m.id, {
            capability: { general, coding, confidence: CONFIDENCE[draft.source], source: draft.source },
            flags: {
                isNew: m.createdMs !== undefined && options.now - m.createdMs <= NEW_WINDOW_DAYS * DAY_MS && options.now >= m.createdMs,
                expiresSoon: m.expiresMs !== undefined && m.expiresMs - options.now <= EXPIRY_WINDOW_DAYS * DAY_MS,
                superseded: false,
            },
            ...(paramsB !== undefined ? { paramsB } : {}),
        });
    }
    // Supersession: a newer sibling at least as capable that costs no more.
    for (const m of models) {
        const self = out.get(m.id);
        const myCreated = m.createdMs;
        if (!self || myCreated === undefined)
            continue;
        const myPrice = blendedPrice(m);
        const siblings = families.get(familyKey(m.id)) ?? [];
        const beaten = siblings.some((s) => {
            if (s === m || s.isAlias || s.createdMs === undefined || s.createdMs <= myCreated)
                return false;
            const other = out.get(s.id);
            const theirPrice = blendedPrice(s);
            if (!other || theirPrice === undefined || myPrice === undefined)
                return false;
            return other.capability.general >= self.capability.general - 1 && theirPrice <= myPrice * 1.25;
        });
        if (beaten)
            out.set(m.id, { ...self, flags: { ...self.flags, superseded: true } });
    }
    return out;
}
