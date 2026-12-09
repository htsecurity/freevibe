/**
 * The catalog update behind Ajustes › Modelos "Actualizar catálogo" (P29, P100): runs `updateCatalog`
 * (fixed source, validated before it replaces anything) at most one at a time and keeps the last outcome
 * for the page to read after its confirming answer. Tests inject the updater; nothing here reaches the
 * network itself.
 */
import { CATALOG_COPY } from "../agent/service/cards-catalog.js";
import { fill } from "../agent/service/card-spec.js";
import { updateCatalog, type UpdateResult } from "../commands/update.js";
import type { WireLocalized } from "./protocol.js";

const MAX_REASON_CHARS = 300;

export type CatalogOutcome =
  | { readonly ok: true; readonly previous?: string; readonly next: string; readonly active?: string }
  | { readonly ok: false; readonly reason: WireLocalized };

export interface CatalogUpdates {
  /** Runs one update (a second one while the first runs waits for it) and keeps its outcome. */
  run(): Promise<CatalogOutcome>;
  last(): CatalogOutcome | undefined;
}

function outcomeOf(result: UpdateResult): CatalogOutcome {
  return {
    ok: true, next: result.next,
    ...(result.previous !== undefined ? { previous: result.previous } : {}),
    ...(result.active !== undefined ? { active: result.active } : {}),
  };
}

function failureOf(error: unknown, redact: (text: string) => string): CatalogOutcome {
  const raw = error instanceof Error ? error.message : String(error);
  const reason = redact(raw).slice(0, MAX_REASON_CHARS);
  return { ok: false, reason: fill(CATALOG_COPY.failed, { r: reason }) };
}

export function createCatalogUpdates(update: () => Promise<UpdateResult> = () => updateCatalog(), redact: (text: string) => string = (text) => text): CatalogUpdates {
  let latest: CatalogOutcome | undefined;
  let running: Promise<CatalogOutcome> | undefined;
  const once = async (): Promise<CatalogOutcome> => {
    try {
      latest = outcomeOf(await update());
    } catch (error: unknown) {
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
