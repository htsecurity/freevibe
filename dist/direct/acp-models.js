import { checkPlain } from "../addons/skills.js";
import { acpValue, needsAcpModel } from "./acp-types.js";
import { record } from "./limits.js";
export class AcpUnavailable extends Error {
    problem;
    constructor(problem) {
        super("ACP " + problem);
        this.problem = problem;
    }
}
// Custom OpenCode providers can supply arbitrary IDs and display names. An
// accidental credential, private path or account address is not a model.
function publishable(value) {
    if (/@[\w.-]+\.[a-z]{2,}\b|:\/\/|(?:^|[\s/])(?:[a-z]:\/|(?:users|home)\/)|(?:^|\/)\.\.(?:\/|$)/iu.test(value))
        return false;
    try {
        checkPlain(value, v => v);
        return true;
    }
    catch {
        return false;
    }
}
function id(v) {
    return typeof v === "string" && acpValue.test(v) && publishable(v) ? v : undefined;
}
function items(list, limit) {
    const values = [];
    const seen = new Set();
    if (!Array.isArray(list))
        return values;
    function collect(options, depth = 0) {
        for (const option of options.slice(0, limit + 28)) {
            if (values.length >= limit)
                return;
            if (!record(option))
                continue;
            if (Array.isArray(option.options) && depth < 2) {
                collect(option.options, depth + 1);
                continue;
            }
            const value = id(option.value ?? option.modelId ?? option.id);
            if (!value || seen.has(value))
                continue;
            seen.add(value);
            const name = typeof option.name === "string" && /^[\p{L}\p{N} ()+.,·/[\]_:-]{1,95}$/u.test(option.name)
                && publishable(option.name) ? option.name : value;
            values.push({ id: value, name });
        }
    }
    collect(list);
    return values;
}
function option(data, key) {
    const limit = key === "model" ? 1024 : 100;
    const configs = Array.isArray(data.configOptions) ? data.configOptions.filter(record) : [];
    const def = configs.find(v => v.id === key) ?? configs.find(v => v.category === key ||
        (key === "thought_level" && (v.id === "reasoning_effort" || v.id === "effort")));
    if (def) {
        const name = id(def.id);
        if (!name || def.type !== "select")
            throw new AcpUnavailable(key === "mode" ? "mode" : "model");
        return { key: name, selected: id(def.currentValue), items: items(def.options, limit), legacy: false };
    }
    const fallback = key === "model" ? data.models : key === "mode" ? data.modes : undefined;
    if (record(fallback))
        return { key, selected: id(fallback.currentModelId ?? fallback.currentModeId),
            items: items(fallback.availableModels ?? fallback.availableModes, limit), legacy: true };
    return { key, selected: undefined, items: [], legacy: true };
}
export function catalog(data) {
    const model = option(data, "model");
    const level = option(data, "thought_level");
    return { models: model.items, levels: level.items,
        ...(model.selected && model.items.some(x => x.id === model.selected) ? { model: model.selected } : {}),
        ...(level.selected && level.items.some(x => x.id === level.selected) ? { level: level.selected } : {}) };
}
/** Re-read the catalog for this process. A second client cannot force an arbitrary ID, a
 * permissive mode or an effort left over from a different model. The level list may change. */
export async function configureAcp(peer, initial, picked, signal, openCodeMode) {
    const sessionId = initial.sessionId;
    let state = initial;
    async function set(key, value) {
        const config = option(state, key);
        const error = key === "mode" ? "mode" : "model";
        if (!config.items.some(v => v.id === value))
            throw new AcpUnavailable(error);
        if (config.selected === value)
            return;
        if (config.legacy && key !== "thought_level") {
            const result = await peer.call("session/set_" + key, { sessionId, [key + "Id"]: value }, signal);
            const old = state[key + "s"];
            const field = key === "model" ? "currentModelId" : "currentModeId";
            if (result[field] !== undefined && result[field] !== value)
                throw new AcpUnavailable(error);
            state = { ...state, [key + "s"]: { ...(record(old) ? old : {}), [field]: value } };
        }
        else {
            const result = await peer.call("session/set_config_option", { sessionId, configId: config.key, value }, signal);
            if (!Array.isArray(result.configOptions))
                throw new AcpUnavailable(error);
            state = { ...state, configOptions: result.configOptions };
            if (option(state, key).selected !== value)
                throw new AcpUnavailable(error);
        }
    }
    if (picked.model)
        await set("model", picked.model);
    if (picked.level)
        await set("thought_level", picked.level);
    const mode = option(state, "mode");
    if (picked.who === "opencode") {
        // V2 "mode" is an agent, not a permission enum. Require our per-process
        // profile even when the CLI ignored inline settings and fell back to build.
        if (!openCodeMode || mode.legacy)
            throw new AcpUnavailable("mode");
        await set("mode", openCodeMode);
    }
    else if (picked.who === "muse") {
        // The Muse ACP surface is experimental. Only use its supervised choice.
        // Do not turn a selected denial into an approval prompt.
        const normalize = (value) => value.toLowerCase().replace(/[ _-]/gu, "");
        const current = mode.items.find(item => item.id === mode.selected);
        const unsafe = /allow|bypass|full|never|auto|unsafe|yolo/iu;
        const denied = current && !unsafe.test(current.id) && !unsafe.test(current.name) && (normalize(current.name) === "denyunmatchedactions" ||
            ["denyunmatched", "denyunmatchedactions"].includes(normalize(current.id)));
        if (!denied) {
            const ask = mode.items.find(item => !unsafe.test(item.id) && !unsafe.test(item.name) &&
                (["untrusted", "askunmatched", "askbeforeunmatchedactions"].includes(normalize(item.id)) ||
                    normalize(item.name) === "askbeforeunmatchedactions"));
            if (!ask)
                throw new AcpUnavailable("mode");
            await set("mode", ask.id);
        }
    }
    else if (mode.selected !== undefined || mode.items.length || !mode.legacy) {
        if (!["default", "ask", "normal", "plan"].includes(mode.selected ?? "")) {
            const ask = mode.items.find(x => x.id === "default" || x.id === "ask" || x.id === "normal");
            if (!ask)
                throw new AcpUnavailable("mode");
            await set("mode", ask.id);
        }
    }
    const result = catalog(state);
    if (picked.who && needsAcpModel(picked.who) && !result.models.length)
        throw new AcpUnavailable("model");
    if ((picked.model && result.model !== picked.model) || (picked.level && result.level !== picked.level))
        throw new AcpUnavailable("model");
    return result;
}
