/**
 * The join of S5–S9 (web spec §13): each slice brought its own string catalogue, spread into one table in
 * i18n-strings.ts. A key two catalogues both define is shadowed by the later spread, so one page shows the
 * other page's words (the S8 Ajustes › Agente heading read «Modo: {value}…» from S6). Every catalogue's
 * words must be the ones the page shows, in both languages.
 */
import { describe, expect, it } from "vitest";
import { EN_ADMIN, ES_ADMIN } from "../web/i18n-admin.js";
import { PROJECT_EN, PROJECT_ES } from "../web/i18n-project.js";
import { EN, ES } from "../web/i18n-strings.js";
import { EN_USAGE, ES_USAGE } from "../web/i18n-usage.js";
import { MODELS_EN, MODELS_ES } from "../web/i18n-models.js";
import { MODEL_SETTINGS_EN, MODEL_SETTINGS_ES } from "../web/i18n-models-settings.js";

/** S6 replaced these on purpose (its tools catalogue words them for the whole page, P23): not a clash. */
const SUPERSEDED: Readonly<Record<string, readonly string[]>> = { "project (S5)": ["toolOutput"] };

const CATALOGUES = [
  { name: "admin (S8)", es: ES_ADMIN, en: EN_ADMIN },
  { name: "usage (S8)", es: ES_USAGE, en: EN_USAGE },
  { name: "project (S5)", es: PROJECT_ES, en: PROJECT_EN },
  { name: "models (S7)", es: MODELS_ES, en: MODELS_EN },
  { name: "model settings (S7)", es: MODEL_SETTINGS_ES, en: MODEL_SETTINGS_EN },
] as const;

describe("joined i18n catalogues (§13)", () => {
  for (const catalogue of CATALOGUES) {
    it(`every ${catalogue.name} string is the one the page shows`, () => {
      const table = { es: ES as Readonly<Record<string, string>>, en: EN as Readonly<Record<string, string>> };
      const shadowed = (["es", "en"] as const).flatMap((lang) =>
        Object.entries(catalogue[lang] as Readonly<Record<string, string>>)
          .filter(([key, value]) => table[lang][key] !== value && !(SUPERSEDED[catalogue.name] ?? []).includes(key))
          .map(([key, value]) => `${lang}:${key} ${JSON.stringify(value)} shows ${JSON.stringify(table[lang][key])}`),
      );
      expect(shadowed).toEqual([]);
    });
  }
});
