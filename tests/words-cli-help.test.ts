import type * as Terminal from "../src/lib/term.js";
import { beforeEach, describe, expect, it, vi } from "vitest";

const deps = vi.hoisted(() => ({ line: vi.fn(), error: vi.fn(), home: vi.fn(async () => 0), app: vi.fn(async () => 0) }));
vi.mock("../src/lib/term.js", async (original) => ({
  ...await original<typeof Terminal>(),
  isInteractive: () => false,
  out: { line: deps.line, error: deps.error },
}));
vi.mock("../src/commands/home.js", () => ({ homeCommand: { run: deps.home } }));
vi.mock("../src/commands/app.js", () => ({ runAppCommand: deps.app }));

import { COMMANDS, main } from "../src/cli.js";
import { COMMAND_HELP, nearestName } from "../src/cli-help.js";
import { stripSgr } from "./helpers/fake-tty.js";

beforeEach(() => vi.clearAllMocks());

const text = (mock: typeof deps.line): string => mock.mock.calls.map((call) => stripSgr(String(call[0] ?? ""))).join("\n");

async function run(argv: readonly string[]): Promise<{ code: number; out: string; err: string }> {
  vi.clearAllMocks();
  const code = await main(argv);
  return { code, out: text(deps.line), err: text(deps.error) };
}

describe("a mistyped shell command", () => {
  it("suggests the nearest command and does not print the whole help (en)", async () => {
    const { code, out, err } = await run(["statsu", "--lang", "en"]);
    expect(code).toBe(2);
    expect(err).toBe('unknown command "statsu". Did you mean: freevibe status?');
    expect(out).toBe('See all commands: freevibe help\nTo give freevibe a task, put it in quotes: freevibe "add a contact form"');
  });

  it("suggests the nearest command in Spanish", async () => {
    const { code, out, err } = await run(["statsu", "--lang", "es"]);
    expect(code).toBe(2);
    expect(err).toBe('comando desconocido "statsu". ¿Querías decir: freevibe status?');
    expect(out).toBe('Todos los comandos: freevibe help\nPara darle una tarea a freevibe, ponla entre comillas: freevibe "añade un formulario de contacto"');
  });

  it("with nothing close, says so in one line and points to the help", async () => {
    const { code, out, err } = await run(["frobnicate", "--lang", "en"]);
    expect(code).toBe(2);
    expect(err).toBe('unknown command "frobnicate".');
    expect(out).toBe('See all commands: freevibe help\nTo give freevibe a task, put it in quotes: freevibe "add a contact form"');
  });

  it("finds aliases, 'app' and 'help', and never guesses from a very short word", () => {
    const names = ["app", "help", ...COMMANDS.flatMap((command) => [command.name, ...(command.aliases ?? [])])];
    expect(nearestName("conectr", names)).toBe("conectar");
    expect(nearestName("ap", names)).toBe("app");
    expect(nearestName("hlep", names)).toBe("help");
    expect(nearestName("modles", names)).toBe("models");
    expect(nearestName("x", names)).toBeUndefined();
    expect(nearestName("frobnicate", names)).toBeUndefined();
  });
});

