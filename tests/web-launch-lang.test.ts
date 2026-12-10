/**
 * `freevibe web --lang es|en` opens the panel in that language for that launch (v0.4 pending, web --lang):
 * - only the `--lang` flag counts (never FREEVIBE_LANG or the saved language), and only es or en;
 * - every address the launch opens or prints carries `lang=<es|en>`; without the flag the addresses are
 *   exactly what they were;
 * - the page reads it from the query with a strict allowlist, and a launch without it clears an old one.
 */
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { webPanelLang } from "../src/commands/web.js";
import { launchCopy } from "../src/web/launch/copy.js";
import { openLaunchUrl, type SpawnLike } from "../src/web/launch/open.js";
import { openWebPanel, type PanelDeps } from "../src/web/launch/panel.js";
import { codeEntryUrl, launchUrl, panelAddress } from "../src/web/launch/urls.js";
import { launchLangOf, launchQueryLang } from "../web/route-parse.js";
import { bootPlane, type PlaneRig } from "./helpers/app-plane.js";

let dir: string;
let rigs: PlaneRig[] = [];
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "fv-web-lang-"));
});
afterEach(async () => {
  for (const rig of rigs) await rig.close();
  rigs = [];
  await rm(dir, { recursive: true, force: true });
});

const ORIGIN = "http://127.0.0.1:4141";
const CODE = "c".repeat(43);

describe("the panel language comes from the --lang flag only", () => {
  it("is es or en when the flag says so, in any case or regional form", () => {
    expect(webPanelLang({ lang: "es" })).toBe("es");
    expect(webPanelLang({ lang: "en" })).toBe("en");
    expect(webPanelLang({ lang: "ES" })).toBe("es");
    expect(webPanelLang({ lang: "en-GB" })).toBe("en");
  });

  it("is nothing without the flag, with a flag of another language, or with a bare --lang", () => {
    expect(webPanelLang({})).toBeUndefined();
    expect(webPanelLang({ lang: "fr" })).toBeUndefined();
    expect(webPanelLang({ lang: true })).toBeUndefined();
  });

  it("ignores FREEVIBE_LANG", () => {
    const before = process.env.FREEVIBE_LANG;
    process.env.FREEVIBE_LANG = "es";
    try {
      expect(webPanelLang({})).toBeUndefined();
    } finally {
      if (before === undefined) delete process.env.FREEVIBE_LANG;
      else process.env.FREEVIBE_LANG = before;
    }
  });
});

