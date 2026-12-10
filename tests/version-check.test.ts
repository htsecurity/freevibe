import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { commandHint, pendingUpdateHint, updateCommandFor, INSTALL_COMMAND, INSTALLER_COMMAND, type CommandProbe } from "../src/lib/command-install.js";
import { cachedLatest, CHECK_INTERVAL_MS, CHECK_TIMEOUT_MS, isNewer, LATEST_VERSION_URL, latestVersion, updateNotice } from "../src/lib/version-check.js";
import { updateChecks } from "../src/commands/doctor.js";
import { setLang } from "../src/lib/lang.js";

/**
 * Nothing told the user a newer freevibe existed. The check asks npm's registry at most once a day,
 * gives up after 1.5 s, never throws, and is off with FREEVIBE_NO_UPDATE_CHECK=1.
 */

let home = "";
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "freevibe-version-"));
});
afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

const NOW = 1_800_000_000_000;
const cacheFile = (): string => join(home, "version-check.json");

function registry(body: string, status = 200): { calls: string[]; fetchImpl: (input: string, init: RequestInit) => Promise<Response> } {
  const calls: string[] = [];
  return {
    calls,
    fetchImpl: async (input) => {
      calls.push(input);
      return new Response(body, { status });
    },
  };
}

describe("latestVersion", () => {
  it("asks npm's registry once, then answers from its cache for 24 hours", async () => {
    const npm = registry(JSON.stringify({ name: "freevibe", version: "0.4.0" }));
    expect(await latestVersion({ home, fetchImpl: npm.fetchImpl, now: () => NOW, env: {} })).toBe("0.4.0");
    expect(npm.calls).toEqual([LATEST_VERSION_URL]);
    expect(LATEST_VERSION_URL).toBe("https://registry.npmjs.org/freevibe/latest");
    expect(JSON.parse(await readFile(cacheFile(), "utf8"))).toEqual({ checkedAt: NOW, latest: "0.4.0" });
    if (process.platform !== "win32") expect((await stat(cacheFile())).mode & 0o777).toBe(0o600);

    expect(await latestVersion({ home, fetchImpl: npm.fetchImpl, now: () => NOW + CHECK_INTERVAL_MS - 1, env: {} })).toBe("0.4.0");
    expect(npm.calls).toHaveLength(1);

    const newer = registry(JSON.stringify({ version: "0.4.1" }));
    expect(await latestVersion({ home, fetchImpl: newer.fetchImpl, now: () => NOW + CHECK_INTERVAL_MS, env: {} })).toBe("0.4.1");
    expect(newer.calls).toHaveLength(1);
  });

  it("is off with FREEVIBE_NO_UPDATE_CHECK=1: no request and no file", async () => {
    const npm = registry(JSON.stringify({ version: "9.9.9" }));
    expect(await latestVersion({ home, fetchImpl: npm.fetchImpl, now: () => NOW, env: { FREEVIBE_NO_UPDATE_CHECK: "1" } })).toBeUndefined();
    expect(npm.calls).toEqual([]);
    await expect(stat(cacheFile())).rejects.toThrow();
  });

  it("gives up after 1.5 seconds", async () => {
    expect(CHECK_TIMEOUT_MS).toBe(1_500);
    let aborted = false;
    const hangs = (_input: string, init: RequestInit): Promise<Response> =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => {
          aborted = true;
          reject(new DOMException("timed out", "TimeoutError"));
        });
      });
    const started = Date.now();
    expect(await latestVersion({ home, fetchImpl: hangs, now: () => NOW, env: {}, timeoutMs: 50 })).toBeUndefined();
    expect(aborted).toBe(true);
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  it("a failed check is silent, and is not retried until the next day", async () => {
    const down = async (): Promise<Response> => {
      throw new TypeError("fetch failed");
    };
    expect(await latestVersion({ home, fetchImpl: down, now: () => NOW, env: {} })).toBeUndefined();
    const npm = registry(JSON.stringify({ version: "0.4.0" }));
    expect(await latestVersion({ home, fetchImpl: npm.fetchImpl, now: () => NOW + 1000, env: {} })).toBeUndefined();
    expect(npm.calls).toEqual([]);
    expect(await latestVersion({ home, fetchImpl: npm.fetchImpl, now: () => NOW + CHECK_INTERVAL_MS, env: {} })).toBe("0.4.0");
  });

  it("keeps the version it knew when a later check fails", async () => {
    await writeFile(cacheFile(), JSON.stringify({ checkedAt: NOW - CHECK_INTERVAL_MS, latest: "0.4.0" }));
    expect(await latestVersion({ home, fetchImpl: registry("nope", 503).fetchImpl, now: () => NOW, env: {} })).toBe("0.4.0");
    expect(JSON.parse(await readFile(cacheFile(), "utf8"))).toEqual({ checkedAt: NOW, latest: "0.4.0" });
  });

  it.each([
    ["not JSON", "<html>captive portal</html>"],
    ["no version", JSON.stringify({ name: "freevibe" })],
    ["a version that is not three numbers", JSON.stringify({ version: "1.0.0\u001b]0;pwned\u0007" })],
    ["a pre-release", JSON.stringify({ version: "0.5.0-beta.1" })],
    ["an oversized answer", JSON.stringify({ version: "0.4.0", pad: "x".repeat(600_000) })],
  ])("ignores an answer that is %s", async (_name, body) => {
    expect(await latestVersion({ home, fetchImpl: registry(body).fetchImpl, now: () => NOW, env: {} })).toBeUndefined();
  });

  it("a damaged cache file is read as no cache", async () => {
    await writeFile(cacheFile(), '{"checkedAt":"yesterday","latest":"\u001b[2J"}');
    expect(await latestVersion({ home, fetchImpl: registry(JSON.stringify({ version: "0.4.0" })).fetchImpl, now: () => NOW, env: {} })).toBe("0.4.0");
  });
});

