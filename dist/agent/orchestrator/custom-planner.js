import { z } from "zod";
import { analyzeMarket } from "../../models/capability.js";
import { discoverAllReadyModels, lastMarketIndex, unconnectedFreeOptions } from "../../providers/live-catalog.js";
import { readyProviders } from "../../providers/readiness.js";
import { AGENT_ROLES, autoAssignRoles } from "./roles.js";
import { optimizeLiveTeam, planModeOf } from "./live-scoring.js";
import { formatModelPrice, projectSessionBudget } from "./pricing.js";
const EFFORT_ES = { low: "bajo", medium: "medio", high: "alto", max: "máx" };
const roleText = z.string().max(200).optional();
const llmPlanSchema = z.object({
    title: z.string().min(1).max(90),
    summary: z.string().min(1).max(320),
    assignments: z.object({
        architect: z.string().optional(),
        coder: z.string().optional(),
        advisor: z.string().optional(),
        worker: z.string().optional(),
        reviewer: z.string().optional(),
    }).default({}),
    roleNotes: z.object({ architect: roleText, coder: roleText, advisor: roleText, worker: roleText, reviewer: roleText }).default({}),
    recommendations: z.array(z.string().min(1).max(220)).max(4).default([]),
});
/** Cleans accidentally duplicated pasted commands (e.g. "/plan-uso foo/plan-uso foo"). */
export function cleanPlanPrompt(raw) {
    const text = raw.trim();
    const stripped = text.replace(/^\/plan-uso\s+/u, "").trim();
    if (!stripped.includes("/plan-uso"))
        return stripped;
    const parts = stripped.split(/\/plan-uso\s+/u).map((part) => part.trim()).filter(Boolean);
    if (parts.length === 0)
        return stripped;
    const unique = [];
    for (const part of parts)
        if (!unique.includes(part))
            unique.push(part);
    return unique[0] ?? stripped;
}
const WHOLE_DAY = /(?:todo el d[ií]a|durante el d[ií]a|un d[ií]a entero|d[ií]a entero|d[ií]a completo|all day|whole day|full day|jornada)/iu;
const HALF_DAY = /(?:toda la tarde|esta tarde|por la tarde|afternoon|toda la ma[nñ]ana|morning)/iu;
const NIGHT = /(?:toda la noche|esta noche|night)/iu;
/** From now until the evening: an afternoon plus a bit. */
const UNTIL_NIGHT = /(?:hasta la noche|hasta por la noche|until (?:the )?evening|until tonight)/iu;
/** A number right after a spending word is a budget even without a currency sign ("gastar 20"). */
const BARE_BUDGET = /(?:gastar|gasto|tope|presupuesto|m[aá]ximo|l[ií]mite|budget|spend|cap)\s+(?:de\s+|unos\s+|menos de\s+|como mucho\s+|under\s+|of\s+|max\s+)?(\d+(?:[.,]\d+)?)(?![\d.,]*\s*(?:h\b|hs\b|horas?|hours?|min))/iu;
const FREE_ONLY = /(?:(?:^|[\s¿¡,(])(?:solo|s[oó]lo|[uú]nicamente|only|just)\s[^.,;]{0,30}\b(?:gratis|gratuitos?|free)\b|\bfree only\b|\b0\s*[$€]|sin gastar|cero euros|cero d[oó]lares|gratuitos? solo)/iu;
const NO_CHINESE = /(?:\b(?:sin|nada de|ning[uú]n|ningunos?|evita|evitar|excepto|menos)\s+(?:modelos?\s+)?chin|\bno\s+(?:quiero\s+)?(?:modelos?\s+)?chin|\bno chinese|\bwithout chinese|\bavoid chinese)/iu;
const QUICK = /(?:un rato|r[aá]pido|quick|a bit)/iu;
function parseHours(lower) {
    const explicit = /(\d+(?:[.,]\d+)?)\s*(?:h\b|hs\b|horas?\b|hours?\b)/iu.exec(lower);
    if (explicit?.[1])
        return Math.max(0.5, Math.min(24, Number(explicit[1].replace(",", "."))));
    if (WHOLE_DAY.test(lower))
        return 8;
    if (UNTIL_NIGHT.test(lower))
        return 6;
    if (NIGHT.test(lower))
        return 5;
    if (HALF_DAY.test(lower))
        return 4;
    if (QUICK.test(lower))
        return 1.5;
    return 4;
}
function parseDomain(lower) {
    if (/(?:juego|videojuego|\bgame|gamedev|godot|unity|phaser)/iu.test(lower))
        return "game";
    if (/(?:m[oó]vil|android|\bios\b|iphone|react native|flutter|mobile)/iu.test(lower))
        return "mobile";
    if (/(?:\b3d\b|three\.?js|blender|webgl)/iu.test(lower))
        return "3d";
    if (/(?:dashboard|gr[aá]fic|datos|data viz|dataviz|analytics|excel|spreadsheet)/iu.test(lower))
        return "data";
    if (/(?:\bweb\b|landing|p[aá]gina|website|frontend|next\.?js|react)/iu.test(lower))
        return "web";
    return undefined;
}
export function parseBudgetHints(rawPrompt) {
    const prompt = cleanPlanPrompt(rawPrompt);
    const lower = prompt.toLowerCase();
    const moneyMatch = /(?:\$|€|usd|eur)?\s*(\d+(?:[.,]\d+)?)\s*(?:\$|€|usd|eur|d[oó]lares|euros|pavos)/iu.exec(prompt)
        ?? /(?:\$|€)\s*(\d+(?:[.,]\d+)?)/iu.exec(prompt)
        ?? BARE_BUDGET.exec(prompt);
    const parsedBudget = moneyMatch?.[1] !== undefined ? Number(moneyMatch[1].replace(",", ".")) : undefined;
    const budgetUsd = parsedBudget !== undefined && Number.isFinite(parsedBudget) ? parsedBudget : undefined;
    const hours = parseHours(lower);
    const wantsFreeOnly = FREE_ONLY.test(lower) || budgetUsd === 0;
    const excludeChinese = NO_CHINESE.test(lower);
    const wantsChineseOk = !excludeChinese && /(?:chinos?|chinese)/iu.test(lower);
    const wantsCheapPremium = /(?:barat[oa]s?|econ[oó]mic[oa]s?|\bcheap|calidad[- ]precio|value|premium barat)/iu.test(lower);
    const wantsBest = /(?:mejor(?:es)?|m[aá]xim[ao]|\bbest\b|\btop\b|calidad|\bpro\b|premium|arquitectura|complej[oa]s?|dif[ií]cil|serio|producci[oó]n|profesional)/iu.test(lower);
    const wantsFast = /(?:r[aá]pid[oa]s?|\bfast\b|veloz)/iu.test(lower);
    const preference = wantsFreeOnly
        ? "free-first"
        : wantsBest && !wantsCheapPremium && (budgetUsd === undefined || budgetUsd >= 5)
            ? "best-quality"
            : "balanced";
    const effort = wantsFast && !wantsBest
        ? "low"
        : wantsBest
            ? (budgetUsd !== undefined && budgetUsd < 3 ? "medium" : "high")
            : "medium";
    const domain = parseDomain(lower);
    return {
        ...(budgetUsd !== undefined ? { budgetUsd } : {}),
        hours,
        preference,
        effort,
        wantsCheapPremium,
        wantsChineseOk,
        excludeChinese,
        wantsFreeOnly,
        ...(domain ? { domain } : {}),
    };
}
function preferencesOf(hints) {
    const lower = hints.effort === "max" ? "high" : hints.effort === "high" ? "medium" : "low";
    return {
        preference: hints.preference,
        ...(hints.budgetUsd !== undefined ? { budgetUsd: hints.budgetUsd } : {}),
        wantsCheapPremium: hints.wantsCheapPremium,
        wantsChineseOk: hints.wantsChineseOk,
        wantsFreeOnly: hints.wantsFreeOnly,
        hours: hints.hours,
        // A lower effort is only worth considering when a budget forces a trade-off.
        efforts: hints.effort === lower || hints.budgetUsd === undefined ? [hints.effort] : [hints.effort, lower],
    };
}
/** Re-scores coding strength for a task domain (games, web, mobile…) from the domain arenas. */
function withDomain(models, domain, now) {
    const market = lastMarketIndex();
    if (!domain || !market)
        return models;
    const signals = analyzeMarket(market.models, { now, domain });
    return models.map((m) => {
        const s = m.marketId ? signals.get(m.marketId) : undefined;
        return s ? { ...m, coding: s.capability.coding } : m;
    });
}
function hasMarketSignals(models) {
    return models.some((m) => m.capabilitySource !== "none");
}
function detailOf(m, projectedUsd, lang) {
    if (!m)
        return undefined;
    return {
        ref: m.ref,
        name: m.displayName,
        general: Math.round(m.general),
        coding: Math.round(m.coding),
        source: m.capabilitySource,
        isNew: m.isNew,
        isFree: m.isFree,
        priceLabel: formatModelPrice(m, lang),
        projectedUsd,
        ...(m.createdMs !== undefined ? { createdMs: m.createdMs } : {}),
        ...(m.programmingRank !== undefined ? { programmingRank: m.programmingRank } : {}),
    };
}
function roleDetailsOf(assignments, projection, models, lang) {
    const byRef = new Map(models.map((m) => [m.ref, m]));
    const out = {};
    for (const role of AGENT_ROLES) {
        const ref = assignments[role];
        const usd = projection.roles.find((r) => r.role === role)?.projectedUsd ?? 0;
        const detail = ref ? detailOf(byRef.get(ref), usd, lang) : undefined;
        if (detail)
            out[role] = detail;
    }
    return out;
}
/** Newest strong models the user can call right now (for the "new this month" line). */
function newestStrong(models) {
    return models
        .filter((m) => m.isNew && m.eligible && m.supportsTools && m.capabilitySource !== "none")
        .sort((a, b) => (b.createdMs ?? 0) - (a.createdMs ?? 0) || b.general - a.general)
        .slice(0, 4)
        .map((m) => m.ref);
}
/** A free model of an unconnected provider is worth suggesting for a role when it is about as good and saves money, or clearly better. */
const TIP_SAME_QUALITY_MARGIN = 2;
const TIP_BETTER_MARGIN = 5;
const TIP_MIN_SAVING_USD = 0.05;
const MAX_TIPS = 2;
const TIP_ROLE_NAME = {
    coder: { es: "de programador", en: "the coding" },
    architect: { es: "de arquitecto", en: "the architect role" },
    worker: { es: "las subtareas", en: "subtasks" },
    advisor: { es: "de asesor", en: "the advisor role" },
};
function connectTipFor(option, role, current, es) {
    if (!current)
        return undefined;
    const usesCoding = role === "coder" || role === "worker";
    const score = Math.round(usesCoding ? option.coding : option.general);
    const now = usesCoding ? current.coding : current.general;
    const saves = current.isFree ? 0 : current.projectedUsd;
    const sameAndCheaper = score >= now - TIP_SAME_QUALITY_MARGIN && saves >= TIP_MIN_SAVING_USD;
    const clearlyBetter = score >= now + TIP_BETTER_MARGIN && saves === 0;
    if (!sameAndCheaper && !clearlyBetter)
        return undefined;
    const roleName = es ? TIP_ROLE_NAME[role].es : TIP_ROLE_NAME[role].en;
    const why = sameAndCheaper
        ? (es ? `ahorras ~$${saves.toFixed(2)}` : `saves ~$${saves.toFixed(2)}`)
        : (es ? `mejor que el actual (★${now})` : `better than the current one (★${now})`);
    const text = es
        ? `Conecta ${option.providerName} gratis (/apis ${option.providerId}): ${option.displayName} (★${score}) haría ${roleName} a $0; ${why}.`
        : `Connect free ${option.providerName} (/apis ${option.providerId}): ${option.displayName} (★${score}) could run ${roleName} at $0; ${why}.`;
    return { gain: sameAndCheaper ? saves * 10 : score - now, text };
}
/**
 * Suggests connecting an API only when the data says it would help this plan: OpenRouter when it
 * is missing (the whole market at real prices), and a free-tier provider when one of its free
 * models matches or beats a fast role of the plan. Nothing is suggested when nothing is gained.
 */
function suggestMissingApis(ctx, hints, details, lang, now) {
    const readyIds = new Set(readyProviders(ctx).map((p) => p.id));
    const es = lang === "es";
    const tips = [];
    if (!readyIds.has("openrouter") && !hints.wantsFreeOnly) {
        tips.push(es
            ? "Conecta OpenRouter (/apis openrouter): con una clave accedes a todo el mercado de modelos, nuevos incluidos, con precio real."
            : "Connect OpenRouter (/apis openrouter): one key reaches the whole model market, new releases included, at real prices.");
    }
    const best = new Map();
    for (const option of unconnectedFreeOptions(ctx, now)) {
        for (const role of ["coder", "architect", "worker", "advisor"]) {
            const tip = connectTipFor(option, role, details[role], es);
            const kept = best.get(option.providerId);
            if (tip && (!kept || tip.gain > kept.gain))
                best.set(option.providerId, tip);
        }
    }
    const ranked = [...best.values()].sort((a, b) => b.gain - a.gain).map((t) => t.text);
    return [...tips, ...ranked].slice(0, MAX_TIPS);
}
function defaultNotes(lang) {
    const es = lang === "es";
    return {
        // What the role does today: the last link of the fallback chain and the escalation target (loop.ts).
        architect: es ? "Entra cuando el programador se atasca con un bug difícil." : "Takes over when the coder gets stuck on a hard bug.",
        coder: es ? "Escribe y edita el código con herramientas." : "Writes and edits code with tools.",
        advisor: es ? "Segunda opinión rápida y corta los bucles." : "Fast second opinion, breaks loops.",
        worker: es ? "Subtareas: explorar, tests y búsqueda." : "Subtasks: exploring, tests, search.",
        reviewer: es ? "Revisa el diff final y busca regresiones." : "Reviews the final diff for regressions.",
    };
}
function buildDataPlan(ctx, liveModels, req, now) {
    const hints = parseBudgetHints(req.prompt);
    const es = req.lang === "es";
    const allowed = hints.excludeChinese ? liveModels.filter((m) => !m.isChinese) : liveModels;
    const models = withDomain(allowed, hints.domain, now);
    const prefs = preferencesOf(hints);
    const optimized = hasMarketSignals(models) ? optimizeLiveTeam(models, prefs) : undefined;
    const assignments = optimized?.assignments ?? autoAssignRoles(ctx, { localInfo: req.localInfo, preference: hints.preference });
    const effort = optimized?.effort ?? hints.effort;
    const projection = projectSessionBudget(assignments, { hours: hints.hours, effort });
    const overBudget = hints.budgetUsd !== undefined && projection.totalUsd > hints.budgetUsd;
    const budgetLabel = hints.budgetUsd !== undefined ? `≤ $${hints.budgetUsd}` : es ? "sin tope" : "no cap";
    const paidAvailable = models.some((m) => !m.isFree);
    const market = lastMarketIndex();
    const recommendations = [
        es
            ? `Esfuerzo ${EFFORT_ES[effort]} para ~${projection.hours} h; súbelo a máx solo en bugs críticos (/esfuerzo).`
            : `Effort ${effort} for ~${projection.hours} h; raise to max only for tough bugs (/effort).`,
        ...(projection.totalUsd > 0
            ? [es
                    ? `Pon un tope duro con /maxcost ${hints.budgetUsd ?? Math.ceil(projection.totalUsd * 1.5)}: la sesión se para antes de pasarse.`
                    : `Set a hard cap with /maxcost ${hints.budgetUsd ?? Math.ceil(projection.totalUsd * 1.5)}: the session stops before going over.`]
            : []),
        ...(!paidAvailable && hints.budgetUsd !== undefined && hints.budgetUsd > 0
            ? [es
                    ? "Solo veo modelos gratis en tus APIs; conecta OpenRouter (/apis) para usar los modelos de pago baratos y los nuevos."
                    : "Only free models on your APIs; connect OpenRouter (/apis) for cheap paid models and new releases."]
            : []),
        ...(!market
            ? [es
                    ? "Sin datos de mercado (sin conexión): el reparto usa el catálogo incluido y puede estar desfasado."
                    : "No market data (offline): roles come from the bundled catalog and may be dated."]
            : []),
    ];
    const details = roleDetailsOf(assignments, projection, models, req.lang);
    const result = {
        source: optimized ? "data" : "fallback",
        // No planner model was asked (the quick plan): the title says so instead of calling it custom.
        title: req.transport === undefined
            ? (es ? `Plan rápido (${budgetLabel} · ${projection.hours} h)` : `Quick plan (${budgetLabel} · ${projection.hours} h)`)
            : (es ? `Plan a medida (${budgetLabel} · ${projection.hours} h)` : `Custom plan (${budgetLabel} · ${projection.hours} h)`),
        summary: es
            ? `${models.length} modelos analizados en ${readyProviders(ctx).length} API(s) por fecha, benchmarks y precio.`
            : `${models.length} models ranked across ${readyProviders(ctx).length} API(s) by release date, benchmarks and price.`,
        ...(hints.budgetUsd !== undefined ? { budgetUsd: hints.budgetUsd } : {}),
        hours: projection.hours,
        effort,
        preference: hints.preference,
        assignments,
        roleNotes: defaultNotes(req.lang),
        roleDetails: details,
        recommendations,
        missingApiTips: suggestMissingApis(ctx, hints, details, req.lang, now),
        projection,
        scannedModelsCount: models.length,
        newModels: newestStrong(models),
        ...(market ? { marketAsOf: market.fetchedAt } : {}),
        ...(hints.domain ? { domain: hints.domain } : {}),
        overBudget,
    };
    return { result, models, prefs };
}
function extractJsonObject(raw) {
    const start = raw.indexOf("{");
    const end = raw.lastIndexOf("}");
    if (start === -1 || end <= start)
        return undefined;
    try {
        return JSON.parse(raw.slice(start, end + 1));
    }
    catch {
        return undefined;
    }
}
/** The few best options per role the LLM may choose from (all already within the user's means). */
function shortlistFor(models, prefs, chosen) {
    const mode = planModeOf(prefs);
    const usable = models.filter((m) => m.eligible && (mode !== "free-only" || m.isFree));
    const out = new Map();
    for (const role of AGENT_ROLES) {
        const needsTools = role !== "advisor";
        const fast = role === "advisor" || role === "worker";
        const pool = usable
            .filter((m) => (!needsTools || m.supportsTools) && (!fast || m.isFree || (m.inputPer1M * 3 + m.outputPer1M) / 4 <= 1))
            .sort((a, b) => (role === "coder" || role === "worker" ? b.coding - a.coding : b.general - a.general))
            .slice(0, 6);
        const current = models.find((m) => m.ref === chosen[role]);
        out.set(role, current && !pool.includes(current) ? [current, ...pool.slice(0, 5)] : pool);
    }
    return out;
}
const LLM_TIMEOUT_MS = 25_000;
async function refineWithLlm(req, data) {
    if (!req.transport || !req.plannerModel)
        return undefined;
    const base = data.result;
    const shortlist = shortlistFor(data.models, data.prefs, base.assignments);
    const describe = (m) => {
        const age = m.createdMs !== undefined ? new Date(m.createdMs).toISOString().slice(0, 10) : "?";
        const tags = [m.isFree ? "free" : "paid", ...(m.isNew ? ["new"] : []), ...(m.reasoning ? ["reasoning"] : [])].join(",");
        return `${m.ref} "${m.displayName}" [${formatModelPrice(m, "en")}/1M, released=${age}, intelligence=${Math.round(m.general)}, coding=${Math.round(m.coding)} (${m.capabilitySource}), ${tags}]`;
    };
    const options = AGENT_ROLES.map((role) => `${role} (current pick: ${base.assignments[role] ?? "none"}):\n${(shortlist.get(role) ?? []).map((m) => `  - ${describe(m)}`).join("\n")}`).join("\n");
    const system = [
        "You are freevibe's model strategist. A data optimizer already chose one model per role from live market data (release date, Artificial Analysis intelligence index, Design Arena coding Elo, live price) within the user's budget.",
        "Keep its picks unless the user's request clearly calls for another option FROM THE SAME ROLE LIST (e.g. they asked for Chinese models, a specific vendor, or a domain). Never invent a model id.",
        `Write title, summary, roleNotes (one short clause per role: why this model) and up to 3 recommendations in ${req.lang === "es" ? "natural Spanish (Spain)" : "concise English"}. Mention concrete model names, not generic praise.`,
        "In the prose, call models by their quoted display name, never by their id. Prices are in US dollars ($). Do not repeat the per-role data the card already shows.",
        ...(req.lang === "es" ? ["En el texto, los roles se llaman arquitecto, programador, asesor, subtareas y revisor (nunca architect, coder, advisor, worker ni reviewer)."] : []),
        'Reply ONLY with one JSON object: {"title":"...","summary":"...","assignments":{"architect":"...","coder":"...","advisor":"...","worker":"...","reviewer":"..."},"roleNotes":{"architect":"...",...},"recommendations":["..."]}',
    ].join("\n");
    const user = [
        `User request: ${cleanPlanPrompt(req.prompt)}`,
        `Session: ${base.hours} h, effort ${base.effort}, budget ${base.budgetUsd !== undefined ? `$${base.budgetUsd}` : "none"}, optimizer estimate $${base.projection.totalUsd.toFixed(2)}.`,
        "",
        "OPTIONS PER ROLE (only these ids are allowed):",
        options,
    ].join("\n");
    const request = {
        model: req.plannerModel,
        stream: false,
        messages: [
            { role: "system", content: system },
            { role: "user", content: user },
        ],
    };
    let text = "";
    try {
        const signal = req.signal ?? AbortSignal.timeout(LLM_TIMEOUT_MS);
        for await (const event of req.transport.send(request, signal)) {
            if (event.type === "finish")
                text = event.text.trim();
            else if (event.type === "error")
                return undefined;
        }
    }
    catch {
        return undefined;
    }
    const parsed = llmPlanSchema.safeParse(extractJsonObject(text));
    if (!parsed.success)
        return undefined;
    const data2 = parsed.data;
    const allowed = (role, ref) => ref && (shortlist.get(role) ?? []).some((m) => m.ref === ref) ? ref : base.assignments[role];
    const assignments = Object.fromEntries(AGENT_ROLES.map((role) => [role, allowed(role, data2.assignments[role])]));
    const projection = projectSessionBudget(assignments, { hours: base.hours, effort: base.effort });
    // The LLM may only refine within the budget the user set.
    const within = base.budgetUsd === undefined || projection.totalUsd <= base.budgetUsd;
    const finalAssignments = within ? assignments : base.assignments;
    const finalProjection = within ? projection : base.projection;
    const notes = { ...base.roleNotes };
    for (const role of AGENT_ROLES) {
        const note = data2.roleNotes[role];
        if (note && finalAssignments[role] === assignments[role])
            notes[role] = note;
    }
    return {
        ...base,
        source: "llm",
        title: data2.title,
        summary: data2.summary,
        assignments: finalAssignments,
        roleNotes: notes,
        roleDetails: roleDetailsOf(finalAssignments, finalProjection, data.models, req.lang),
        projection: finalProjection,
        recommendations: data2.recommendations.length > 0 ? [...data2.recommendations, ...base.recommendations.slice(1, 2)] : base.recommendations,
        overBudget: base.budgetUsd !== undefined && finalProjection.totalUsd > base.budgetUsd,
    };
}
/**
 * Designs a personalized multi-model + effort + budget plan across every live model on the
 * user's connected APIs. A data optimizer picks the team from release dates, benchmarks and live
 * prices; when a planner model is available, an LLM call refines the choice within the
 * optimizer's shortlist and writes the explanation. Any LLM failure keeps the data plan.
 */
export async function buildCustomPlan(ctx, req) {
    const now = req.now ?? Date.now();
    const cleanedReq = { ...req, prompt: cleanPlanPrompt(req.prompt) };
    const models = req.liveModels ?? await discoverAllReadyModels(ctx, {
        ...(req.localInfo ? { localInfo: req.localInfo } : {}),
        ...(req.fetchImpl ? { fetchImpl: req.fetchImpl } : {}),
        ...(req.marketCacheDir ? { marketCacheDir: req.marketCacheDir } : {}),
        now,
    });
    const data = buildDataPlan(ctx, models, cleanedReq, now);
    // The plan's own advisor is fast, cheap (or free) and measured: the right model to explain it, once the
    // session's privacy hook has kept it private or local. No hook: only an explicit planner model is asked.
    const plannerModel = req.planner ? req.planner(req.plannerModel ?? data.result.assignments.advisor) : req.plannerModel;
    const refined = await refineWithLlm({ ...cleanedReq, ...(plannerModel ? { plannerModel } : {}) }, data);
    return refined ?? data.result;
}
