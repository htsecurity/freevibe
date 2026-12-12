/**
 * The browser half of S6 (web spec §5.2, §5.3): the slash palette ranks `/meta` commands exactly as the
 * TUI's completeSlash does; a `ui-open` id maps to one browser target; the reducer turns `shell-output`,
 * `card`, `ui-open`, `activity` and a new `session-opened` into the page's model; the S6 wire validators
 * refuse what they cannot read. Pure modules only (no DOM).
 */
import { afterEach, describe, expect, it } from "vitest";
import { completeSlash } from "../src/app/slash.js";
import { BASIC_COMMANDS } from "../src/app/views/help.js";
import { getLang, setLang } from "../src/lib/lang.js";
import type { ProjectState, WireFrame } from "../src/web/protocol.js";
import { commandMeta } from "../src/web/routes/meta.js";
import { commandsOf, PALETTE_MAX_ROWS, paletteMatches } from "../web/project/command-match.js";
import { applyFrame, modelFromState, takeUiOpen, type ProjectModel } from "../web/project/model.js";
import { uiOpenTarget } from "../web/project/ui-open.js";
import { handoffOf, infoCardOf, modeCycleOf, undoPlanOf } from "../web/project/wire-tools.js";

const initialLang = getLang();
afterEach(() => setLang(initialLang, false));

describe("the slash palette", () => {
  const commands = commandsOf({ commands: JSON.parse(JSON.stringify(commandMeta())) as unknown }) ?? [];

  it("reads every command /meta sends", () => {
    expect(commands.length).toBe(commandMeta().length);
  });

  for (const lang of ["es", "en"] as const) {
    it(`ranks like the TUI's completeSlash in ${lang}`, () => {
      setLang(lang, false);
      for (const typed of ["/", "/m", "/mo", "/co", "/de", "/re", "/model", "/modo", "/s", "/p", "/zz"]) {
        const tui = completeSlash(typed, typed.length)?.candidates.map((candidate) => candidate.insert) ?? [];
        expect(paletteMatches(commands, typed, lang).map((match) => match.name), typed).toEqual(tui);
      }
    });
  }

  it("draws every basic command a bare / offers, so ↓ reaches /salir", () => {
    expect(PALETTE_MAX_ROWS).toBeGreaterThanOrEqual(BASIC_COMMANDS.length);
    expect(paletteMatches(commands, "/", "es").slice(0, PALETTE_MAX_ROWS).map((match) => match.command.id)).toEqual(BASIC_COMMANDS);
  });

  it("marks a terminal-only command so the row can say so", () => {
    const terminal = commands.filter((command) => command.web === "terminal-only");
    for (const command of terminal) expect(command.webReason, command.id).toBeDefined();
  });
});

describe("a ui-open in the browser", () => {
  it("opens the panel of its command, with the typed argument", () => {
    expect(uiOpenTarget({ panel: "/reanudar" })).toEqual({ kind: "panel", panel: "sessions" });
    expect(uiOpenTarget({ panel: "/diff" })).toEqual({ kind: "panel", panel: "changes" });
    expect(uiOpenTarget({ panel: "/permisos" })).toEqual({ kind: "panel", panel: "grants" });
    expect(uiOpenTarget({ panel: "/pensamiento", arg: "3" })).toEqual({ kind: "panel", panel: "thoughts", arg: "3" });
    expect(uiOpenTarget({ panel: "palette" })).toEqual({ kind: "panel", panel: "commands" });
    expect(uiOpenTarget({ panel: "/ayuda" })).toEqual({ kind: "panel", panel: "commands" });
  });

  it("moves the page, opens the Modo menu, switches language or closes the project", () => {
    expect(uiOpenTarget({ panel: "/ajustes" })).toEqual({ kind: "route", hash: "#/ajustes/general" });
    expect(uiOpenTarget({ panel: "/claves" })).toEqual({ kind: "route", hash: "#/proveedores" });
    expect(uiOpenTarget({ panel: "/modo" })).toEqual({ kind: "mode-menu" });
    expect(uiOpenTarget({ panel: "/idioma", arg: "EN" })).toEqual({ kind: "lang", lang: "en" });
    expect(uiOpenTarget({ panel: "/idioma" })).toEqual({ kind: "lang" });
    expect(uiOpenTarget({ panel: "/salir" })).toEqual({ kind: "close" });
  });

  it("opens the S7 and S8 page a typed command names, now that the pages are joined (J2)", () => {
    const pages: Readonly<Record<string, string>> = {
      "/herramientas": "#/ajustes/herramientas", "/configurar": "#/ajustes/herramientas", "/ide": "#/ajustes/herramientas",
      "/privacidad": "#/ajustes/privacidad", "/uso": "#/ajustes/sistema", "/doctor": "#/ajustes/sistema", "/setup": "#/bienvenida",
      "/advisor": "#/ajustes/agente", "/subtareas": "#/ajustes/agente", "/local": "#/ajustes/ia-local", "/pensar": "#/ajustes/ia-local",
      "/roles": "#/ajustes/modelos", "/apis": "#/proveedores",
    };
    for (const [panel, hash] of Object.entries(pages)) expect(uiOpenTarget({ panel })).toEqual({ kind: "route", hash });
  });

  it("says plainly when a command's panel is a later slice", () => {
    expect(uiOpenTarget({ panel: "/esfuerzo" })).toEqual({ kind: "not-yet", command: "/esfuerzo" });
  });

  it("opens the sandbox panel for a bare /sandbox (S9b P56)", () => {
    expect(uiOpenTarget({ panel: "/sandbox" })).toEqual({ kind: "sandbox" });
  });
});

