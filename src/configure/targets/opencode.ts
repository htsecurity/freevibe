import type { Localized } from "../../catalog/schema.js";
import { childObject, isUnset, type JsonObject } from "../formats/json.js";
import { joinFor, xdgConfigHome } from "../paths.js";
import { aliasAfter, chooseDefault, defaultState, jsonPlan, LITERAL_TOKEN_NOTE, modelLabel, pickExisting, shouldSetDefault } from "../plan.js";
import { CONTEXT_WINDOW, MAX_OUTPUT_TOKENS, MODEL_ALIASES, SMALL_ALIAS, type PlanContext, type Target } from "../types.js";

const PROVIDER_ID = "freevibe";
const SCHEMA_URL = "https://opencode.ai/config.json";

function candidates(ctx: PlanContext): string[] {
  const dir = joinFor(ctx, xdgConfigHome(ctx), "opencode");
  return [joinFor(ctx, dir, "opencode.json"), joinFor(ctx, dir, "opencode.jsonc")];
}

/** OpenCode 1.x schema ("provider" + "npm" + "options"); OpenCode 2 still reads it. */
function legacyProvider(ctx: PlanContext): JsonObject {
  const models = Object.fromEntries(
    MODEL_ALIASES.map((alias) => [alias, { name: modelLabel(alias), tool_call: true, limit: { context: CONTEXT_WINDOW, output: MAX_OUTPUT_TOKENS } }]),
  );
  return { npm: "@ai-sdk/openai-compatible", name: "freevibe (local gateway)", options: { baseURL: ctx.baseUrl, apiKey: ctx.token }, models };
}

/** OpenCode 2 native schema ("providers" + "package" + "settings"), used when the file already has it. */
function nativeProvider(ctx: PlanContext): JsonObject {
  const models = Object.fromEntries(
    MODEL_ALIASES.map((alias) => [
      alias,
      {
        name: modelLabel(alias),
        modelID: alias,
        capabilities: { tools: true, input: ["text"], output: ["text"] },
        limit: { context: CONTEXT_WINDOW, output: MAX_OUTPUT_TOKENS },
      },
    ]),
  );
  return { name: "freevibe (local gateway)", package: "@opencode/ai/providers/openai-compatible", settings: { baseURL: ctx.baseUrl, apiKey: ctx.token }, models };
}

/** Adds the freevibe provider (OpenCode and Kilo share this shape) and sets the default model when allowed. */
export function mergeOpenCodeStyle(ctx: PlanContext, current: JsonObject, schemaUrl: string, useNativeWhenPresent: boolean): { value: JsonObject; notes: readonly Localized[] } {
  const native = useNativeWhenPresent && current.providers !== undefined && current.provider === undefined;
  const key = native ? "providers" : "provider";
  const entry = native ? nativeProvider(ctx) : legacyProvider(ctx);
  const choice = chooseDefault(ctx, defaultState(isUnset(current, "model"), aliasAfter(current.model, `${PROVIDER_ID}/`)));
  const setMain = choice.set;
  // The small (title/summary) model follows the main default: never redirect it while the user's default is kept.
  const setSmall = setMain && shouldSetDefault(ctx, isUnset(current, "small_model"));
  const value: JsonObject = {
    ...(Object.keys(current).length === 0 ? { $schema: schemaUrl } : {}),
    ...current,
    [key]: { ...childObject(current, key), [PROVIDER_ID]: entry },
    ...(setMain ? { model: `${PROVIDER_ID}/${ctx.alias}` } : {}),
    ...(setSmall && !native ? { small_model: `${PROVIDER_ID}/${SMALL_ALIAS}` } : {}),
  };
  return { value, notes: choice.notes };
}

export const opencodeTarget: Target = {
  id: "opencode",
  name: "OpenCode",
  kind: "agent-cli",
  mode: "writes",
  verifiedEndToEnd: true,
  executables: ["opencode"],
  knownPaths: (ctx) =>
    ctx.platform === "darwin" ? ["/Applications/OpenCode.app/Contents/Resources/opencode-cli", joinFor(ctx, ctx.home, "Applications", "OpenCode.app")] : [],
  inputs: candidates,
  plan: (ctx, files) => {
    const path = pickExisting(files, candidates(ctx));
    return jsonPlan({
      ctx,
      path,
      before: files.get(path),
      merge: (current) => mergeOpenCodeStyle(ctx, current, SCHEMA_URL, true),
      snippet: { model: `${PROVIDER_ID}/${ctx.alias}`, provider: { [PROVIDER_ID]: legacyProvider(ctx) } },
      run: "opencode",
      runHint: { en: `one-off task: opencode run -m ${PROVIDER_ID}/${ctx.alias} "..."`, es: `tarea suelta: opencode run -m ${PROVIDER_ID}/${ctx.alias} "..."` },
      notes: [LITERAL_TOKEN_NOTE],
    });
  },
};
