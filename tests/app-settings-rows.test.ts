/** /ajustes shows every saved preference with its current value. */
import { afterEach, describe, expect, it } from "vitest";
import { settingsRows, settingsSavedLine } from "../src/app/commands/settings-rows.js";
import type { AppState } from "../src/app/app-state.js";
import { setLang } from "../src/lib/lang.js";

afterEach(() => setLang("en"));

const base: AppState = {
  trustedFolders: {}, privacyAck: true, projectModels: {}, mode: "ask", ui: "auto", thinking: false, tierPreference: "balanced",
  effort: "medium", autoAdvisor: true, autoSubtasks: true, sandboxNetwork: "online", spanishOffered: false, roleModels: {},
};
const details = (state: AppState): Record<string, string> => Object.fromEntries(settingsRows(state).map((row) => [row.value, String(row.detail)]));

describe("/settings rows", () => {
  it("every row carries its current value, defaults included", () => {
    setLang("en");
    expect(settingsRows(base).every((row) => String(row.detail ?? "") !== "")).toBe(true);
    expect(details(base)).toEqual({
      mode: "Ask", effort: "medium", steps: "30 (default)", budget: "None", cost: "$0.50 (default)", advisor: "On", subtasks: "On",
      net: "Online", context: "Automatic", thinking: "Off", ui: "Automatic", theme: "Automatic", shell: "Automatic", lang: "English",
    });
  });

  it("shows changed values, in Spanish too", () => {
    setLang("es");
    const changed: AppState = { ...base, mode: "plan", effort: "high", stepCap: 80, budgetUsd: 5, autoAdvisor: false, sandboxNetwork: "offline", localNumCtx: 8192, thinking: true, ui: "plain", shell: "/bin/zsh" };
    expect(details(changed)).toMatchObject({
      effort: "alto", steps: "80", advisor: "Desactivado", subtasks: "Activado", net: "Sin conexión", context: "8192 tokens",
      thinking: "Activado", ui: "Texto simple", shell: "/bin/zsh", lang: "Español",
    });
    expect(details(changed).budget).toContain("5");
    expect(String(settingsSavedLine())).toBe("Se guarda en ~/.freevibe/app.json. Cada fila muestra su valor actual.");
  });

  it("never prints control characters from a saved shell path", () => {
    expect(details({ ...base, shell: "/bin/z\u001b[31msh" }).shell).not.toContain("\u001b");
  });
});