describe("freevibe help <command> and <command> --help", () => {
  it("'help status' prints the help of status, not the global help", async () => {
    const { code, out } = await run(["help", "status", "--lang", "en"]);
    expect(code).toBe(0);
    expect(out).toContain("freevibe status");
    expect(out).toContain("Show which free providers are ready and today's usage");
    expect(out).not.toContain("freevibe <command>");
    const same = await run(["status", "--help", "--lang", "en"]);
    expect(same.out).toBe(out);
  });

  it("'help nosuch' says the command does not exist and exits 2", async () => {
    const { code, err } = await run(["help", "statsu", "--lang", "en"]);
    expect(code).toBe(2);
    expect(err).toBe('unknown command "statsu". Did you mean: freevibe status?');
  });

  it("explains every flag of configure and gives an example (en and es)", async () => {
    const en = (await run(["configure", "--help", "--lang", "en"])).out;
    for (const flag of ["--model", "--default", "--print", "--yes", "--shell", "env"]) expect(en).toMatch(new RegExp(`^\\s+${flag}\\b.{12,}`, "mu"));
    expect(en).toContain("Options");
    expect(en).toContain("Examples");
    expect(en).toContain("freevibe configure claude-code");
    const es = (await run(["configure", "--help", "--lang", "es"])).out;
    expect(es).toContain("Opciones");
    expect(es).toContain("Ejemplos");
    expect(es).toContain("Escribe la configuración de un IDE o agente de código");
    expect(es).toMatch(/--print\s+Muestra/u);
  });

  it("'help web' in Spanish has no English placeholder or example (v0.4 run-terminal 4)", async () => {
    const es = (await run(["help", "web", "--lang", "es"])).out;
    expect(es).toContain("freevibe web [carpeta] [--port 4141] [--code] [--no-open] [--lang es|en]");
    expect(es).toMatch(/^\s+carpeta\s+La carpeta del proyecto/mu);
    expect(es).toContain("freevibe web mi-proyecto");
    expect(es).not.toContain("folder");
    expect(es).not.toContain("my-project");
    const en = (await run(["help", "web", "--lang", "en"])).out;
    expect(en).toContain("freevibe web [folder] [--port 4141] [--code] [--no-open] [--lang es|en]");
    expect(en).toMatch(/^\s+folder\s+The project folder to open/mu);
    expect(en).toContain("freevibe web my-project");
    expect(en).not.toContain("carpeta");
  });

  it("'help web' says --lang sets the terminal lines and the panel for this launch, and keeps the saved language (v0.4 pending, web --lang)", async () => {
    const en = (await run(["web", "--help", "--lang", "en"])).out;
    expect(en).toMatch(/--lang es\|en\s+The language of the lines in this terminal and of the panel this command opens\. Only for this launch: the language saved in the panel \(Settings, General, Language\) does not change/u);
    expect(en).not.toContain("The panel has its own language");
    const es = (await run(["web", "--help", "--lang", "es"])).out;
    expect(es).toMatch(/--lang es\|en\s+El idioma de las líneas de este terminal y del panel que abre este comando\. Solo esta vez: el idioma guardado en el panel \(Ajustes, General, Idioma\) no cambia/u);
    expect(es).not.toContain("El panel tiene su propio idioma");
  });

  // The commands of v0.3.4 by name: a command another slice adds later is not required to have details here.
  const DOCUMENTED = ["setup", "connect", "web", "start", "stop", "status", "serve", "configure", "ide", "keys", "test", "models", "tools", "doctor", "token", "update"];

  it("has options or an example for each of the 16 commands, in both languages", () => {
    for (const command of COMMANDS.filter((item) => DOCUMENTED.includes(item.name))) {
      const detail = COMMAND_HELP[command.name];
      expect(detail, command.name).toBeDefined();
      expect((detail?.examples.length ?? 0) + (detail?.options.length ?? 0), command.name).toBeGreaterThan(0);
      for (const option of detail?.options ?? []) {
        expect(option.text.en.length, `${command.name} ${option.flag}`).toBeGreaterThan(8);
        expect(option.text.es.length, `${command.name} ${option.flag}`).toBeGreaterThan(8);
        // Only flags and words the usage line really has.
        expect(command.usage, `${command.name} ${option.flag}`).toContain(option.flag.split(" ")[0] ?? option.flag);
      }
      for (const example of detail?.examples ?? []) expect(example.startsWith(`freevibe ${command.name}`), example).toBe(true);
    }
    expect(Object.keys(COMMAND_HELP).sort()).toEqual([...DOCUMENTED].sort());
  });

  it("'app --help' has a summary, says 'tarea' in Spanish and holds the -p web and test rules", async () => {
    const en = (await run(["app", "--help", "--lang", "en"])).out;
    expect(en).toContain("Open the terminal app");
    expect(en).toContain('-p "task"');
    expect(en).toContain("--allow-web: any public site (prints a warning");
    expect(en).toContain("--allow-tests: let -p run the project's tests and builds on your computer");
    const es = (await run(["app", "--help", "--lang", "es"])).out;
    expect(es).toContain("Abre la app de terminal");
    expect(es).toContain('-p "tarea"');
    expect(es).not.toContain('"task"');
    expect(es).toContain("--allow-web: cualquier web pública (muestra un aviso");
    expect((await run(["help", "app", "--lang", "en"])).out).toBe(en);
  });
});

describe("the global help", () => {
  it("starts with what to type, and points to 'app --help' for the -p rules instead of printing them (en)", async () => {
    const { code, out } = await run(["--help", "--lang", "en"]);
    expect(code).toBe(0);
    expect(out).toContain('Just type "freevibe" to open the app.');
    expect(out.indexOf('Just type "freevibe"')).toBeLessThan(out.indexOf("setup"));
    expect(out).toContain("freevibe help <command>");
    expect(out).toContain("freevibe app --help");
    expect(out).not.toContain("A fetch of a local or private address");
    expect(out.endsWith("github.com/htsecurity/freevibe · ⭐ star it if it helps")).toBe(true);
    // One screen of help: the commands (arena included), the `freevibe "task"` form, the two usage lines, the
    // accessibility options and the repo line with its star note (35 lines since v0.5.0).
    expect(out.split("\n").length).toBeLessThan(36);
  });

  it("says the same in Spanish, with 'tarea'", async () => {
    const { out } = await run(["help", "--lang", "es"]);
    expect(out).toContain('Escribe "freevibe" para abrir la app.');
    expect(out).toContain('-p "tarea"');
    expect(out).not.toContain('"task"');
    expect(out).toContain("freevibe help <comando>");
    expect(out.endsWith("github.com/htsecurity/freevibe · ⭐ ponle una estrella si te ayuda")).toBe(true);
  });
});
