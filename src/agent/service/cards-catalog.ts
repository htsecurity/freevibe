/**
 * `confirm/catalog-update` (web spec §2.6, P29, P100): the free-model catalog is downloaded from freevibe's
 * fixed source and every open project's gateway restarts. The TUI's /actualizar runs it at once (a risky
 * palette entry); the web asks first because a click is cheaper than a typed command. Pure.
 */
import type { CardSpec, Localized } from "./card-spec.js";
import { yesCancelCard } from "./cards-confirm.js";

export const CATALOG_COPY = {
  title: { en: "Update the free model catalog?", es: "¿Actualizar el catálogo de modelos gratis?" },
  body: {
    en: "freevibe downloads the latest list of free plans from its own page on GitHub. Open projects restart their gateway once their current turn ends.",
    es: "freevibe descarga la lista más reciente de planes gratis de su propia página en GitHub. Los proyectos abiertos reinician su gateway al terminar el turno en curso.",
  },
  failed: { en: "Update failed: {r}. Your current catalog was not changed.", es: "No se ha podido actualizar: {r}. Tu catálogo actual no ha cambiado." },
} as const satisfies Record<string, Localized>;

export const catalogUpdateCard = (): CardSpec => yesCancelCard(CATALOG_COPY.title, [CATALOG_COPY.body]);
