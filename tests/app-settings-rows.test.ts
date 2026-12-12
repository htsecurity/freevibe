/** /ajustes: five basics on page 1 and "Avanzado…" with the rest, Equipo de modelos first; each row shows its value now. */
import { afterEach, describe, expect, it } from "vitest";
import { BASIC_SETTINGS, modelDetail, settingsRows } from "../src/app/commands/settings-rows.js";
import type { AppState } from "../src/app/app-state.js";
import { setLang } from "../src/lib/lang.js";
import type { ChoiceOption } from "../src/tui/screen.js";

afterEach(() => setLang("en"));

const state: AppState = {
  trustedFolders: {}, privacyAck: true, projectModels: {}, mode: "ask", ui: "auto", thinking: false, tierPreference: "balanced",
  effort: "medium", autoAdvisor: true, autoSubtasks: true, modelTeam: false, sandboxNetwork: "online", spanishOffered: false, roleModels: {},
};
type Row = ChoiceOption<string>;
const labels = (rows: readonly Row[]): string[] => rows.map((row) => String(row.label));
const keys = (rows: readonly Row[]): string[] => rows.map((row) => row.value);
const value = (row: Row | undefined): string => String(row?.detail ?? "");
const details = (rows: readonly Row[]): Record<string, string> => Object.fromEntries(rows.map((row) => [row.value, value(row)]));

describe("/ajustes page 1 (the basics)", () => {
  it("page 1 shows Modelo, Modo, Idioma, Colores, Tope de gasto and Avanzado…", () => {
    setLang("es");
    expect(labels(settingsRows(state, "basic"))).toEqual(["Modelo", "Modo", "Idioma", "Colores", "Tope de gasto", "Avanzado…"]);
    expect(keys(settingsRows(state, "basic"))).toEqual([...BASIC_SETTINGS, "advanced"]);
    expect(BASIC_SETTINGS).toEqual(["model", "mode", "lang", "theme", "budget"]);
  });

  it("in English too", () => {
    expect(labels(settingsRows(state, "basic"))).toEqual(["Model", "Mode", "Language", "Colours", "Spend cap", "Advanced…"]);
  });

  it("every basic setting carries its value now; Modelo's comes from the session (modelDetail)", () => {
    expect(details(settingsRows(state, "basic"))).toMatchObject({ mode: "Ask", lang: "English", theme: "Automatic", budget: "None" });
    // The name the welcome's «Usando X» line uses: the API's display name when known.
    expect(String(modelDetail("kilo/meta/muse-ember-1.1:free", false, { name: "Meta: Muse Ember 1.1 (free)" }))).toBe("Muse Ember 1.1");
    // Otherwise the tidy id the footer shows.
    expect(String(modelDetail("kilo/acme/coder:free", false))).toBe("Coder");
    setLang("es");
    expect(String(modelDetail("freevibe/agent-private", false))).toBe("Privado");
    expect(String(modelDetail("freevibe/agent", true))).toBe("automático");
    // With the team off a session never runs on the automatic route: it has no model yet (Task 4's "Sin modelo").
    expect(String(modelDetail("freevibe/agent", false))).toBe("Sin modelo");
  });

  it("no file path line", () => {
    setLang("es");
    const plainCard = [...labels(settingsRows(state, "basic")), ...Object.values(details(settingsRows(state, "basic"))), ...labels(settingsRows(state, "advanced")), ...Object.values(details(settingsRows(state, "advanced")))].join("\n");
    expect(plainCard).not.toMatch(/app\.json|\.freevibe/u);
  });
});

describe("/ajustes → Avanzado…", () => {
  it("Avanzado… starts with Equipo de modelos, off by default, and keeps every other setting", () => {
    setLang("es");
    expect(keys(settingsRows(state, "advanced"))[0]).toBe("team");
    expect(String(settingsRows(state, "advanced")[0]?.label)).toBe("Equipo de modelos");
    expect(value(settingsRows(state, "advanced")[0])).toBe("Desactivado");
    expect(keys(settingsRows(state, "advanced"))).toEqual(expect.arrayContaining(["effort", "steps", "cost", "advisor", "subtasks", "net", "context", "thinking", "ui", "shell"]));
    // Every setting is on exactly one page.
    const all = [...keys(settingsRows(state, "basic")), ...keys(settingsRows(state, "advanced"))].filter((key) => key !== "advanced");
    expect(new Set(all).size).toBe(all.length);
    expect(all).toHaveLength(16);
  });

  it("every advanced row carries its current value, defaults included", () => {
    expect(details(settingsRows({ ...state, modelTeam: true }, "advanced"))).toEqual({
      team: "On", effort: "medium", steps: "30 (default)", cost: "$0.50 (default)", advisor: "On", subtasks: "On",
      net: "Online", context: "Automatic", thinking: "Off", ui: "Automatic", shell: "Automatic",
    });
  });

  it("with the team off, the Avanzado rows for the advisor and subtasks say they need Equipo de modelos", () => {
    setLang("es");
    expect(details(settingsRows(state, "advanced")).advisor).toMatch(/Equipo de modelos/u);
    expect(details(settingsRows(state, "advanced"))).toMatchObject({
      advisor: "Activado · se aplica con Equipo de modelos",
      subtasks: "Activado · se aplica con Equipo de modelos",
    });
    // They keep their saved value.
    expect(details(settingsRows({ ...state, autoAdvisor: false }, "advanced")).advisor).toBe("Desactivado · se aplica con Equipo de modelos");
    setLang("en");
    expect(details(settingsRows(state, "advanced")).subtasks).toBe("On · applies with the model team");
    // With the team on, the plain value.
    expect(details(settingsRows({ ...state, modelTeam: true }, "advanced")).advisor).toBe("On");
  });

  it("shows changed values, in Spanish too", () => {
    setLang("es");
    const changed: AppState = { ...state, modelTeam: true, mode: "plan", effort: "high", stepCap: 80, budgetUsd: 5, autoAdvisor: false, sandboxNetwork: "offline", localNumCtx: 8192, thinking: true, ui: "plain", shell: "/bin/zsh" };
    expect(details(settingsRows(changed, "advanced"))).toMatchObject({
      team: "Activado", effort: "alto", steps: "80", advisor: "Desactivado", subtasks: "Activado", net: "Sin conexión", context: "8192 tokens",
      thinking: "Activado", ui: "Texto simple", shell: "/bin/zsh",
    });
    expect(details(settingsRows(changed, "basic"))).toMatchObject({ lang: "Español" });
    expect(details(settingsRows(changed, "basic")).budget).toContain("5");
  });

  it("never prints control characters from a saved shell path", () => {
    expect(details(settingsRows({ ...state, shell: "/bin/z\u001b[31msh" }, "advanced")).shell).not.toContain("\u001b");
  });
});
