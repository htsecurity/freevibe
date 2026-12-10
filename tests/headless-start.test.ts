/**
 * What -p says before and while it waits (src/app/headless-start.ts): the untrusted-folder message names
 * both ways forward in English and Spanish, a --model the gateway cannot resolve gets the closest known
 * names, and the waiting line appears only after a silent request, never on a quick one.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closestModelNames, createWaitingLine, notAllowedLine, trustedNowLines, unknownModelMessage, untrustedFolderMessage, WAITING_LINE_DELAY_MS } from "../src/app/headless-start.js";
import type { AgentEvent } from "../src/agent/types.js";
import { setLang } from "../src/lib/lang.js";
import type { Runtime } from "../src/lib/runtime.js";
import { keysFor, testCatalog, testConfig } from "./helpers/fixtures.js";

const CLOSED = "http://127.0.0.1:9/v1";
const runtime = { catalog: testCatalog({ alpha: CLOSED, beta: CLOSED }), config: testConfig(), keys: keysFor("ALPHA_API_KEY") } as unknown as Runtime;
const LIVE = ["alpha/alpha-coder", "alpha/vendor/big-model:free", "beta/beta-coder"];

afterEach(() => { setLang("en"); vi.useRealTimers(); });

describe("-p in a folder never opened", () => {
  it("says the folder is not trusted and names both ways forward (en)", () => {
    setLang("en");
    expect(untrustedFolderMessage()).toBe('This folder is not trusted yet. Run "freevibe" here once and choose "Yes, trust this folder and start", or add --trust to this command to trust it now.');
  });

  it("says the same in Spanish, with the card's own option label", () => {
    setLang("es");
    expect(untrustedFolderMessage()).toBe('Esta carpeta aún no es de confianza. Ejecuta "freevibe" aquí una vez y elige «Sí, confiar en esta carpeta y empezar», o añade --trust a este comando para confiar en ella ahora.');
  });

  it("--trust says what was saved and repeats the trust card's privacy fact", () => {
    setLang("en");
    const lines = trustedNowLines("/tmp/proj", { name: "Kilo AI Gateway", mayTrain: true });
    expect(lines[0]).toContain("Trusted this folder from now on (--trust): /tmp/proj.");
    expect(lines[0]).toContain("--allow-edits");
    expect(lines[1]).toBe("Free Kilo AI Gateway may log prompts. Use /local or your own API key for private code.");
    expect(trustedNowLines("/tmp/proj", { name: "Kilo AI Gateway", mayTrain: false })).toHaveLength(1);
    expect(trustedNowLines("/tmp/proj", undefined)).toHaveLength(1);
  });

  it("a folder name cannot smuggle terminal sequences into the line", () => {
    const [line = ""] = trustedNowLines("/tmp/a\u001b[2Jb\nc", undefined);
    expect(line).not.toContain("\u001b");
    expect(line).not.toContain("\n");
  });
});

describe("--model the gateway cannot resolve", () => {
  it("is refused with a pointer to the list when nothing is close (en and es)", () => {
    setLang("en");
    expect(unknownModelMessage("nonexistent-model-xyz", runtime, LIVE)).toBe("No model called «nonexistent-model-xyz». Model names look like <provider>/<model>. See them all with: freevibe models");
    setLang("es");
    expect(unknownModelMessage("nonexistent-model-xyz", runtime, LIVE)).toBe("No hay ningún modelo llamado «nonexistent-model-xyz». Los nombres tienen la forma <proveedor>/<modelo>. Míralos todos con: freevibe models");
  });

  it("suggests the closest known names for a typo or a name given without its provider", () => {
    setLang("en");
    expect(unknownModelMessage("alpha-codr", runtime, LIVE)).toBe("No model called «alpha-codr». Did you mean alpha/alpha-coder? See them all with: freevibe models");
    expect(closestModelNames("big-model:free", LIVE)).toEqual(["alpha/vendor/big-model:free"]);
    expect(closestModelNames("xy", LIVE)).toEqual([]);
  });

  it("lets through every name the gateway resolves: an alias, and any model id of a known provider", () => {
    expect(unknownModelMessage("alpha/alpha-coder", runtime, LIVE)).toBeUndefined();
    expect(unknownModelMessage("alpha/a-model-listed-nowhere", runtime, [])).toBeUndefined();
    expect(unknownModelMessage("freevibe/coder", runtime, LIVE)).toBeUndefined();
    expect(unknownModelMessage("coder", runtime, LIVE)).toBeUndefined();
  });

  it("strips terminal sequences from the echoed name", () => {
    expect(unknownModelMessage("bad\u001b[31mname", runtime, LIVE)).not.toContain("\u001b");
  });
});

describe("the waiting line", () => {
  const attempt = (model: string): AgentEvent => ({ type: "attempt", n: 1, provider: "kilo", model });
  let lines: string[];
  beforeEach(() => { lines = []; vi.useFakeTimers(); setLang("en"); });
  const line = (delayMs?: number) => createWaitingLine({ write: (text) => { lines.push(text); }, ...(delayMs === undefined ? {} : { delayMs }) });

  it("names the model once a request has been silent for 3 s, in the interface language", () => {
    const waiting = line();
    waiting.observe(attempt("meta/slow:free"));
    waiting.observe({ type: "upstream", provider: "kilo", model: "meta/slow:free", status: 200 });
    vi.advanceTimersByTime(WAITING_LINE_DELAY_MS - 1);
    expect(lines).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(lines).toEqual(["Waiting for kilo/meta/slow:free… (Ctrl+C to stop)"]);
    vi.advanceTimersByTime(60_000);
    expect(lines).toHaveLength(1);

    setLang("es");
    lines = [];
    const espera = line();
    espera.observe(attempt("meta/slow:free"));
    vi.advanceTimersByTime(WAITING_LINE_DELAY_MS);
    expect(lines).toEqual(["Esperando a kilo/meta/slow:free… (Ctrl+C para parar)"]);
  });

  it("prints nothing when the answer starts in time, or after stop", () => {
    const quick = line();
    quick.observe(attempt("kilo-auto/free"));
    vi.advanceTimersByTime(1_000);
    quick.observe({ type: "text", text: "OK" });
    vi.advanceTimersByTime(60_000);
    const stopped = line();
    stopped.observe(attempt("kilo-auto/free"));
    stopped.stop();
    vi.advanceTimersByTime(60_000);
    stopped.observe(attempt("another/model"));
    vi.advanceTimersByTime(60_000);
    expect(lines).toEqual([]);
  });

  it("says when the next request goes to another model", () => {
    const waiting = line();
    waiting.observe(attempt("gone/model:free"));
    waiting.observe({ type: "upstream", provider: "kilo", model: "gone/model:free", status: 404 });
    waiting.observe(attempt("other/model:free"));
    waiting.observe(attempt("other/model:free"));
    expect(lines).toEqual(["Now asking kilo/other/model:free (before: kilo/gone/model:free)"]);
  });

  it("a model name cannot smuggle terminal sequences or line breaks", () => {
    const waiting = line(10);
    waiting.observe(attempt("evil\u001b[2J\nname"));
    vi.advanceTimersByTime(10);
    expect(lines.join("")).not.toContain("\u001b");
    expect(lines.join("")).not.toContain("\n");
  });
});

describe("the line of a run that was not allowed something (exit 3)", () => {
  it("names what was refused and the option for each kind, in English and Spanish", () => {
    setLang("en");
    expect(notAllowedLine(["node test.js"])).toBe('Not allowed in this run: node test.js. Nobody declined it: -p only does what its options permit. Allow a command with --allow-command "the exact command", file edits with --allow-edits, tests and builds with --allow-tests, other websites with --allow-web, or use --sandbox.');
    setLang("es");
    expect(notAllowedLine(["node test.js"])).toBe('No permitido en esta ejecución: node test.js. Nadie lo rechazó: -p solo hace lo que permiten sus opciones. Permite un comando con --allow-command "el comando exacto", la edición de archivos con --allow-edits, los tests y builds con --allow-tests, otras webs con --allow-web, o usa --sandbox.');
  });

  it("shows three at most, never a control sequence or a second line, and has a wording when nothing was recorded", () => {
    setLang("en");
    const line = notAllowedLine(["a", "b\u001b[2J\nrm -rf x", "c", "d", "e"]);
    expect(line).toContain("Not allowed in this run: a, b rm -rf x, c, and 2 more.");
    expect(line).not.toContain("\u001b");
    expect(notAllowedLine([])).toContain("Not allowed in this run: an action the AI tried.");
  });
});
