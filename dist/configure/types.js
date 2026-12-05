/** Aliases a configurator can point a tool at. `local` is left out: it needs Ollama. */
export const MODEL_ALIASES = ["coder", "fast", "reasoning"];
/** Alias used for the tool's "small" / "fast" slot when it has one. */
export const SMALL_ALIAS = "fast";
/** Limits written into tool configs (the gateway's free models are sized for these). */
export const CONTEXT_WINDOW = 128_000;
export const MAX_OUTPUT_TOKENS = 16_384;
/** Name of the environment variable tools read the local token from. */
export const TOKEN_ENV = "FREEVIBE_API_KEY";
export function isModelAlias(value) {
    return MODEL_ALIASES.includes(value);
}
