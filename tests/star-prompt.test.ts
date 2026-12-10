import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CI_VARIABLES, offerStarPrompt, SESSIONS_BEFORE_STAR, STAR_PROMPT_FILE, type StarPromptOptions } from "../src/app/star-prompt.js";

/**
 * The star line is local, once, and only after three interactive sessions that ended cleanly.
 * It never calls the network.
 */

const EN = "did freevibe help? a star on github helps other people find it: https://github.com/htsecurity/freevibe ⭐ (shown only once)";
const ES = "¿te ha servido freevibe? una estrella en github ayuda a que más gente lo encuentre: https://github.com/htsecurity/freevibe ⭐ (esto solo sale una vez)";

let home = "";
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "freevibe-star-"));
});
afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

const file = (): string => join(home, STAR_PROMPT_FILE);

async function saved(): Promise<{ completed: number; shown: boolean }> {
  return JSON.parse(await readFile(file(), "utf8")) as { completed: number; shown: boolean };
}

async function finish(over: Partial<StarPromptOptions> = {}): Promise<string | undefined> {
  return offerStarPrompt({
    home,
    env: {},
    lang: "en",
    stdoutIsTTY: true,
    headless: false,
    exitCode: 0,
    completed: true,
    write: () => undefined,
    ...over,
  });
}

describe("offerStarPrompt", () => {
  it("prints the English line once, on the third clean session, and remembers that", async () => {
    expect(SESSIONS_BEFORE_STAR).toBe(3);
    expect(await finish()).toBeUndefined();
    expect(await saved()).toEqual({ completed: 1, shown: false });
    expect(await finish()).toBeUndefined();
    expect(await saved()).toEqual({ completed: 2, shown: false });
    expect(await finish()).toBe(EN);
    expect(await saved()).toEqual({ completed: 3, shown: true });
    if (process.platform !== "win32") expect((await stat(file())).mode & 0o777).toBe(0o600);
    expect(await finish()).toBeUndefined();
    expect(await saved()).toEqual({ completed: 4, shown: true });
  });

  it("uses Spanish when that is the app language", async () => {
    await finish({ lang: "es" });
    await finish({ lang: "es" });
    expect(await finish({ lang: "es" })).toBe(ES);
  });

  it("writes the line on its own row of stdout", async () => {
    const chunks: string[] = [];
    const write = process.stdout.write;
    process.stdout.write = ((chunk: string | Uint8Array) => {
      chunks.push(String(chunk));
      return true;
    }) as typeof process.stdout.write;
    try {
      await finish({ write: undefined });
      await finish({ write: undefined });
      await finish({ write: undefined });
    } finally {
      process.stdout.write = write;
    }
    expect(chunks.join("")).toBe(`\n${EN}\n`);
  });

  it("does not print when stdout is not a TTY, then does on a later TTY session", async () => {
    await finish({ stdoutIsTTY: false });
    await finish({ stdoutIsTTY: false });
    expect(await finish({ stdoutIsTTY: false })).toBeUndefined();
    expect(await saved()).toEqual({ completed: 3, shown: false });
    expect(await finish({ stdoutIsTTY: true })).toBe(EN);
    expect(await saved()).toEqual({ completed: 4, shown: true });
  });

  it("stays quiet with FREEVIBE_NO_STAR_PROMPT=1 and still counts the sessions", async () => {
    const env = { FREEVIBE_NO_STAR_PROMPT: "1" };
    await finish({ env });
    await finish({ env });
    expect(await finish({ env })).toBeUndefined();
    expect(await saved()).toEqual({ completed: 3, shown: false });
    expect(await finish({ env: { FREEVIBE_NO_STAR_PROMPT: "true" } })).toBeUndefined();
    expect(await finish({ env: {} })).toBe(EN);
  });

  it("treats an empty value and 0 as not opting out", async () => {
    await finish({ env: { FREEVIBE_NO_STAR_PROMPT: "" } });
    await finish({ env: { FREEVIBE_NO_STAR_PROMPT: "0" } });
    expect(await finish({ env: { FREEVIBE_NO_STAR_PROMPT: "0" } })).toBe(EN);
  });

  it("stays quiet when a CI variable is set, and shows later when it is not", async () => {
    expect(await finish({ env: { CI: "true" } })).toBeUndefined();
    expect(await finish({ env: { CI: "1" } })).toBeUndefined();
    expect(await finish({ env: { CI: "false" } })).toBe(EN);
    expect(await saved()).toEqual({ completed: 3, shown: true });
  });

  it("treats each usual CI variable as CI, including CI=0 next to one of them", async () => {
    await finish();
    await finish();
    for (const name of CI_VARIABLES) {
      expect(await finish({ env: { [name]: "1" } }), name).toBeUndefined();
    }
    expect(await finish({ env: { CI: "0", CONTINUOUS_INTEGRATION: "true" } })).toBeUndefined();
    expect(await saved()).toEqual({ completed: 2 + CI_VARIABLES.length + 1, shown: false });
    expect(await finish({ env: {} })).toBe(EN);
  });

  it("does not count -p, an error, or leaving before the session ran", async () => {
    expect(await finish({ headless: true })).toBeUndefined();
    expect(await finish({ exitCode: 1 })).toBeUndefined();
    expect(await finish({ exitCode: 2 })).toBeUndefined();
    expect(await finish({ completed: false })).toBeUndefined();
    await expect(stat(file())).rejects.toThrow();
  });

  it("replaces a broken file and keeps going", async () => {
    await writeFile(file(), "{not json", "utf8");
    expect(await finish()).toBeUndefined();
    expect(await saved()).toEqual({ completed: 1, shown: false });
    await writeFile(file(), JSON.stringify({ completed: -1, shown: "yes" }), "utf8");
    expect(await finish()).toBeUndefined();
    expect(await saved()).toEqual({ completed: 1, shown: false });
  });

  it("sends nothing over the network", async () => {
    const calls: string[] = [];
    const previous = globalThis.fetch;
    globalThis.fetch = ((input: string) => {
      calls.push(String(input));
      throw new Error("network");
    }) as typeof fetch;
    try {
      await finish();
      await finish();
      expect(await finish()).toBe(EN);
    } finally {
      globalThis.fetch = previous;
    }
    expect(calls).toEqual([]);
  });
});