describe("launch addresses carry the panel language", () => {
  it("the launch URL adds lang to the per-launch query, keeping the code in the fragment", () => {
    expect(launchUrl(ORIGIN, CODE, "es")).toMatch(/^http:\/\/127\.0\.0\.1:4141\/\?l=[A-Za-z0-9_-]{22}&lang=es#k=c{43}$/u);
    expect(launchUrl(ORIGIN, CODE, "en")).toMatch(/&lang=en#k=/u);
  });

  it("the code entry URL and the printed address carry it too", () => {
    expect(codeEntryUrl(ORIGIN, "en")).toMatch(/^http:\/\/127\.0\.0\.1:4141\/\?l=[A-Za-z0-9_-]{22}&lang=en#\/entrar$/u);
    expect(panelAddress(ORIGIN, "es")).toBe(`${ORIGIN}/?lang=es`);
  });

  it("without a language every address is what it was", () => {
    expect(launchUrl(ORIGIN, CODE)).toMatch(/^http:\/\/127\.0\.0\.1:4141\/\?l=[A-Za-z0-9_-]{22}#k=c{43}$/u);
    expect(codeEntryUrl(ORIGIN)).toMatch(/^http:\/\/127\.0\.0\.1:4141\/\?l=[A-Za-z0-9_-]{22}#\/entrar$/u);
    expect(panelAddress(ORIGIN)).toBe(`${ORIGIN}/`);
  });
});

function spyOpener(): { spawn: SpawnLike; stdin: () => string } {
  const chunks: string[] = [];
  const spawn: SpawnLike = () => {
    const stdin = new PassThrough();
    stdin.on("data", (chunk: Buffer) => chunks.push(chunk.toString("utf8")));
    return {
      stdin,
      once: (event, listener) => {
        if (event === "spawn") setImmediate(() => listener());
      },
      unref: () => undefined,
    };
  };
  return { spawn, stdin: () => chunks.join("") };
}

async function launch(mode: "open" | "code" | "print", panelLang?: "es" | "en"): Promise<{ readonly lines: string[]; readonly opened: string; readonly origin: string }> {
  const rig = await bootPlane(join(dir, "app-audit.jsonl"), { runDir: join(dir, "run") });
  rigs.push(rig);
  const lines: string[] = [];
  const spy = spyOpener();
  const deps: PanelDeps = {
    readMint: () => Promise.resolve({ pid: process.pid, port: rig.port, instanceId: "i".repeat(22), appOrigin: rig.origin, mintSecret: rig.plane.auth.mintSecret }),
    removeMint: () => Promise.resolve(),
    answersAsFreevibe: () => Promise.resolve(false),
    ensureDaemon: () => Promise.resolve(false),
    owner: () => Promise.resolve("me"),
    sleep: () => Promise.resolve(),
    print: (line) => lines.push(line),
    opener: { platform: "darwin", spawn: spy.spawn, runDir: join(dir, "run") },
    lang: () => "es",
  };
  const request = { config: { host: "127.0.0.1" as const, port: rig.port }, mode, ...(panelLang !== undefined ? { panelLang } : {}) };
  expect(await openWebPanel(request, deps)).toBe(0);
  return { lines, opened: spy.stdin(), origin: rig.origin };
}

describe("openWebPanel hands the panel language to the browser in every mode", () => {
  it("open: the printed address and the opened launch URL carry it", async () => {
    const { lines, opened, origin } = await launch("open", "en");
    expect(lines[0]).toBe(`Panel de freevibe: ${origin}/?lang=en`);
    expect(opened).toMatch(/\?l=[A-Za-z0-9_-]{22}&lang=en#k=/u);
  });

  it("--code: the entry URL carries it", async () => {
    const { lines, origin } = await launch("code", "en");
    expect(lines.join("\n")).toMatch(new RegExp(`${origin.replace(/[.]/gu, "\\.")}/\\?l=[A-Za-z0-9_-]{22}&lang=en#/entrar`, "u"));
  });

  it("--no-open: the printed address carries it", async () => {
    const { lines, origin } = await launch("print", "es");
    expect(lines[0]).toBe(`Panel de freevibe: ${origin}/?lang=es`);
  });

  it("without a panel language nothing changes", async () => {
    const { lines, opened, origin } = await launch("open");
    expect(lines[0]).toBe(`Panel de freevibe: ${origin}/`);
    expect(lines[1]).toBe("Si el navegador no se abre, ejecuta `freevibe web --code` y pega el código en la página.");
    expect(opened).not.toContain("lang=");
  });
});

describe("the follow-up commands a launch prints keep --lang", () => {
  it("--no-open: the sign-in command carries it", async () => {
    const { lines } = await launch("print", "en");
    expect(lines[1]).toBe("Abre esa dirección en tu navegador. Para entrar ejecuta: freevibe web --code --lang en");
  });

  it("open: the command for when the browser stays shut carries it", async () => {
    const { lines } = await launch("open", "en");
    expect(lines[1]).toBe("Si el navegador no se abre, ejecuta `freevibe web --code --lang en` y pega el código en la página.");
  });

  it("--no-open without a panel language prints the hint as before", async () => {
    const { lines } = await launch("print");
    expect(lines[1]).toBe("Abre esa dirección en tu navegador. Para entrar ejecuta: freevibe web --code");
  });

  it("the retry and port lines carry it too, in both languages, and are unchanged without it", () => {
    expect(launchCopy.retry("en", "es")).toBe("freevibe is not answering right now. Run `freevibe web --lang es` again in a few seconds.");
    expect(launchCopy.retry("es")).toBe("freevibe no responde ahora mismo. Vuelve a ejecutar `freevibe web` en unos segundos.");
    expect(launchCopy.portTaken("es", 4400, "en")).toBe("Otro programa está usando el puerto 4400. Para la otra copia o usa `freevibe web --port 4401 --lang en`.");
    expect(launchCopy.portTaken("en", 4400)).toBe("Another program is using port 4400. Stop it or use `freevibe web --port 4401`.");
    expect(launchCopy.freevibeRunning("en", 4400, "en")).toContain("run `freevibe web --lang en` again, or use `freevibe web --port 4401 --lang en`.");
    expect(launchCopy.noBrowser("en", "es")).toBe("If the browser does not open, run `freevibe web --code --lang es` and paste the code into the page.");
    expect(launchCopy.openYourself("en")).toBe("Open that address in your browser. To sign in run: freevibe web --code");
  });
});

describe("the redirect file (Linux, Windows) keeps the panel language", () => {
  it("the meta refresh points at the URL with lang, & written as &amp;", async () => {
    const spy = spyOpener();
    const url = launchUrl(ORIGIN, CODE, "en");
    await openLaunchUrl({ platform: "linux", spawn: spy.spawn, runDir: join(dir, "run") }, url, "open-aaaaaaaaaaaaaaaaaaaaaa.html");
    const html = await readFile(join(dir, "run", "open-aaaaaaaaaaaaaaaaaaaaaa.html"), "utf8");
    expect(html).toContain(`url=${url.replace("&", "&amp;")}"`);
    expect(html).toMatch(/&amp;lang=en#k=/u);
  });
});

describe("the page reads the launch language from its query", () => {
  it("takes es or en from lang=", () => {
    expect(launchLangOf("?l=abc&lang=es")).toBe("es");
    expect(launchLangOf("?lang=en")).toBe("en");
  });

  it("takes nothing else (strict allowlist)", () => {
    expect(launchLangOf("")).toBeUndefined();
    expect(launchLangOf("?l=abc")).toBeUndefined();
    expect(launchLangOf("?lang=fr")).toBeUndefined();
    expect(launchLangOf("?lang=ES")).toBeUndefined();
    expect(launchLangOf("?lang=es&lang=en")).toBeUndefined();
  });

  it("says what a page load does with an earlier launch language: set it, clear it (a launch without one) or keep it", () => {
    expect(launchQueryLang("?l=abc&lang=en")).toEqual({ kind: "set", lang: "en" });
    expect(launchQueryLang("?lang=es")).toEqual({ kind: "set", lang: "es" });
    expect(launchQueryLang("?l=abc")).toEqual({ kind: "clear" });
    expect(launchQueryLang("")).toEqual({ kind: "keep" });
  });
});
