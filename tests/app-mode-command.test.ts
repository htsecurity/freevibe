import { beforeEach, describe, expect, it } from "vitest";
import { hostModeAfterSandbox, modeFor, nextMode, PERMISSION_MODES } from "../src/app/app-state.js";
import { sessionModeCommand, type ModeApp } from "../src/app/commands/mode.js";
import { modeLabel } from "../src/app/views/footer.js";
import type { PermissionMode } from "../src/agent/types.js";
import { setLang } from "../src/lib/lang.js";
import type { SafeText } from "../src/lib/safe-text.js";
import type { ChoicePrompt } from "../src/tui/screen.js";
import { plain, viewContext } from "./app-views-fixtures.js";

type Answer = "default" | "yes" | ((prompt: ChoicePrompt<unknown>) => unknown);

interface Log {
  readonly modes: PermissionMode[];
  readonly committed: string[];
  readonly prompts: ChoicePrompt<unknown>[];
}

function fakeApp(options: { readonly answer?: Answer; readonly sandbox?: boolean } = {}): { app: ModeApp; log: Log } {
  const log: Log = { modes: [], committed: [], prompts: [] };
  const answer = options.answer ?? "default";
  const app: ModeApp = {
    chatOnly: false,
    sandboxSession: options.sandbox ? {} : undefined,
    view: () => viewContext(100, "es"),
    commit: (...rows: readonly SafeText[]) => { log.committed.push(...plain(rows)); },
    setSessionMode: (mode: PermissionMode) => { log.modes.push(mode); },
    screen: {
      choose: async <T>(prompt: ChoicePrompt<T>): Promise<T> => {
        log.prompts.push(prompt as ChoicePrompt<unknown>);
        if (typeof answer === "function") return answer(prompt as ChoicePrompt<unknown>) as T;
        const row = answer === "yes" ? prompt.options[0] : prompt.options[prompt.initialIndex];
        return row ? row.value : prompt.cancelValue;
      },
    },
  };
  return { app, log };
}

beforeEach(() => setLang("es"));

describe("/modo completo (full permissions)", () => {
  it("asks first on the host, with Cancel preselected, and Enter keeps the mode", async () => {
    const { app, log } = fakeApp();
    await sessionModeCommand(app, "completo");
    const prompt = log.prompts[0];
    expect(prompt).toBeDefined();
    if (!prompt) return;
    expect(plain([prompt.title])).toEqual(["¿Activar permisos completos durante esta sesión?"]);
    expect(plain([prompt.options[prompt.initialIndex]?.label ?? prompt.title])).toEqual(["Cancelar"]);
    expect(plain(prompt.body).join(" ")).toContain("git y todo lo demás siguen preguntando");
    expect(plain(prompt.body).join(" ")).toContain("deja que la IA escriba código y lo ejecute con los scripts del proyecto");
    expect(prompt.bodyWrap).toBe("words");
    expect(log.modes).toEqual([]);
  });

  it("the confirmation says exactly what runs unasked, that the rest asks, and that only the sandbox isolates (es and en)", async () => {
    const es = fakeApp();
    await sessionModeCommand(es.app, "completo");
    const esBody = plain(es.log.prompts[0]?.body ?? []).join(" ");
    expect(esBody).toContain("Sin preguntar, el agente lee archivos, ejecuta cualquier script del proyecto (npm run …, make …), también deploy o publish si existen, y cambia archivos dentro del proyecto.");
    expect(esBody).not.toContain("git status");
    expect(esBody).toContain("git y todo lo demás siguen preguntando. En PowerShell, pregunta cualquier comando; con un shell que no sea bash ni /bin/sh en /ajustes (zsh, fish…), pregunta todo salvo consultas como ls o pwd, que no preguntan en ningún modo.");
    expect(esBody).toContain("En tu ordenador, el modo Permisos completos deja que la IA escriba código y lo ejecute con los scripts del proyecto");
    expect(esBody).toContain("Para aislarlo de verdad, usa el sandbox");
    expect(esBody).not.toContain("comandos locales conocidos");
    setLang("en");
    const en = fakeApp();
    await sessionModeCommand(en.app, "full");
    const enBody = plain(en.log.prompts[0]?.body ?? []).join(" ");
    expect(enBody).toContain("Without asking, the agent reads files, runs any project script (npm run …, make …), deploy or publish too if they exist, and changes files inside the project.");
    expect(enBody).not.toContain("git status");
    expect(enBody).toContain("git and everything else still ask. In PowerShell, every command asks; with a shell other than bash or /bin/sh in /settings (zsh, fish…), everything asks except look-ups such as ls or pwd, which no mode asks about.");
    expect(enBody).toContain("On your computer, Full permissions mode lets the AI write code and run it through the project's scripts");
    expect(enBody).toContain("To really isolate it, use the sandbox");
  });

  it("the picker describes Full's rule", async () => {
    const { app, log } = fakeApp({ answer: () => undefined });
    await sessionModeCommand(app, "");
    const full = log.prompts[0]?.options.find((option) => option.value === "full");
    const detail = plain(full?.detail === undefined ? [] : [full.detail]).join(" ");
    expect(detail).toContain("leer archivos, ejecutar cualquier script del proyecto (npm run …, make …), también deploy o publish si existen, y cambiar archivos dentro del proyecto");
    expect(detail).toContain("git y todo lo demás siguen preguntando");
    expect(detail).toContain("En PowerShell, todo pregunta; con un shell que no sea bash ni /bin/sh en /ajustes, todo pregunta salvo consultas como ls o pwd, que no preguntan en ningún modo");
  });

  it("switches after an explicit yes", async () => {
    const { app, log } = fakeApp({ answer: "yes" });
    await sessionModeCommand(app, "full");
    expect(log.modes).toEqual(["full"]);
    expect(log.committed).toEqual(["Modo: Permisos completos"]);
  });

  it("needs no dialog inside the sandbox", async () => {
    const { app, log } = fakeApp({ sandbox: true });
    await sessionModeCommand(app, "completo");
    expect(log.prompts).toEqual([]);
    expect(log.modes).toEqual(["full"]);
  });

  it("is offered in the picker, and picking it still asks", async () => {
    let step = 0;
    const { app, log } = fakeApp({ answer: (prompt) => (step++ === 0 ? prompt.options.find((option) => option.value === "full")?.value : prompt.options[prompt.initialIndex]?.value) });
    await sessionModeCommand(app, "");
    expect(plain(log.prompts[0]?.options.map((option) => option.label) ?? [])).toEqual(["Preguntar", "Auto-editar", "Auto", "Solo plan", "Permisos completos", "Cancelar"]);
    expect(log.prompts).toHaveLength(2);
    expect(log.modes).toEqual([]);
  });
});

