import { tomlString } from "../formats/block.js";
import { envDir, joinFor, userHome } from "../paths.js";
import { chooseDefault, defaultState, LITERAL_TOKEN_NOTE, plannedFile } from "../plan.js";
import { CONTEXT_WINDOW, isModelAlias, type ModelAlias, type Plan, type PlanContext, type Target } from "../types.js";

const PROFILE = "freevibe";
/** The profile's top-level `model = "..."` line (the first one; it sits above every table). */
const PROFILE_MODEL = /^model = "([^"]*)"$/m;

/**
 * Codex 0.134+ reads profiles from $CODEX_HOME/<name>.config.toml (the old [profiles.x] tables and a
 * top-level `profile = ...` are rejected). The profile file can carry the provider table too, so the
 * user's own config.toml is never touched.
 */
function profilePath(ctx: PlanContext): string {
  return joinFor(ctx, envDir(ctx, "CODEX_HOME", joinFor(ctx, userHome(ctx), ".codex")), `${PROFILE}.config.toml`);
}

/** The alias an earlier run wrote into the profile, when it is still a valid one. */
function profileAlias(before: string | undefined): ModelAlias | undefined {
  const value = before === undefined ? undefined : PROFILE_MODEL.exec(before)?.[1];
  return value !== undefined && isModelAlias(value) ? value : undefined;
}

export function codexProfile(ctx: PlanContext, alias: ModelAlias = ctx.alias): string {
  return [
    `# Managed by \`freevibe configure codex\`. Use it with: codex --profile ${PROFILE}`,
    `model = ${tomlString(alias)}`,
    `model_provider = ${tomlString(PROFILE)}`,
    `model_context_window = ${CONTEXT_WINDOW}`,
    "",
    `[model_providers.${PROFILE}]`,
    `name = "freevibe local gateway"`,
    `base_url = ${tomlString(ctx.baseUrl)}`,
    // Codex only speaks the Responses API.
    `wire_api = "responses"`,
    // Sent as is, so nothing has to be exported before running Codex.
    `http_headers = { "Authorization" = ${tomlString(`Bearer ${ctx.token}`)} }`,
    "",
  ].join("\n");
}

function planCodex(ctx: PlanContext, files: ReadonlyMap<string, string | undefined>): Plan {
  const path = profilePath(ctx);
  const before = files.get(path);
  // The whole file is freevibe's, but the alias picked earlier (e.g. --model reasoning) is kept unless --default.
  const current = profileAlias(before);
  const choice = chooseDefault(ctx, defaultState(current === undefined, current));
  const text = codexProfile(ctx, choice.set || current === undefined ? ctx.alias : current);
  return {
    status: "writes",
    files: [plannedFile(ctx, path, before, text)],
    snippet: { path, language: "toml", text },
    env: [],
    run: `codex --profile ${PROFILE}`,
    notes: [
      ...choice.notes,
      {
        en: `Your own ~/.codex/config.toml and default model are not touched: freevibe lives in its own profile${ctx.makeDefault ? " (--default only switches the model inside that profile; Codex cannot make a profile its global default)" : ""}. Needs Codex 0.134 or newer.`,
        es: `No se toca tu ~/.codex/config.toml ni tu modelo por defecto: freevibe va en su propio perfil${ctx.makeDefault ? " (--default solo cambia el modelo dentro de ese perfil; Codex no permite que un perfil sea su opción global por defecto)" : ""}. Necesita Codex 0.134 o posterior.`,
      },
      {
        en: "Codex only speaks the Responses API (POST /v1/responses); the freevibe gateway translates it for the free providers.",
        es: "Codex solo usa la API Responses (POST /v1/responses); el gateway de freevibe la traduce para los proveedores gratis.",
      },
      LITERAL_TOKEN_NOTE,
    ],
  };
}

export const codexTarget: Target = {
  id: "codex",
  name: "OpenAI Codex CLI",
  kind: "agent-cli",
  mode: "writes",
  verifiedEndToEnd: true,
  executables: ["codex"],
  knownPaths: (ctx) => (ctx.platform === "darwin" ? ["/Applications/Codex.app"] : []),
  inputs: (ctx) => [profilePath(ctx)],
  plan: planCodex,
};
