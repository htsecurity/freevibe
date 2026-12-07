/**
 * Slice A recheck (R-7): /privado (freevibe/agent-private) includes cloud providers that do not train on
 * the data (Cloudflare), so its copy never promises that nothing leaves the computer.
 */
import { afterAll, describe, expect, it } from "vitest";
import { HELP_COMMANDS } from "../src/app/views/help.js";
import { modelPickerPrompt } from "../src/app/views/model-picker.js";
import { getLang, setLang } from "../src/lib/lang.js";
import { plain, viewContext } from "./app-views-fixtures.js";

const NEW = {
  es: "tu modelo local y proveedores que no entrenan con tus datos",
  en: "your local model and providers that don't train on your data",
} as const;
const PROMISES = /no sale nada|nothing leaves|solo (tu )?modelo local|only (your )?local model|local-only/i;

describe("R-7: the /privado copy", () => {
  const lang = getLang();
  afterAll(() => setLang(lang));

  it.each(["es", "en"] as const)("model picker row for the private route (%s)", (language) => {
    const ctx = viewContext(120, language);
    const row = modelPickerPrompt({ current: "freevibe/agent", models: [] }, ctx).options.find((option) => option.value === "freevibe/agent-private");
    const detail = plain(row?.detail === undefined ? [] : [row.detail])[0] ?? "";
    expect(detail).toContain(NEW[language]);
    expect(detail).not.toMatch(PROMISES);
  });

  it.each(["es", "en"] as const)("/help summary of /privado (%s)", (language) => {
    const entry = HELP_COMMANDS.find((item) => item.id === "/privado");
    const summary = entry?.summary[language] ?? "";
    expect(summary).toContain(NEW[language]);
    expect(summary).not.toMatch(PROMISES);
  });
});
