import { CUSTOM_BASE_URL_MESSAGES, customBaseUrlProblem, customProviderSchema, updateConfigWith } from "../lib/config.js";
import { setStoredKey } from "../lib/keys.js";
import { tr } from "../lib/lang.js";
import { loadRuntime } from "../lib/runtime.js";
import { ask, askSecret, c, isInteractive, out } from "../lib/term.js";
import { onboardProvider } from "../providers/onboard.js";
import { findProvider } from "../providers/readiness.js";
function sanitizeId(raw) {
    return raw.trim().toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "custom-api";
}
function defaultEnvName(id) {
    return `${id.replace(/[^a-z0-9]+/gi, "_").toUpperCase()}_API_KEY`;
}
async function connectCustomApi() {
    out.title(tr({ en: "Connect any OpenAI or Anthropic-compatible API", es: "Conectar cualquier API compatible con OpenAI o Anthropic" }));
    const name = (await ask(tr({ en: "Provider display name (e.g. Fireworks, LM Studio, My Gateway):", es: "Nombre visible del proveedor (ej. Fireworks, LM Studio, Mi Gateway):" }))).trim();
    if (!name)
        return 1;
    const suggestedId = sanitizeId(name);
    const rawId = (await ask(tr({ en: `Provider id [${suggestedId}]:`, es: `ID del proveedor [${suggestedId}]:` }), suggestedId)).trim();
    const id = sanitizeId(rawId || suggestedId);
    const baseUrl = (await ask(tr({ en: "Base URL (e.g. https://api.fireworks.ai/inference/v1):", es: "Base URL (ej. https://api.fireworks.ai/inference/v1):" }))).trim();
    if (!/^https?:\/\/\S+$/.test(baseUrl)) {
        out.error(tr({ en: "Base URL must start with http:// or https://", es: "La Base URL debe empezar por http:// o https://" }));
        return 2;
    }
    const protoInput = (await ask(tr({ en: "Protocol (openai / anthropic) [openai]:", es: "Protocolo (openai / anthropic) [openai]:" }), "openai")).trim().toLowerCase();
    const protocol = protoInput === "anthropic" ? "anthropic" : "openai";
    const tierInput = (await ask(tr({ en: "Tier (free / paid / local) [paid]:", es: "Plan (free / paid / local) [paid]:" }), "paid")).trim().toLowerCase();
    const tier = tierInput === "free" || tierInput === "local" ? tierInput : "paid";
    const problem = customBaseUrlProblem(baseUrl, tier);
    if (problem) {
        out.error(tr(CUSTOM_BASE_URL_MESSAGES[problem]));
        return 2;
    }
    const key = (await askSecret(tr({ en: "API key (Enter if none required):", es: "API key (Enter si no requiere clave):" }))).trim();
    const keyEnv = key ? defaultEnvName(id) : undefined;
    if (key && keyEnv)
        await setStoredKey(keyEnv, key);
    const rawModels = (await ask(tr({ en: "Model IDs (comma-separated, e.g. qwen3-coder,deepseek-v3):", es: "IDs de modelos (separados por coma, ej. qwen3-coder,deepseek-v3):" }))).trim();
    const modelIds = rawModels.split(",").map((item) => item.trim()).filter(Boolean);
    if (modelIds.length === 0) {
        out.error(tr({ en: "Enter at least one model ID.", es: "Introduce al menos un ID de modelo." }));
        return 2;
    }
    const custom = customProviderSchema.parse({
        id,
        name,
        protocol,
        baseUrl,
        ...(keyEnv ? { keyEnv } : {}),
        tier,
        models: modelIds.map((modelId) => ({
            id: modelId,
            label: modelId,
            tags: ["coder", "tools", ...(modelId.toLowerCase().includes("mini") || modelId.toLowerCase().includes("flash") || modelId.toLowerCase().includes("haiku") ? ["fast"] : [])],
        })),
    });
    await updateConfigWith((current) => ({
        ...current,
        customProviders: [...current.customProviders.filter((item) => item.id !== id), custom],
    }));
    out.ok(tr({
        en: `Connected ${name} (${id}) with ${modelIds.length} model(s). Use ${id}/${modelIds[0]} or assign it in /roles.`,
        es: `Conectado ${name} (${id}) con ${modelIds.length} modelo(s). Usa ${id}/${modelIds[0]} o asígnalo en /roles.`,
    }));
    return 0;
}
export const connectCommand = {
    name: "connect",
    aliases: ["conectar"],
    summary: {
        en: "Connect any AI API (Anthropic, OpenAI, Gemini, Groq, custom...)",
        es: "Conecta cualquier API de IA (Anthropic, OpenAI, Gemini, Groq, custom...)",
    },
    usage: "freevibe connect [provider | custom]",
    async run({ args }) {
        if (!isInteractive()) {
            out.error(tr({ en: "Run freevibe connect in an interactive terminal.", es: "Ejecuta freevibe connect en una terminal interactiva." }));
            return 1;
        }
        const target = args[0]?.trim().toLowerCase();
        if (target === "custom")
            return connectCustomApi();
        const runtime = await loadRuntime();
        if (target) {
            const provider = findProvider(runtime, target);
            if (provider) {
                const outcome = await onboardProvider(provider, { config: runtime.config });
                return outcome === "skipped" ? 1 : 0;
            }
            out.error(tr({ en: `Unknown provider "${target}". Pass "custom" to add any endpoint.`, es: `Proveedor desconocido "${target}". Usa "custom" para añadir cualquier endpoint.` }));
            return 2;
        }
        out.title(tr({ en: "Connect an AI API", es: "Conectar una API de IA" }));
        out.line(`  ${c.cyan("custom")}  ${tr({ en: "Any OpenAI-compatible or Anthropic-compatible endpoint", es: "Cualquier endpoint compatible con OpenAI o Anthropic" })}`);
        for (const provider of runtime.catalog.providers.filter((p) => p.kind === "cloud")) {
            const badge = provider.tier === "paid" ? c.yellow("paid") : provider.tier === "hybrid" ? c.cyan("hybrid") : c.green("free");
            out.line(`  ${c.bold(provider.id.padEnd(12))} ${provider.name} (${badge})`);
        }
        out.line();
        const choice = (await ask(tr({ en: 'Choose provider id or "custom":', es: 'Elige id del proveedor o "custom":' }))).trim().toLowerCase();
        if (!choice)
            return 0;
        if (choice === "custom")
            return connectCustomApi();
        const provider = findProvider(runtime, choice);
        if (!provider) {
            out.error(tr({ en: `Unknown provider "${choice}".`, es: `Proveedor desconocido "${choice}".` }));
            return 2;
        }
        const outcome = await onboardProvider(provider, { config: runtime.config });
        return outcome === "skipped" ? 1 : 0;
    },
};
