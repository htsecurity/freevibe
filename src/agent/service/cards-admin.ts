/**
 * The confirms the web's Proveedores, Herramientas and Sistema pages ask (web spec §1.5 kinds
 * `confirm/key-remove` for Quitar API, `confirm/configure-apply`, `confirm/ide-apply`, `confirm/shutdown`):
 * yes/cancel with Cancel preselected. Pure.
 */
import { fill, type CardSpec } from "./card-spec.js";
import { yesCancelCard } from "./cards-confirm.js";

export const ADMIN_COPY = {
  configureTitle: { en: "Write the configuration of {t}?", es: "¿Escribir la configuración de {t}?" },
  configureBody: {
    en: "{n} file(s) change. Each changed file is backed up first; files that hold freevibe's key are only readable by you.",
    es: "Cambian {n} archivo(s). Antes se guarda una copia de cada archivo que cambia; los que llevan la clave de freevibe solo los puedes leer tú.",
  },
  ideTitle: { en: "Install {x} in {e}?", es: "¿Instalar {x} en {e}?" },
  ideBody: { en: "freevibe runs the editor's own command to install the extension.", es: "freevibe ejecuta el comando del propio editor para instalar la extensión." },
  customRemoveTitle: { en: "Remove the custom API {p}?", es: "¿Quitar la API personalizada {p}?" },
  customRemoveKeyBody: { en: "Its saved key is deleted too.", es: "También se borra su clave guardada." },
  shutdownTitle: { en: "Shut down freevibe?", es: "¿Apagar freevibe?" },
  shutdownBody: {
    en: "freevibe will shut down: this panel, running tasks and the gateway your editors use.",
    es: "Se cerrará freevibe: este panel, las tareas en marcha y el gateway que usan tus editores.",
  },
} as const;

export const configureApplyCard = (tool: string, files: number): CardSpec =>
  yesCancelCard(fill(ADMIN_COPY.configureTitle, { t: tool }), [fill(ADMIN_COPY.configureBody, { n: files })]);

export const ideApplyCard = (extension: string, editor: string): CardSpec => yesCancelCard(fill(ADMIN_COPY.ideTitle, { x: extension, e: editor }), [ADMIN_COPY.ideBody]);

/** Quitar API (S8-R2-04): asked as `confirm/key-remove`, since it deletes the API's stored key too. */
export const customRemoveCard = (name: string, withKey: boolean): CardSpec =>
  yesCancelCard(fill(ADMIN_COPY.customRemoveTitle, { p: name }), withKey ? [ADMIN_COPY.customRemoveKeyBody] : []);

export const shutdownCard = (): CardSpec => yesCancelCard(ADMIN_COPY.shutdownTitle, [ADMIN_COPY.shutdownBody], "careful");
