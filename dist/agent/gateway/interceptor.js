import { totalmem } from "node:os";
import { z } from "zod";
import { providerAvailability } from "../../gateway/targets.js";
import { tapError } from "./error-resets.js";
import { callOllamaNative } from "./ollama-native.js";
import { localApi } from "../../providers/local-api.js";
import { applyOutgoingQuirks } from "./quirks.js";
import { recordLiveHeaders, tapSuccess } from "./tap.js";
import { UpstreamTracker } from "./tracker.js";
/** Every available provider's resolved base URL (the `providerAvailability` substitution of targets.ts), longest first. */
export function providerPrefixes(ctx) {
    const prefixes = ctx.catalog.providers.flatMap((provider) => {
        const availability = providerAvailability(provider, ctx);
        return availability.available ? [{ provider, baseUrl: availability.baseUrl.replace(/\/+$/, "") }] : [];
    });
    return prefixes.sort((a, b) => b.baseUrl.length - a.baseUrl.length);
}
/** URL → provider by the longest base URL that prefixes it on a path boundary. */
export function matchProvider(url, prefixes) {
    return prefixes.find((entry) => url === entry.baseUrl || url.startsWith(`${entry.baseUrl}/`) || url.startsWith(`${entry.baseUrl}?`));
}
const modelSchema = z.looseObject({ model: z.string().min(1) });
function requestModel(body) {
    if (typeof body !== "string")
        return undefined;
    try {
        return modelSchema.safeParse(JSON.parse(body)).data?.model;
    }
    catch {
        return undefined;
    }
}
function bearerOf(headers) {
    const value = new Headers(headers).get("authorization");
    const token = value?.replace(/^Bearer\s+/i, "").trim();
    return token ? [token] : [];
}
export function createUpstreamInterceptor(options = {}) {
    const realFetch = options.fetchImpl ?? ((input, init) => fetch(input, init));
    const clock = options.clock ?? Date.now;
    const totalMemory = options.totalMemory ?? totalmem();
    const tracker = new UpstreamTracker(options.log);
    const state = { prefixes: [], secrets: [], deps: undefined, local: options.local ?? {}, nativeLocal: new Set() };
    const send = (entry, url, init) => {
        // Ollama's native /api/chat only for an Ollama-API provider; a custom local server is OpenAI-compatible.
        const native = state.nativeLocal.has(entry.provider.id) && url === `${entry.baseUrl}/chat/completions`;
        return native ? callOllamaNative(entry.baseUrl, init, { fetchImpl: realFetch, settings: state.local, totalMemory }) : realFetch(url, init);
    };
    const intercept = async (url, init) => {
        const entry = matchProvider(url, state.prefixes);
        const model = requestModel(init.body);
        if (!entry || model === undefined)
            return realFetch(url, init);
        const { provider } = entry;
        const target = { provider, model };
        tracker.start(provider.id, model);
        const body = typeof init.body === "string" ? applyOutgoingQuirks(init.body, provider.id) : init.body;
        const response = await send(entry, url, { ...init, body });
        const deps = {
            clock,
            onServed: (served) => tracker.served(provider.id, model, served),
            ...(state.deps ? { usage: state.deps.usage } : {}),
        };
        recordLiveHeaders(response.headers, response.status, target, deps);
        const tapped = response.ok
            ? await tapSuccess(response, target, deps)
            : await tapError(response, target, { ...deps, secrets: [...state.secrets, ...bearerOf(init.headers)], ...(state.deps ? { cooldowns: state.deps.cooldowns } : {}) });
        tracker.result(provider.id, model, response.status);
        return tapped;
    };
    return {
        fetch: intercept,
        setContext(ctx) {
            state.prefixes = providerPrefixes(ctx);
            state.nativeLocal = new Set(ctx.catalog.providers.filter((provider) => provider.kind === "local" && localApi(provider, ctx) === "ollama").map(({ id }) => id));
            state.secrets = Object.values(ctx.keys).map((key) => key.value);
        },
        attach(deps) {
            state.deps = deps;
        },
        setLocalSettings(settings) {
            state.local = settings;
        },
        subscribe: (listener) => tracker.subscribe(listener),
        beginRequest: () => tracker.beginRequest(),
        current: () => tracker.current(),
    };
}
