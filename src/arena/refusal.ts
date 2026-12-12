/**
 * Why a model name cannot race or judge, in words the user can act on (0.5.2): `freevibe models` lists
 * bare ids and stars catalog models that may be routers or gone from the provider's live list, so a
 * copied name used to meet one generic "not available". Each reason here names what is wrong with that
 * one name; the arena adds the models that can race now.
 */
import type { Localized } from "../catalog/schema.js";
import type { LiveModelInfo } from "../providers/live-catalog.js";

interface ReasonOptions {
  /** A lane calls tools; a judge only answers. */
  readonly needsTools: boolean;
}

/** The words for one model name that is not available; `needsTools` for a lane (a judge only answers). */
export function unavailableReason(ref: string, live: readonly LiveModelInfo[], options: ReasonOptions): Localized {
  const listed = live.find((model) => model.ref === ref);
  if (listed === undefined) return unlistedReason(ref, live, options);
  return listedReason(ref, listed, options);
}

/** Why a model in the live list cannot be used. */
function listedReason(ref: string, listed: LiveModelInfo, options: ReasonOptions): Localized {
  if (!listed.eligible) return ineligibleText(ref, listed);
  if (options.needsTools && !listed.supportsTools) {
    return { en: `${ref} cannot call tools, which the arena needs`, es: `${ref} no puede usar herramientas, y la arena las necesita` };
  }
  return { en: `${ref} is not available`, es: `${ref} no está disponible` };
}

function usable(model: LiveModelInfo, options: ReasonOptions): boolean {
  return model.eligible && (!options.needsTools || model.supportsTools);
}

/** A name not in any connected provider's live list: a bare id, a provider not connected, or a model it does not offer now. */
function unlistedReason(ref: string, live: readonly LiveModelInfo[], options: ReasonOptions): Localized {
  const matches = live.filter((model) => model.modelId === ref);
  const full = matches.filter((model) => usable(model, options)).map((model) => model.ref);
  if (full.length > 0) {
    return { en: `${ref}: write it with its provider, ${full.join(" or ")}`, es: `${ref}: escríbelo con su proveedor, ${full.join(" o ")}` };
  }
  const [first] = matches;
  if (first !== undefined) {
    // Its full name cannot be used either: say why now, not "write it as X" and then X's refusal on the next try.
    const why = listedReason(first.ref, first, options);
    return { en: `${ref}: ${why.en}`, es: `${ref}: ${why.es}` };
  }
  const slash = ref.indexOf("/");
  const providerId = slash > 0 ? ref.slice(0, slash) : undefined;
  const provider = providerId === undefined ? undefined : live.find((model) => model.providerId === providerId);
  if (providerId === undefined) {
    return { en: `${ref}: write it as <provider>/<model>`, es: `${ref}: escríbelo como <proveedor>/<modelo>` };
  }
  if (provider === undefined) {
    return {
      en: `${ref}: no connected provider is called "${providerId}" (freevibe setup connects one)`,
      es: `${ref}: no hay ningún proveedor conectado llamado «${providerId}» (freevibe setup conecta uno)`,
    };
  }
  const modelId = ref.slice(providerId.length + 1);
  // Gone from the list, or listed only with that provider's own key (keyless Kilo keeps its :free models).
  return {
    en: `${ref}: ${provider.providerName} does not offer ${modelId} to you right now (it may be gone, or need your own key for that provider)`,
    es: `${ref}: ${provider.providerName} no te ofrece ${modelId} ahora mismo (puede que ya no exista o que necesite tu propia clave de ese proveedor)`,
  };
}

function ineligibleText(ref: string, model: LiveModelInfo): Localized {
  switch (model.ineligible) {
    case "route":
      return { en: `${ref} is a router: it picks another model on each request, so pick a fixed model`, es: `${ref} es un enrutador: elige otro modelo en cada petición, así que elige un modelo fijo` };
    case "superseded":
      return { en: `${ref} has been replaced by a newer version`, es: `${ref} se ha sustituido por una versión más nueva` };
    case "expires-soon":
      return { en: `${ref} is about to be retired`, es: `${ref} se va a retirar pronto` };
    case "price-guessed":
      return { en: `${ref} has no published price, so its spending cannot be capped`, es: `${ref} no tiene un precio publicado, así que su gasto no se puede limitar` };
    case "variant":
      return { en: `${ref} is a batch or private-compute (TEE) variant`, es: `${ref} es una variante por lotes o de cómputo privado (TEE)` };
    case "no-text":
      return { en: `${ref} only returns tool calls and never answers in text`, es: `${ref} solo devuelve llamadas a herramientas y nunca responde con texto` };
    default:
      return { en: `${ref} is kept out of the arena`, es: `${ref} está fuera de la arena` };
  }
}

/** Joins several reasons into one sentence body (each already starts with its model name). */
export function joinReasons(reasons: readonly Localized[]): Localized {
  return { en: reasons.map((reason) => reason.en).join("; "), es: reasons.map((reason) => reason.es).join("; ") };
}
