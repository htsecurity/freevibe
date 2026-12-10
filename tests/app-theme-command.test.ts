import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readAppState, updateAppState } from "../src/app/app-state.js";
import { parseThemeArg, themeCommand, type ThemeCommandApp } from "../src/app/commands/theme.js";
import { HELP_COMMANDS } from "../src/app/views/help.js";
import { getLang, setLang } from "../src/lib/lang.js";
import { freevibePaths } from "../src/lib/paths.js";
import type { SafeText } from "../src/lib/safe-text.js";
import type { ChoicePrompt } from "../src/tui/screen.js";
import type { ThemeChoice } from "../src/tui/theme.js";

interface Fake {
  readonly app: ThemeCommandApp;
  readonly lines: SafeText[];
  readonly saved: ThemeChoice[];
  readonly prompts: ChoicePrompt<unknown>[];
}

function fakeApp(current: ThemeChoice | undefined, pick?: ThemeChoice): Fake {
  const lines: SafeText[] = [];
  const saved: ThemeChoice[] = [];
  const prompts: ChoicePrompt<unknown>[] = [];
  const app: ThemeCommandApp = {
    state: current === undefined ? {} : { theme: current },
    commit: (...added) => { lines.push(...added); },
    saveTheme: async (theme) => { saved.push(theme); },
    screen: { choose: async <T>(prompt: ChoicePrompt<T>): Promise<T> => { prompts.push(prompt); return (pick ?? prompt.cancelValue) as T; } },
  };
  return { app, lines, saved, prompts };
}

describe("/theme", () => {
  const lang = getLang();
  afterEach(() => setLang(lang));

  it("is in the help list as /theme and /tema", () => {
    const entry = HELP_COMMANDS.find((command) => command.id === "/tema");
    expect(entry?.names).toEqual({ es: ["/tema"], en: ["/theme"] });
  });

  it("understands theme names in English and Spanish", () => {
    expect(parseThemeArg("light")).toBe("light");
    expect(parseThemeArg("Claro")).toBe("light");
    expect(parseThemeArg("oscuro")).toBe("dark");
    expect(parseThemeArg("high contrast")).toBe("high-contrast");
    expect(parseThemeArg("alto-contraste")).toBe("high-contrast");
    expect(parseThemeArg("ninguno")).toBe("none");
    expect(parseThemeArg("auto")).toBe("auto");
    expect(parseThemeArg("constructor")).toBeUndefined();
    expect(parseThemeArg("")).toBeUndefined();
  });

  it("saves a named theme and says when it applies", async () => {
    setLang("en");
    const fake = fakeApp(undefined);
    await themeCommand(fake.app, "light", {});
    expect(fake.saved).toEqual(["light"]);
    expect(fake.lines).toEqual(["Colours: Light background. They apply the next time you open freevibe."]);
    expect(fake.prompts).toHaveLength(0);
  });

  it("answers in Spanish", async () => {
    setLang("es");
    const fake = fakeApp(undefined);
    await themeCommand(fake.app, "alto contraste", {});
    expect(fake.saved).toEqual(["high-contrast"]);
    expect(fake.lines).toEqual(["Colores: Alto contraste. Se aplican la próxima vez que abras freevibe."]);
  });

  it("opens a picker with the current theme first when no name is given", async () => {
    setLang("en");
    const fake = fakeApp("light", "high-contrast");
    await themeCommand(fake.app, "", {});
    expect(fake.prompts[0]?.title).toBe("Colours");
    expect(fake.prompts[0]?.options.map((option) => option.label)).toEqual(["Light background", "Automatic", "Dark background", "High contrast", "No colours", "Cancel"]);
    expect(fake.saved).toEqual(["high-contrast"]);
  });

  it("saves nothing when the picker is cancelled or the name is unknown", async () => {
    setLang("en");
    const cancelled = fakeApp(undefined);
    await themeCommand(cancelled.app, "", {});
    expect(cancelled.saved).toEqual([]);
    const unknown = fakeApp(undefined);
    await themeCommand(unknown.app, "solarized", {});
    expect(unknown.saved).toEqual([]);
    expect(unknown.lines).toEqual(["Themes: auto, dark, light, high-contrast, none. Example: /theme light"]);
  });

  it("warns when FREEVIBE_THEME overrides the saved choice", async () => {
    setLang("en");
    const fake = fakeApp(undefined);
    await themeCommand(fake.app, "light", { FREEVIBE_THEME: "dark" });
    expect(fake.lines[1]).toBe("Note: FREEVIBE_THEME=dark is set in this terminal and wins over this setting.");
    const same = fakeApp(undefined);
    await themeCommand(same.app, "dark", { FREEVIBE_THEME: "dark" });
    expect(same.lines).toHaveLength(1);
  });
});

describe("the theme setting in app.json", () => {
  beforeEach(async () => {
    vi.stubEnv("FREEVIBE_HOME", await mkdtemp(join(tmpdir(), "fv-theme-")));
  });
  afterEach(() => vi.unstubAllEnvs());

  it("is unset by default, persists, and ignores a name it does not know", async () => {
    expect((await readAppState()).theme).toBeUndefined();
    await updateAppState((state) => ({ ...state, theme: "light" }));
    expect((await readAppState()).theme).toBe("light");
    await writeFile(freevibePaths().appState, JSON.stringify({ theme: "solarized", ui: "plain" }));
    const state = await readAppState();
    expect(state.theme).toBeUndefined();
    expect(state.ui).toBe("plain");
  });
});