const state = {
  pid: "p1", name: "demo", displayPath: "~/demo", chatOnly: false, lastSeq: 0, transcript: [], pending: [], queue: [],
  session: { id: "s-one", resumed: false }, turn: undefined, snapshot: undefined,
} as unknown as ProjectState;

let seq = 0;
const frame = (e: Record<string, unknown>): WireFrame => ({ seq: ++seq, e } as unknown as WireFrame);
const fold = (model: ProjectModel, events: readonly Record<string, unknown>[]): ProjectModel => events.map(frame).reduce(applyFrame, model);

describe("the project model with S6 frames", () => {
  it("adds the ! card with where it ran and whether the model got it", () => {
    const model = fold(modelFromState(state), [{ type: "shell-output", command: "ls", output: "a\nb", sentToModel: false, where: "host" }]);
    expect(model.items.at(-1)).toMatchObject({ kind: "shell", command: "ls", output: "a\nb", sentToModel: false, where: "host" });
  });

  it("adds a typed command's info card and drops one it cannot read", () => {
    const card = { kind: "loops", title: { es: "Bucles", en: "Loops" }, lines: [{ text: { es: "Ninguno", en: "None" }, tone: "ok" }] };
    const model = fold(modelFromState(state), [{ type: "card", card }, { type: "card", card: { kind: "loops" } }]);
    expect(model.items.filter((item) => item.kind === "card")).toHaveLength(1);
  });

  it("keeps a ui-open until the page takes it", () => {
    const model = fold(modelFromState(state), [{ type: "ui-open", panel: "/diff" }]);
    expect(model.uiOpen).toEqual({ panel: "/diff" });
    expect(takeUiOpen(model).uiOpen).toBeUndefined();
  });

  it("runs Stop for any activity, and only a turn is turnActive", () => {
    const shell = fold(modelFromState(state), [{ type: "activity", kind: "shell", state: "start" }]);
    expect(shell.activity).toBe("shell");
    expect(shell.turnActive).toBe(false);
    expect(fold(shell, [{ type: "activity", kind: "shell", state: "end" }]).activity).toBeUndefined();
  });

  it("asks for /state again whenever a conversation opens, chat-only ones (no id) too (S6-R1-04)", () => {
    const other = fold(modelFromState(state), [{ type: "session-opened", id: "s-two", resumed: true }]);
    expect(other.needsReset).toBe(true);
    const chatOnly = modelFromState({ ...state, chatOnly: true, session: { resumed: false } });
    expect(chatOnly.sessionId).toBeUndefined();
    expect(fold(chatOnly, [{ type: "session-opened", id: "", resumed: false }]).needsReset).toBe(true);
    // Resuming the open conversation again brings its handoff block: /state has it too.
    expect(fold(modelFromState(state), [{ type: "session-opened", id: "s-one", resumed: true }]).needsReset).toBe(true);
  });
});

describe("the S6 wire validators", () => {
  it("read a mode cycle and refuse an unknown mode", () => {
    expect(modeCycleOf({ result: { status: "applied" }, mode: "plan" })).toEqual({ result: { status: "applied" }, mode: "plan" });
    expect(modeCycleOf({ result: { status: "applied" }, mode: "root" })).toBeUndefined();
  });

  it("read an undo plan or its reason, nothing else", () => {
    expect(undoPlanOf({ unavailable: "sandbox" })).toEqual({ unavailable: "sandbox" });
    expect(undoPlanOf({ id: "t1", createdAt: 1, files: [{ rel: "a.ts", state: "changed", action: "restore" }] })).toBeDefined();
    expect(undoPlanOf({ id: "t1", createdAt: 1, files: [{ rel: "a.ts", state: "gone", action: "restore" }] })).toBeUndefined();
    expect(undoPlanOf({ files: "x" })).toBeUndefined();
  });

  it("read a handoff and an info card, refusing a broken one", () => {
    expect(handoffOf({ objective: "fix", files: ["a.ts"], ended: "done" })).toMatchObject({ objective: "fix", files: ["a.ts"] });
    expect(handoffOf({ objective: 3 })).toBeUndefined();
    expect(infoCardOf({ kind: "stats", title: { es: "t", en: "t" }, lines: [] })).toBeDefined();
    expect(infoCardOf({ kind: "stats", title: "t", lines: [] })).toBeUndefined();
    expect(infoCardOf({ kind: "stats", title: { es: "t", en: "t" }, lines: [{ text: 3 }] })).toBeUndefined();
  });
});
