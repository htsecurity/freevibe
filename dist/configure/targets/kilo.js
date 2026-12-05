import { joinFor, xdgConfigHome } from "../paths.js";
import { jsonPlan, LITERAL_TOKEN_NOTE, pickExisting } from "../plan.js";
import { mergeOpenCodeStyle } from "./opencode.js";
const SCHEMA_URL = "https://app.kilo.ai/config.json";
/** Kilo CLI reads only its own folder (no fallback to ~/.config/opencode). kilo.jsonc is the documented name. */
function candidates(ctx) {
    const dir = joinFor(ctx, xdgConfigHome(ctx), "kilo");
    return [joinFor(ctx, dir, "kilo.jsonc"), joinFor(ctx, dir, "kilo.json")];
}
export const kiloTarget = {
    id: "kilo",
    name: "Kilo CLI",
    kind: "agent-cli",
    mode: "writes",
    verifiedEndToEnd: true,
    executables: ["kilo", "kilocode"],
    knownPaths: () => [],
    inputs: candidates,
    plan: (ctx, files) => {
        const path = pickExisting(files, candidates(ctx));
        const merged = mergeOpenCodeStyle(ctx, {}, SCHEMA_URL, false).value;
        return jsonPlan({
            ctx,
            path,
            before: files.get(path),
            merge: (current) => mergeOpenCodeStyle(ctx, current, SCHEMA_URL, false),
            snippet: { model: merged.model, provider: merged.provider },
            run: "kilo",
            runHint: { en: `one-off task: kilo run -m freevibe/${ctx.alias} "..."`, es: `tarea suelta: kilo run -m freevibe/${ctx.alias} "..."` },
            notes: [
                LITERAL_TOKEN_NOTE,
                {
                    en: "For the Kilo Code editor extension use: freevibe ide --extension kilo",
                    es: "Para la extensión Kilo Code del editor usa: freevibe ide --extension kilo",
                },
            ],
        });
    },
};
