/**
 * Accept all in the terminal (spec 2026-12-11): `/modo aceptar-todo` draws its own danger card on the host
 * (Cancel preselected) before the service applies it; a sandbox session gets one line and no card; the
 * picker offers it last, after Full; the footer names it in the danger colour; `--accept-all` is for the
 * interactive app only.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { ACCEPT_ALL_COPY, ACCEPT_ALL_SANDBOX_REFUSAL } from "../src/agent/service/copy.js";
import { acceptAllFlagError } from "../src/app/accept-all-flag.js";
import { sessionModeCommand, type ModeApp } from "../src/app/commands/mode.js";
import { footerLines, modeLabel } from "../src/app/views/footer.js";
import { ACCEPT_ALL_MODE_DETAIL, helpDetailLines } from "../src/app/views/help.js";
import type { PermissionMode } from "../src/agent/types.js";
import { setLang } from "../src/lib/lang.js";
import { APPLIED } from "../src/agent/service/action-result.js";
import type { SafeText } from "../src/lib/safe-text.js";
import type { ChoicePrompt } from "../src/tui/screen.js";
import { plain, viewContext } from "./app-views-fixtures.js";

type Answer = "default" | "yes" | ((prompt: ChoicePrompt<unknown>) => unknown);

function fakeApp(options: { readonly answer?: Answer; readonly sandbox?: boolean; readonly chatOnly?: boolean; readonly refuse?: "no-session" | "host-only" } = {}) {
  const log = { modes: [] as PermissionMode[], committed: [] as string[], prompts: [] as ChoicePrompt<unknown>[] };
  const answer = options.answer ?? "default";
  const app: ModeApp = {
    chatOnly: options.chatOnly === true,
    sandboxSession: options.sandbox === true ? {} : undefined,
    view: () => viewContext(100, "es"),
    commit: (...rows: readonly SafeText[]) => { log.committed.push(...plain(rows)); },
    setSessionMode: (mode: PermissionMode) => {
      log.modes.push(mode);
      return Promise.resolve(options.refuse === undefined ? APPLIED : { status: "refused", code: options.refuse } as const);
    },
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

describe("/modo aceptar-todo on the host", () => {
  it("asks first with its own danger card, Cancel preselected; Enter keeps the mode", async () => {
    const { app, log } = fakeApp();
    await sessionModeCommand(app, "aceptar-todo");
    const prompt = log.prompts[0];
    if (!prompt) throw new Error("no card");
    expect(plain([prompt.title])).toEqual(["¿Aceptar todo sin preguntar durante esta sesión?"]);
    expect(prompt.tone).toBe("danger");
    expect(prompt.bodyWrap).toBe("words");
    expect(plain([prompt.options[prompt.initialIndex]?.label ?? prompt.title])).toEqual(["Cancelar"]);
    expect(plain(prompt.body)).toEqual(ACCEPT_ALL_COPY.body.map((line) => line.es));
    expect(log.modes).toEqual([]);
    expect(log.committed).toEqual([]);
  });

  it("switches after an explicit yes and says so", async () => {
    const { app, log } = fakeApp({ answer: "yes" });
    await sessionModeCommand(app, "accept-all");
    expect(log.modes).toEqual(["accept-all"]);
    expect(log.committed).toEqual(["Modo: Aceptar todo"]);
  });

  it("asks in English too", async () => {
    setLang("en");
    const { app, log } = fakeApp();
    await sessionModeCommand(app, "bypass");
    const title = log.prompts[0]?.title;
    expect(plain(title ? [title] : [])).toEqual(["Accept everything without asking for this session?"]);
    expect(plain(log.prompts[0]?.body ?? [])).toEqual(ACCEPT_ALL_COPY.body.map((line) => line.en));
  });

  it("chat-only runs no command: no card", async () => {
    const { app, log } = fakeApp({ chatOnly: true });
    await sessionModeCommand(app, "todo");
    expect(log.prompts).toEqual([]);
    expect(log.modes).toEqual(["accept-all"]);
  });
});

describe("/modo aceptar-todo in the sandbox", () => {
  it("prints why, shows no card and keeps the mode", async () => {
    const { app, log } = fakeApp({ sandbox: true, answer: "yes" });
    await sessionModeCommand(app, "aceptar-todo");
    expect(log.prompts).toEqual([]);
    expect(log.modes).toEqual([]);
    expect(log.committed).toEqual([ACCEPT_ALL_SANDBOX_REFUSAL.es]);
  });
});

describe("the /modo picker", () => {
  it("offers Accept all under Más modos…, last, after Full, with its rule as detail", async () => {
    let step = 0;
    const { app, log } = fakeApp({ answer: () => (step++ === 0 ? "more" : undefined) });
    await sessionModeCommand(app, "");
    const options = log.prompts[1]?.options ?? [];
    expect(plain(options.map((option) => option.label))).toEqual(["Auto", "Permisos completos", "Aceptar todo"]);
    const accept = options.find((option) => option.value === "accept-all");
    expect(plain(accept?.detail ? [accept.detail] : []).join(" ")).toContain("Solo esta sesión y solo en tu ordenador.");
  });

  it("its rule says computed arguments still run in tools that only take files, as the card does (es and en)", async () => {
    let step = 0;
    const { app, log } = fakeApp({ answer: () => (step++ === 0 ? "more" : undefined) });
    await sessionModeCommand(app, "");
    const accept = (log.prompts[1]?.options ?? []).find((option) => option.value === "accept-all");
    const detail = plain(accept?.detail ? [accept.detail] : []).join(" ");
    expect(detail).toContain("argumentos calculados ($FLAGS, $(…)), salvo en herramientas que solo reciben archivos como cp o ls.");
    expect(ACCEPT_ALL_MODE_DETAIL.en).toContain("computed arguments ($FLAGS, $(…)), except for tools that only take files such as cp or ls.");
    expect(ACCEPT_ALL_COPY.body[1]?.es).toContain("salvo en herramientas que solo reciben archivos como cp o ls");
    expect(plain(helpDetailLines("modo", viewContext(100, "es"))).join(" ")).toContain("salvo en herramientas que solo reciben archivos como cp o ls");
  });

  it("picking it still asks", async () => {
    let step = 0;
    const { app, log } = fakeApp({ answer: (prompt) => (step === 0 ? (step++, "more") : step === 1 ? (step++, "accept-all") : prompt.options[prompt.initialIndex]?.value) });
    await sessionModeCommand(app, "");
    expect(log.prompts).toHaveLength(3);
    expect(log.prompts[2]?.tone).toBe("danger");
    expect(log.modes).toEqual([]);
  });

  it("the usage names it", async () => {
    const { app, log } = fakeApp();
    await sessionModeCommand(app, "turbo");
    expect(log.committed).toEqual(["Usa preguntar, auto-editar, auto, plan, completo o aceptar-todo."]);
  });
});

describe("the footer", () => {
  it("names it in es and en", () => {
    expect(plain([modeLabel("accept-all")])).toEqual(["Aceptar todo"]);
    setLang("en");
    expect(plain([modeLabel("accept-all")])).toEqual(["Accept all"]);
  });

  it("draws it in the danger colour, not Full's warning colour", () => {
    const ctx = viewContext(120, "es");
    const footer = footerLines({ model: "freevibe/agent", context: { estimate: 9_000 }, turnRequests: 0, meters: [], mode: "accept-all", chatOnly: false, running: false }, ctx).join("\n");
    expect(footer).toContain(ctx.theme.style.danger(modeLabel("accept-all")));
    expect(footer).not.toContain(ctx.theme.style.warning(modeLabel("accept-all")));
  });
});

describe("--accept-all", () => {
  it("is fine on its own and with the app's other flags", () => {
    expect(acceptAllFlagError({ acceptAll: true, prompt: false, sandbox: false, mode: false })).toBeUndefined();
    expect(acceptAllFlagError({ acceptAll: false, prompt: true, sandbox: true, mode: true })).toBeUndefined();
  });

  it.each([
    [{ prompt: true, sandbox: false, mode: false }, "--accept-all no funciona con -p: -p solo hace lo que permiten sus opciones (--allow-edits, --allow-command, --allow-tests, --allow-web)."],
    [{ prompt: false, sandbox: true, mode: false }, "--accept-all es solo para tu ordenador: no funciona con --sandbox."],
    [{ prompt: false, sandbox: false, mode: true }, "Usa --accept-all o --mode, no los dos."],
  ])("is refused with %o", (flags, es) => {
    const errorIn = (): string[] => {
      const error = acceptAllFlagError({ acceptAll: true, ...flags });
      return plain(error ? [error] : []);
    };
    setLang("es");
    expect(errorIn()).toEqual([es]);
    setLang("en");
    expect(errorIn()[0]).toMatch(/^(--accept-all|Use --accept-all or --mode)/u);
  });
});

describe("/modo when the service refuses (review 2026-12-11)", () => {
  it("prints why instead of a mode that did not change", async () => {
    const { app, log } = fakeApp({ answer: "yes", refuse: "no-session" });
    await sessionModeCommand(app, "aceptar-todo");
    expect(log.committed).toEqual(["El modo no ha cambiado: no hay ninguna sesión abierta."]);
  });

  it("a host-only refusal says Accept all is for this computer", async () => {
    const { app, log } = fakeApp({ answer: "yes", refuse: "host-only" });
    await sessionModeCommand(app, "aceptar-todo");
    expect(log.committed).toEqual([ACCEPT_ALL_SANDBOX_REFUSAL.es]);
  });
});
