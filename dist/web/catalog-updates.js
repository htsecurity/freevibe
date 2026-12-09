/**
 * The catalog update behind Ajustes › Modelos "Actualizar catálogo" (P29, P100): runs `updateCatalog`
 * (fixed source, validated before it replaces anything) at most one at a time and keeps the last outcome
 * for the page to read after its confirming answer. Tests inject the updater; nothing here reaches the
 * network itself.
 */
import { CATALOG_COPY } from "../agent/service/cards-catalog.js";
import { fill } from "../agent/service/card-spec.js";
import { updateCatalog } from "../commands/update.js";
const MAX_REASON_CHARS = 300;
function outcomeOf(result) {
    return {
        ok: true, next: result.next,
        ...(result.previous !== undefined ? { previous: result.previous } : {}),
        ...(result.active !== undefined ? { active: result.active } : {}),
    };
}
function failureOf(error, redact) {
    const raw = error instanceof Error ? error.message : String(error);
    const reason = redact(raw).slice(0, MAX_REASON_CHARS);
    return { ok: false, reason: fill(CATALOG_COPY.failed, { r: reason }) };
}
export function createCatalogUpdates(update = () => updateCatalog(), redact = (text) => text) {
    let latest;
    let running;
    const once = async () => {
        try {
            latest = outcomeOf(await update());
        }
        catch (error) {
            latest = failureOf(error, redact);
        }
        return latest;
    };
    return {
        run() {
            running ??= once().finally(() => { running = undefined; });
            return running;
        },
        last: () => latest,
    };
}
