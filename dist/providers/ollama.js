import { z } from "zod";
import { tr } from "../lib/lang.js";
import { loopbackHost, urlPort } from "../lib/loopback.js";
import { listenerOwner } from "../lib/loopback-owner.js";
import { hasNoControl } from "../lib/sanitize.js";
export const OLLAMA_ORIGIN = "http://127.0.0.1:11434";
const OLLAMA_PORT = "11434";
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);
const DEFAULT_TIMEOUT_MS = 3_000;
const BYTES_PER_GB = 1024 ** 3;
/** Linux and Windows report less than the nominal RAM (a 16 GB machine shows about 15.5 GiB); macOS reports it exactly. */
const MEMORY_TOLERANCE = 1.1;
const tagsSchema = z
    .object({
    models: z.array(z
        .object({
        name: z.string().min(1).max(300).refine(hasNoControl, "control characters in model name"),
        size: z.number().nonnegative().optional(),
        details: z.object({ parameter_size: z.string().max(40).refine(hasNoControl).optional() }).passthrough().optional(),
    })
        .passthrough()),
})
    .passthrough();
/** SC-24: shown when the Ollama port belongs to another user of this computer (spec §5.8 local.otherUser). */
export const LOCAL_OTHER_USER = {
    en: "This local service belongs to another user of this computer; freevibe will not treat it as yours.",
    es: "Este servicio local pertenece a otro usuario del equipo; freevibe no le enviará nada como si fuera tuyo.",
};
/** True when another user of this computer owns the loopback listener at `origin`. */
async function servedByOtherUser(origin, owner) {
    let url;
    try {
        url = new URL(origin);
    }
    catch {
        return false;
    }
    const host = loopbackHost(url);
    return host !== undefined && (await owner(host, urlPort(url))) === "other";
}
/** True when a provider base URL points at a local Ollama server (loopback, port 11434). */
export function isOllamaBaseUrl(baseUrl) {
    try {
        const url = new URL(baseUrl);
        return LOOPBACK_HOSTS.has(url.hostname) && url.port === OLLAMA_PORT;
    }
    catch {
        return false;
    }
}
/** "http://127.0.0.1:11434/v1" → "http://127.0.0.1:11434". */
export function ollamaOriginOf(baseUrl) {
    return new URL(baseUrl).origin;
}
/** Parses Ollama's /api/tags answer. Returns undefined when the shape is not what we expect. */
export function parseOllamaTags(body) {
    const parsed = tagsSchema.safeParse(body);
    if (!parsed.success)
        return undefined;
    return parsed.data.models.map((model) => ({
        name: model.name,
        sizeBytes: model.size,
        parameterSize: model.details?.parameter_size,
    }));
}
/** Asks Ollama which models are installed. Never throws. */
export async function listOllamaModels(options = {}) {
    const fetchImpl = options.fetchImpl ?? fetch;
    const origin = options.origin ?? OLLAMA_ORIGIN;
    if (await servedByOtherUser(origin, options.owner ?? listenerOwner))
        return { running: false, error: tr(LOCAL_OTHER_USER) };
    try {
        const response = await fetchImpl(`${origin}/api/tags`, {
            method: "GET",
            signal: AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS),
        });
        if (!response.ok)
            return { running: false, error: `HTTP ${response.status}` };
        const models = parseOllamaTags(await response.json());
        return models ? { running: true, models } : { running: false, error: tr({ en: "unexpected answer from Ollama", es: "respuesta inesperada de Ollama" }) };
    }
    catch (error) {
        return { running: false, error: error instanceof Error ? error.message : String(error) };
    }
}
/** Ollama treats "name" and "name:latest" as the same model. */
export function normalizeModelName(name) {
    const trimmed = name.trim();
    return trimmed.endsWith(":latest") ? trimmed.slice(0, -":latest".length) : trimmed;
}
export function sameModel(a, b) {
    return normalizeModelName(a) === normalizeModelName(b);
}
export function bytesToGb(bytes) {
    return bytes / BYTES_PER_GB;
}
export function fitsInMemory(model, totalMemBytes) {
    return model.minMemoryGb <= bytesToGb(totalMemBytes) * MEMORY_TOLERANCE;
}
/** The biggest catalog model that fits in this computer's memory (bigger is usually smarter). */
export function recommendLocalModel(localModels, totalMemBytes) {
    return [...localModels]
        .filter((model) => fitsInMemory(model, totalMemBytes))
        .sort((a, b) => b.minMemoryGb - a.minMemoryGb)[0];
}
export function catalogEntryFor(name, localModels) {
    return localModels.find((model) => sameModel(model.id, name));
}
/**
 * Index of the installed model to pre-select: the biggest catalog model that fits in memory,
 * then the one already configured, then the first one.
 */
export function pickDefaultLocalModel(installed, localModels, totalMemBytes, configured) {
    const fitting = installed
        .map((name, index) => ({ index, entry: catalogEntryFor(name, localModels) }))
        .filter((item) => item.entry !== undefined && fitsInMemory(item.entry, totalMemBytes))
        .sort((a, b) => b.entry.minMemoryGb - a.entry.minMemoryGb);
    if (fitting[0])
        return fitting[0].index;
    const configuredIndex = configured ? installed.findIndex((name) => sameModel(name, configured)) : -1;
    return configuredIndex >= 0 ? configuredIndex : 0;
}
