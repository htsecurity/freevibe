/**
 * CLI leftovers of the web egress slice: --help documents the -p web rules in both languages, and
 * --sandbox on a command that is not the app exits 2 instead of being silently ignored.
 */
import type * as Terminal from "../src/lib/term.js";
import type * as Gateway from "../src/commands/gateway.js";
import { beforeEach, describe, expect, it, vi } from "vitest";

const deps = vi.hoisted(() => ({ line: vi.fn(), error: vi.fn(), status: vi.fn(async () => 0), app: vi.fn(async () => 0) }));
vi.mock("../src/lib/term.js", async (original) => ({
  ...await original<typeof Terminal>(),
  isInteractive: () => false,
  out: { line: deps.line, error: deps.error },
}));
vi.mock("../src/commands/gateway.js", async (original) => {
  const real = await original<typeof Gateway>();
  return { ...real, statusCommand: { ...real.statusCommand, run: deps.status } };
});
vi.mock("../src/commands/app.js", () => ({ runAppCommand: deps.app }));

import { main } from "../src/cli.js";

beforeEach(() => vi.clearAllMocks());

const printed = (): string => deps.line.mock.calls.map((call) => String(call[0])).join("\n");

describe("app --help: the -p web rules (the global --help points to it)", () => {
  it("English", async () => {
    await expect(main(["--help", "--lang", "en"])).resolves.toBe(0);
    expect(printed()).toContain("--allow-web[=HOSTS]");
    expect(printed()).toContain("What -p may do on the web, with your tests and in a new folder (--allow-web, --allow-tests, --trust): freevibe app --help");
    expect(printed()).not.toContain("--trust: with -p");
    deps.line.mockClear();
    await expect(main(["app", "--help", "--lang", "en"])).resolves.toBe(0);
    const help = printed();
    expect(help).toContain("--allow-web[=HOSTS]");
    expect(help).toContain("--trust: with -p in a folder freevibe has never opened, trust that folder and run");
    expect(help).toContain("without it, -p fetches only documentation sites (MDN, Python, Node, npm, PyPI, docs.rs, crates.io, Go, TypeScript, React, Next.js…); web search stays on");
    expect(help).toContain("--allow-web: any public site (prints a warning");
    expect(help).toContain("--allow-web=a.com,b.org: those exact sites too");
    expect(help).toContain("those exact sites too (repeated, the lists add up)");
    expect(help).toContain("Same rules with --sandbox");
    expect(help).not.toContain("always on in --sandbox");
    // --allow-web=HOSTS still exits 3 for a site it does not name: only bare --allow-web lifts the rule.
    expect(help).toContain("Unless --allow-web is given bare, a fetch from a site that is neither a documentation site nor listed in --allow-web=HOSTS is refused and the run exits 3, like a refused command");
    expect(help).not.toContain("Without --allow-web, a fetch");
    // Review D-R3-1: local, private and non-http targets are refused with any --allow-web, and exit 3 too.
    expect(help).toContain("A fetch of a local or private address (localhost, 10.x, 169.254.x…) or of a URL that is not http(s) is always refused, bare --allow-web included, and the run exits 3 too");
  });

  it("Spanish", async () => {
    await expect(main(["--help", "--lang", "es"])).resolves.toBe(0);
    expect(printed()).toContain("--allow-web[=WEBS]");
    expect(printed()).toContain("Qué puede hacer -p en la web, con tus tests y en una carpeta nueva (--allow-web, --allow-tests, --trust): freevibe app --help");
    deps.line.mockClear();
    await expect(main(["app", "--help", "--lang", "es"])).resolves.toBe(0);
    const help = printed();
    expect(help).toContain("--allow-web[=WEBS]");
    expect(help).toContain("sin él, -p solo descarga webs de documentación (MDN, Python, Node, npm, PyPI, docs.rs, crates.io, Go, TypeScript, React, Next.js…); la búsqueda web sigue activa");
    expect(help).toContain("--allow-web: cualquier web pública (muestra un aviso");
    expect(help).toContain("--allow-web=a.com,b.org: también esas webs exactas");
    expect(help).toContain("también esas webs exactas (si lo repites, las listas se suman)");
    expect(help).toContain("Las mismas reglas con --sandbox");
    expect(help).not.toContain("siempre activo con --sandbox");
    expect(help).toContain("Salvo con --allow-web a secas, una descarga de una web que no sea de documentación ni esté en --allow-web=WEBS se rechaza y la ejecución sale con código 3, como un comando rechazado");
    expect(help).not.toContain("Sin --allow-web, una descarga");
    expect(help).toContain("Una descarga de una dirección local o privada (localhost, 10.x, 169.254.x…) o de una URL que no sea http(s) se rechaza siempre, también con --allow-web a secas, y la ejecución también sale con código 3");
  });
});

describe("--sandbox outside the app", () => {
  it("freevibe status --sandbox exits 2 with a clear message and does not run status", async () => {
    await expect(main(["status", "--sandbox", "--lang", "en"])).resolves.toBe(2);
    expect(deps.status).not.toHaveBeenCalled();
    expect(deps.error).toHaveBeenCalledWith(expect.stringContaining("--sandbox only works with the app"));
  });

  it("Spanish message too; status without --sandbox still runs", async () => {
    await expect(main(["status", "--sandbox", "--lang", "es"])).resolves.toBe(2);
    expect(deps.error).toHaveBeenCalledWith(expect.stringContaining("--sandbox solo funciona con la app"));
    await expect(main(["status", "--lang", "en"])).resolves.toBe(0);
    expect(deps.status).toHaveBeenCalledOnce();
  });

  it("the app still takes --sandbox", async () => {
    await expect(main(["-p", "task", "--sandbox"])).resolves.toBe(0);
    expect(deps.app).toHaveBeenCalledOnce();
  });
});

// Review D-R3-2: every --allow-web reaches the app, not just the last one.
describe("a repeated --allow-web", () => {
  it("passes every occurrence, in order, to the app", async () => {
    await expect(main(["-p", "task", "--allow-web=a.com", "--allow-web", "b.com,c.org", "--allow-web"])).resolves.toBe(0);
    expect(deps.app).toHaveBeenCalledWith(expect.objectContaining({ allowWeb: ["a.com", "b.com,c.org", true] }));
  });

  it("passes nothing extra when the flag is absent", async () => {
    await expect(main(["-p", "task"])).resolves.toBe(0);
    expect(deps.app).toHaveBeenCalledWith(expect.not.objectContaining({ allowWeb: expect.anything() as unknown }));
  });
});
