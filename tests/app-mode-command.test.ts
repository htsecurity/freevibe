import { APPLIED } from "../src/agent/service/action-result.js";
import { beforeEach, describe, expect, it } from "vitest";
import { hostModeAfterSandbox, modeFor, nextMode, PERMISSION_MODES } from "../src/app/app-state.js";
import { CYCLE_MODES } from "../src/app/modes.js";
import { sessionModeFor } from "../src/agent/service/slash-dispatch.js";
import { helpDetailLines } from "../src/app/views/help.js";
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
    setSessionMode: (mode: PermissionMode) => { log.modes.push(mode); return Promise.resolve(APPLIED); },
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

/** Answers each picker with the next value in `path`; after that, the preselected row (Cancel on a confirm card). */
function along(path: readonly unknown[]): Answer {
  let step = 0;
  return (prompt) => (step < path.length ? path[step++] : prompt.options[prompt.initialIndex]?.value);
}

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
    const { app, log } = fakeApp({ answer: along(["more", undefined]) });
    await sessionModeCommand(app, "");
    const full = log.prompts[1]?.options.find((option) => option.value === "full");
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

  it("is offered under Más modos…, and picking it still asks", async () => {
    const { app, log } = fakeApp({ answer: along(["more", "full"]) });
    await sessionModeCommand(app, "");
    expect(plain(log.prompts[1]?.options.map((option) => option.label) ?? [])).toEqual(["Auto", "Permisos completos", "Aceptar todo"]);
    expect(log.prompts).toHaveLength(3);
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

  it("describes Auto under Más modos…: outside the sandbox, tests ask once the AI wrote something", async () => {
    const { app, log } = fakeApp({ answer: along(["more", undefined]) });
    await sessionModeCommand(app, "");
    const auto = log.prompts[1]?.options.find((option) => option.value === "auto");
    expect(plain(auto?.detail ? [auto.detail] : [])).toEqual([
      "Edita archivos y ejecuta los tests y builds del proyecto (npm test, pytest, make…); fuera del sandbox, si la IA ha escrito algo, preguntan antes; el resto de comandos pregunta",
    ]);
  });

  it("manual prints the Mode line before switching: the service clears the grants and its notice prints after it (S3-R2-03)", async () => {
    const { app, log } = fakeApp();
    const order: string[] = [];
    const tracked: ModeApp = { ...app, commit: (...rows) => { order.push("commit"); app.commit(...rows); }, setSessionMode: (mode) => { order.push("set"); return app.setSessionMode(mode); } };
    await sessionModeCommand(tracked, "manual");
    expect(log.modes).toEqual(["ask"]);
    expect(log.committed).toEqual(["Modo: Preguntar"]);
    expect(order).toEqual(["commit", "set"]);
  });

  it("prints the usage for an unknown mode", async () => {
    const { app, log } = fakeApp();
    await sessionModeCommand(app, "turbo");
    expect(log.modes).toEqual([]);
    expect(log.committed).toEqual(["Usa preguntar, auto-editar, auto, plan, completo o aceptar-todo."]);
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

  it("Shift+Tab cycles Preguntar → Editar sin preguntar → Solo planear → Preguntar", () => {
    expect(CYCLE_MODES).toEqual(["ask", "auto-edit", "plan"]);
    expect((["ask", "auto-edit", "plan"] as const).map(nextMode)).toEqual(["auto-edit", "plan", "ask"]);
  });

  it("from auto, full or accept-all Shift+Tab goes to ask", () => {
    expect((["auto", "full", "accept-all"] as const).map(nextMode)).toEqual(["ask", "ask", "ask"]);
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

describe("/modo: three basic modes, the rest under Más modos…", () => {
  it("/modo page 1 shows 3 modes, one line each, and Más modos…", async () => {
    const { app, log } = fakeApp({ answer: () => undefined });
    await sessionModeCommand(app, "");
    const page1 = log.prompts[0];
    expect(page1).toBeDefined();
    if (!page1) return;
    expect(page1.options.map((o) => o.value)).toEqual(["ask", "auto-edit", "plan", "more"]);
    expect(page1.options.every((o) => o.detail === undefined || !/bash|PowerShell|npm|pytest/u.test(plain([o.detail])[0] ?? ""))).toBe(true);
    expect(plain(page1.options.map((o) => o.label))).toEqual([
      "Preguntar — pregunta antes de cambiar archivos o ejecutar comandos",
      "Editar sin preguntar — cambia archivos sin preguntar; pregunta antes de ejecutar comandos",
      "Solo planear — lee y propone un plan, sin cambiar nada",
      "Más modos…",
    ]);
    expect(page1.options.every((o) => o.detail === undefined)).toBe(true);
    expect(log.modes).toEqual([]);
  });

  it("says the same in English", async () => {
    setLang("en");
    const { app, log } = fakeApp({ answer: () => undefined });
    await sessionModeCommand(app, "");
    expect(plain(log.prompts[0]?.options.map((o) => o.label) ?? []).map((row) => row.split(" — ")[0])).toEqual(["Ask", "Edit without asking", "Plan only", "More modes…"]);
  });

  it("picking a basic mode on page 1 switches to it", async () => {
    const { app, log } = fakeApp({ answer: along(["plan"]) });
    await sessionModeCommand(app, "");
    expect(log.modes).toEqual(["plan"]);
    expect(log.committed).toEqual(["Modo: Solo planear"]);
  });

  it("Más modos… lists Auto, Permisos completos and Aceptar todo, and Aceptar todo keeps its danger card", async () => {
    const { app, log } = fakeApp({ answer: along(["more", "accept-all"]) });
    await sessionModeCommand(app, "");
    const page2 = log.prompts[1];
    const acceptAllCard = log.prompts[2];
    expect(page2?.options.map((o) => o.value)).toEqual(["auto", "full", "accept-all"]);
    expect(acceptAllCard?.tone).toBe("danger");
    expect(log.modes).toEqual([]);
  });

  it("Esc on Más modos… changes nothing", async () => {
    const { app, log } = fakeApp({ answer: along(["more", undefined]) });
    await sessionModeCommand(app, "");
    expect(log.prompts).toHaveLength(2);
    expect(log.modes).toEqual([]);
    expect(log.committed).toEqual([]);
  });

  it("/ayuda modo carries the shell fine print", () => {
    const helpModo = plain(helpDetailLines("modo", viewContext(100, "es"))).join(" ");
    expect(helpModo).toMatch(/PowerShell|bash/u);
    setLang("en");
    expect(plain(helpDetailLines("mode", viewContext(100, "en"))).join(" ")).toMatch(/PowerShell/u);
  });

  it("the footer, the web and /modo use the same new names, and each name typed back selects its mode", () => {
    expect(plain([modeLabel("auto-edit")])[0]).toBe("Editar sin preguntar");
    expect(plain([modeLabel("plan")])[0]).toBe("Solo planear");
    expect(["Editar sin preguntar", "Solo planear", "Edit without asking", "Plan only", "auto-editar"].map(sessionModeFor)).toEqual(["auto-edit", "plan", "auto-edit", "plan", "auto-edit"]);
    expect(["EDITAR SIN PREGUNTAR", "solo  planear", "plan ONLY"].map(sessionModeFor)).toEqual(["auto-edit", "plan", "plan"]);
    setLang("en");
    expect(plain([modeLabel("auto-edit"), modeLabel("plan")])).toEqual(["Edit without asking", "Plan only"]);
  });

  it("/modo Solo planear, typed with its two words, switches to plan", async () => {
    const { app, log } = fakeApp();
    await sessionModeCommand(app, "Solo planear");
    expect(log.prompts).toEqual([]);
    expect(log.modes).toEqual(["plan"]);
  });
});