describe("isNewer", () => {
  it("compares the three numbers, not the text", () => {
    expect(isNewer("0.4.0", "0.3.4")).toBe(true);
    expect(isNewer("0.10.0", "0.9.9")).toBe(true);
    expect(isNewer("1.0.0", "0.99.99")).toBe(true);
    expect(isNewer("0.3.4", "0.3.4")).toBe(false);
    expect(isNewer("0.3.3", "0.3.4")).toBe(false);
    expect(isNewer("0.4.0", "0.4.0-dev")).toBe(false);
    expect(isNewer("garbage", "0.3.4")).toBe(false);
  });
});

describe("the update line", () => {
  const files = ["/Users/ana/.freevibe/bin/freevibe", "/opt/homebrew/bin/freevibe"];
  const probe = (overrides: Partial<CommandProbe>): CommandProbe => ({ script: undefined, pathEnv: "/usr/bin", platform: "darwin", runnable: (file) => files.includes(file), realpath: (file) => file, ...overrides });

  it("gives the installer for an installer install, npm for a global npm install, and nothing for npx or a checkout", () => {
    expect(updateCommandFor(probe({ script: "/Users/ana/.freevibe/pkg/lib/node_modules/freevibe/dist/cli.js", launcherDir: "/Users/ana/.freevibe/bin" }))).toBe(INSTALLER_COMMAND);
    expect(updateCommandFor(probe({ script: "/opt/homebrew/lib/node_modules/freevibe/dist/cli.js" }))).toBe(INSTALL_COMMAND);
    expect(updateCommandFor(probe({ script: "/Users/ana/.npm/_npx/27c9/node_modules/freevibe/dist/cli.js" }))).toBeUndefined();
    expect(updateCommandFor(probe({ script: "/Users/ana/freevibe/dist/cli.js" }))).toBeUndefined();
    expect(updateCommandFor(probe({}))).toBeUndefined();
  });

  it("is one line, in English and Spanish, only when the registry has something newer", () => {
    expect(updateNotice({ latest: "0.4.0", current: "0.3.4", command: INSTALL_COMMAND })).toEqual({
      lead: { en: "freevibe 0.4.0 is out (you have 0.3.4). Update:", es: "Ya está disponible freevibe 0.4.0 (tienes la 0.3.4). Actualiza:" },
      command: "npm install -g freevibe",
    });
    expect(updateNotice({ latest: "0.3.4", current: "0.3.4", command: INSTALL_COMMAND })).toBeUndefined();
    expect(updateNotice({ latest: undefined, current: "0.3.4", command: INSTALL_COMMAND })).toBeUndefined();
    expect(updateNotice({ latest: "0.4.0", current: "0.3.4", command: undefined })).toBeUndefined();
  });

  it("doctor shows it with the command alone on its row, and says so when freevibe is up to date", () => {
    setLang("es", true);
    expect(updateChecks({ latest: "0.4.0", current: "0.3.4", command: INSTALLER_COMMAND })).toEqual([
      expect.objectContaining({ status: "info", label: "Ya está disponible freevibe 0.4.0 (tienes la 0.3.4). Actualiza con la línea de abajo", fix: INSTALLER_COMMAND, paste: true }),
    ]);
    setLang("en", true);
    expect(updateChecks({ latest: "0.4.0", current: "0.3.4", command: INSTALL_COMMAND })[0]?.label).toBe("freevibe 0.4.0 is out (you have 0.3.4). Update with the line below");
    expect(updateChecks({ latest: "0.3.4", current: "0.3.4", command: INSTALL_COMMAND })).toEqual([expect.objectContaining({ status: "ok", label: "freevibe 0.3.4 is the latest version" })]);
    expect(updateChecks({ latest: undefined, current: "0.3.4", command: INSTALL_COMMAND })).toEqual([]);
    expect(updateChecks({ latest: "0.4.0", current: "0.3.4", command: undefined })).toEqual([]);
  });
});

