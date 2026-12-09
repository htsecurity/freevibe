import { yesCancelCard } from "./cards-confirm.js";
export const CATALOG_COPY = {
    title: { en: "Update the free model catalog?", es: "¿Actualizar el catálogo de modelos gratis?" },
    body: {
        en: "freevibe downloads the latest list of free plans from its own page on GitHub. Open projects restart their gateway once their current turn ends.",
        es: "freevibe descarga la lista más reciente de planes gratis de su propia página en GitHub. Los proyectos abiertos reinician su gateway al terminar el turno en curso.",
    },
    failed: { en: "Update failed: {r}. Your current catalog was not changed.", es: "No se ha podido actualizar: {r}. Tu catálogo actual no ha cambiado." },
};
export const catalogUpdateCard = () => yesCancelCard(CATALOG_COPY.title, [CATALOG_COPY.body]);