describe("/modo", () => {
  it("switches to auto without a dialog", async () => {
    const { app, log } = fakeApp();
    await sessionModeCommand(app, "auto");
    expect(log.prompts).toEqual([]);
    expect(log.modes).toEqual(["auto"]);
  });

  it("describes Auto in the picker: outside the sandbox, tests ask once the AI wrote something", async () => {
    const { app, log } = fakeApp();
    await sessionModeCommand(app, "");
    const auto = log.prompts[0]?.options.find((option) => option.value === "auto");
    expect(plain(auto?.detail ? [auto.detail] : [])).toEqual([
      "Edita archivos y ejecuta los tests y builds del proyecto (npm test, pytest, make…); fuera del sandbox, si la IA ha escrito algo, preguntan antes; el resto de comandos pregunta",
    ]);
  });

  it("manual prints the Mode line before switching: the service clears the grants and its notice prints after it (S3-R2-03)", async () => {
    const { app, log } = fakeApp();
    const order: string[] = [];
    const tracked: ModeApp = { ...app, commit: (...rows) => { order.push("commit"); app.commit(...rows); }, setSessionMode: (mode) => { order.push("set"); app.setSessionMode(mode); } };
    await sessionModeCommand(tracked, "manual");
    expect(log.modes).toEqual(["ask"]);
    expect(log.committed).toEqual(["Modo: Preguntar"]);
    expect(order).toEqual(["commit", "set"]);
  });

  it("prints the usage for an unknown mode", async () => {
    const { app, log } = fakeApp();
    await sessionModeCommand(app, "turbo");
    expect(log.modes).toEqual([]);
    expect(log.committed).toEqual(["Usa preguntar, auto-editar, auto, plan o completo."]);
  });
});

describe("saved modes and Shift+Tab", () => {
  it("never save or parse full: it is session-only", () => {
    expect(PERMISSION_MODES).toEqual(["ask", "auto-edit", "auto", "plan"]);
    expect(modeFor("full")).toBeUndefined();
    expect(modeFor("completo")).toBeUndefined();
    expect(modeFor("auto")).toBe("auto");
    expect(modeFor("manual")).toBe("ask");
  });

  it("Shift+Tab cycles ask → auto-edit → auto → plan → ask, and full goes back to ask", () => {
    expect(nextMode("ask")).toBe("auto-edit");
    expect(nextMode("auto-edit")).toBe("auto");
    expect(nextMode("auto")).toBe("plan");
    expect(nextMode("plan")).toBe("ask");
    expect(nextMode("full")).toBe("ask");
  });

  it("full does not survive leaving the sandbox", () => {
    expect(hostModeAfterSandbox("full", { sandboxDefault: false, saved: "auto" })).toBe("ask");
    expect(hostModeAfterSandbox("auto", { sandboxDefault: true, saved: "ask" })).toBe("auto");
  });

  it("every mode has a label", () => {
    for (const mode of ["ask", "auto-edit", "auto", "full", "plan"] as const) {
      expect(plain([modeLabel(mode)])[0]?.length).toBeGreaterThan(0);
    }
  });
});
