import { arrayAt, upsertBy, type JsonObject } from "../formats/json.js";
import { envDir, joinFor, userHome } from "../paths.js";
import { jsonPlan, LITERAL_TOKEN_NOTE } from "../plan.js";
import { CONTEXT_WINDOW, MAX_OUTPUT_TOKENS, MODEL_ALIASES, type PlanContext, type Target } from "../types.js";

const PROVIDER_ID = "freevibe";
/** Prompt budget: the context window minus the output budget, so the two never overflow it. */
const MAX_PROMPT_TOKENS = CONTEXT_WINDOW - MAX_OUTPUT_TOKENS;

/** COPILOT_PROVIDERS_CONFIG wins, then $COPILOT_HOME/providers.json, then ~/.copilot/providers.json. */
function configPath(ctx: PlanContext): string {
  const explicit = ctx.env.COPILOT_PROVIDERS_CONFIG;
  if (explicit && explicit.trim().length > 0) return explicit;
  return joinFor(ctx, envDir(ctx, "COPILOT_HOME", joinFor(ctx, userHome(ctx), ".copilot")), "providers.json");
}

function provider(ctx: PlanContext): JsonObject {
  // Copilot CLI reads apiKey literally ($VARS are not expanded), so the local token goes in as is.
  return { name: PROVIDER_ID, type: "openai", baseUrl: ctx.baseUrl, apiKey: ctx.token };
}

function models(): JsonObject[] {
  return MODEL_ALIASES.map((alias) => ({ id: alias, provider: PROVIDER_ID, maxPromptTokens: MAX_PROMPT_TOKENS, maxOutputTokens: MAX_OUTPUT_TOKENS }));
}

function merge(ctx: PlanContext, current: JsonObject): JsonObject {
  const providers = upsertBy(arrayAt(current, "providers"), "name", PROVIDER_ID, provider(ctx));
  const ours = (entry: unknown): boolean => typeof entry === "object" && entry !== null && (entry as JsonObject).provider === PROVIDER_ID;
  const mergedModels = models().reduce<readonly unknown[]>(
    (list, model) => {
      const index = list.findIndex((entry) => ours(entry) && (entry as JsonObject).id === model.id);
      return index < 0 ? [...list, model] : list.map((entry, position) => (position === index ? model : entry));
    },
    arrayAt(current, "models"),
  );
  return { ...current, providers, models: mergedModels };
}

export const copilotCliTarget: Target = {
  id: "copilot-cli",
  name: "GitHub Copilot CLI",
  kind: "agent-cli",
  mode: "writes",
  verifiedEndToEnd: true,
  executables: ["copilot"],
  knownPaths: () => [],
  inputs: (ctx) => [configPath(ctx)],
  plan: (ctx, files) => {
    const path = configPath(ctx);
    return jsonPlan({
      ctx,
      path,
      before: files.get(path),
      merge: (current) => ({ value: merge(ctx, current), notes: [] }),
      snippet: { providers: [provider(ctx)], models: models() },
      run: `COPILOT_OFFLINE=true copilot --model ${PROVIDER_ID}/${ctx.alias}`,
      notes: [
        LITERAL_TOKEN_NOTE,
        {
          en: "COPILOT_OFFLINE=true skips the GitHub sign-in and Copilot's telemetry. Without it the CLI still works, but it reports usage to GitHub.",
          es: "COPILOT_OFFLINE=true evita el inicio de sesión en GitHub y la telemetría de Copilot. Sin él también funciona, pero envía datos de uso a GitHub.",
        },
      ],
    });
  },
};