/**
 * At startup (the welcome card, the home screen, `freevibe web`) nothing may wait for the network: the
 * line comes from what the last check saved, and a stale answer is refreshed in the background for
 * next time.
 */
describe("the update line at startup", () => {
  const files = ["/opt/homebrew/bin/freevibe"];
  const installed: CommandProbe = { script: "/opt/homebrew/lib/node_modules/freevibe/dist/cli.js", pathEnv: "/opt/homebrew/bin:/usr/bin", platform: "darwin", runnable: (file) => files.includes(file), realpath: (file) => file };
  const checkout: CommandProbe = { ...installed, script: "/Users/ana/freevibe/dist/cli.js" };
  const watch = (): { count: number; refresh: () => void } => {
    const seen = { count: 0, refresh: (): void => { seen.count += 1; } };
    return seen;
  };

  it("reads the saved answer without touching the network", async () => {
    expect(cachedLatest({ home, now: () => NOW, env: {} })).toEqual({ latest: undefined, stale: true });
    await writeFile(cacheFile(), JSON.stringify({ checkedAt: NOW - 1000, latest: "0.4.0" }));
    expect(cachedLatest({ home, now: () => NOW, env: {} })).toEqual({ latest: "0.4.0", stale: false });
    expect(cachedLatest({ home, now: () => NOW + CHECK_INTERVAL_MS, env: {} })).toEqual({ latest: "0.4.0", stale: true });
    expect(cachedLatest({ home, now: () => NOW, env: { FREEVIBE_NO_UPDATE_CHECK: "1" } })).toEqual({ latest: undefined, stale: false });
  });

  it("shows the saved newer version at once, and refreshes in the background only when the answer is a day old", async () => {
    await writeFile(cacheFile(), JSON.stringify({ checkedAt: NOW - 1000, latest: "99.0.0" }));
    const fresh = watch();
    const hint = pendingUpdateHint(installed, { home, now: () => NOW, env: {}, refresh: fresh.refresh });
    expect(hint?.lead.en).toMatch(/^freevibe 99\.0\.0 is out \(you have \d+\.\d+\.\d+\)\. Update:$/);
    expect(hint?.command).toBe(INSTALL_COMMAND);
    expect(fresh.count).toBe(0);

    const stale = watch();
    expect(pendingUpdateHint(installed, { home, now: () => NOW + CHECK_INTERVAL_MS, env: {}, refresh: stale.refresh })?.command).toBe(INSTALL_COMMAND);
    expect(stale.count).toBe(1);
  });

  it("with no saved answer it says nothing now and checks for next time", () => {
    const first = watch();
    expect(pendingUpdateHint(installed, { home, now: () => NOW, env: {}, refresh: first.refresh })).toBeUndefined();
    expect(first.count).toBe(1);
  });

  it("never checks for a checkout or npx, or when turned off", async () => {
    await writeFile(cacheFile(), JSON.stringify({ checkedAt: 0, latest: "99.0.0" }));
    const never = watch();
    expect(pendingUpdateHint(checkout, { home, now: () => NOW, env: {}, refresh: never.refresh })).toBeUndefined();
    expect(pendingUpdateHint(installed, { home, now: () => NOW, env: { FREEVIBE_NO_UPDATE_CHECK: "1" }, refresh: never.refresh })).toBeUndefined();
    expect(never.count).toBe(0);
  });

  it("the hint shows it only when there is nothing to fix first", () => {
    const update = { lead: { en: "freevibe 99.0.0 is out (you have 0.3.4). Update:", es: "Ya está disponible freevibe 99.0.0 (tienes la 0.3.4). Actualiza:" }, command: INSTALL_COMMAND };
    expect(commandHint({ kind: "on-path" }, () => "LINE", "darwin", () => update)).toEqual(update);
    expect(commandHint({ kind: "on-path" }, () => "LINE", "darwin", () => undefined)).toBeUndefined();
    expect(commandHint({ kind: "one-shot" }, () => "LINE", "darwin", () => update)?.lead.en).toContain("install it once");
    expect(commandHint({ kind: "off-path", binDir: "/x/bin" }, () => "LINE", "darwin", () => update)?.command).toBe("LINE");
    expect(commandHint({ kind: "unknown" }, () => "LINE", "darwin", () => update)).toBeUndefined();
  });
});
