import { z } from "zod";
import { loopbackHost } from "../../lib/loopback.js";
import { sameModel } from "../../providers/ollama.js";
import { readBodyLimited } from "./error-resets.js";
import { isLocalOllamaModel } from "./agent-routes.js";
const PROBE_TIMEOUT = 1_500;
const MAX_PROBE_BYTES = 2 * 1024 * 1024;
const positiveInteger = z.number().int().positive();
const showSchema = z.object({
    capabilities: z.array(z.string()).default([]),
    model_info: z.record(z.string(), z.unknown()).default({}),
    remote_host: z.string().optional(),
    remote_model: z.string().optional(),
});
const runningSchema = z.object({
    models: z.array(z.object({ name: z.string(), context_length: positiveInteger.optional() })),
});
/** The plain-http loopback origin of a local Ollama base URL (`localhost` read as 127.0.0.1), else undefined. */
export function ollamaLoopbackOrigin(baseUrl) {
    let url;
    try {
        url = new URL(baseUrl);
    }
    catch {
        return undefined;
    }
    const host = loopbackHost(url);
    if (url.protocol !== "http:" || host === undefined)
        return undefined;
    return `http://${host === "::1" ? "[::1]" : host}${url.port ? `:${url.port}` : ""}`;
}
async function probe(origin, route, fetchImpl, model) {
    try {
        const response = await fetchImpl(`${origin}/api/${route}`, {
            ...(model ? { method: "POST", body: JSON.stringify({ model }), headers: { "content-type": "application/json" } } : {}),
            signal: AbortSignal.timeout(PROBE_TIMEOUT),
            redirect: "error",
        });
        if (!response.ok) {
            await response.body?.cancel();
            return undefined;
        }
        return JSON.parse(await readBodyLimited(response, MAX_PROBE_BYTES));
    }
    catch {
        return undefined;
    }
}
export async function describeOllamaModel(baseUrl, model, fetchImpl = fetch) {
    const origin = ollamaLoopbackOrigin(baseUrl);
    if (!origin || !isLocalOllamaModel(model))
        return { kind: "remote" };
    const { data } = showSchema.safeParse(await probe(origin, "show", fetchImpl, model));
    if (!data)
        return { kind: "unknown" };
    if (data.remote_host || data.remote_model)
        return { kind: "remote" };
    const entry = Object.entries(data.model_info).find(([key]) => key.endsWith(".context_length"));
    const contextLength = positiveInteger.safeParse(entry?.[1]).data;
    return { kind: "local", info: { capabilities: data.capabilities, ...(contextLength ? { contextLength } : {}) } };
}
export async function showOllamaModel(baseUrl, model, fetchImpl = fetch) {
    const described = await describeOllamaModel(baseUrl, model, fetchImpl);
    return described.kind === "local" ? described.info : undefined;
}
export async function ollamaRunningWindow(baseUrl, model, fetchImpl = fetch) {
    const origin = ollamaLoopbackOrigin(baseUrl);
    if (!origin || !isLocalOllamaModel(model))
        return undefined;
    const { data } = runningSchema.safeParse(await probe(origin, "ps", fetchImpl));
    return data?.models.find(({ name }) => sameModel(name, model))?.context_length;
}
