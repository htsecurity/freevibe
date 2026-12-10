import type { Localized } from "../catalog/schema.js";

/**
 * The accessibility lines of `freevibe --help`: how to reach the simple text mode and the colour and
 * character switches. The long version is docs/accessibility.md (docs/accesibilidad.md).
 */
export const ACCESSIBILITY_HELP: readonly Localized[] = [
  {
    en: "--plain: simple text mode, no animations or redrawing (screen readers, old terminals); also FREEVIBE_TUI=plain",
    es: "--plain: modo de texto simple, sin animaciones ni redibujado (lectores de pantalla, terminales antiguas); también FREEVIBE_TUI=plain",
  },
  {
    en: "Colours: /theme, or FREEVIBE_THEME=dark|light|high-contrast|none; NO_COLOR=1; FREEVIBE_ASCII=1 (no special characters); FREEVIBE_REDUCED_MOTION=1",
    es: "Colores: /tema, o FREEVIBE_THEME=dark|light|high-contrast|none; NO_COLOR=1; FREEVIBE_ASCII=1 (sin caracteres especiales); FREEVIBE_REDUCED_MOTION=1",
  },
];
