/**
 * Shared files under ~/.freevibe are read-modify-written by several processes (the TUI, the web daemon,
 * the CLI), so each update runs under a cross-process withFileLock (web spec §10.1). Two real child
 * processes race their updates; every field either of them wrote must survive.
 */
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseEnvFile } from "../src/lib/keys.js";
import { transpileForChild } from "./helpers/child-modules.js";

const ROUNDS = 40;

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "fv-shared-lock-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function driver(name: string, body: readonly string[]): Promise<string> {
  const [appState, config, keys] = await transpileForChild(join(dir, "build"), ["src/app/app-state.ts", "src/lib/config.ts", "src/lib/keys.ts"]);
  const file = join(dir, `${name}.mjs`);
  await writeFile(file, [
    `import { updateAppState } from ${JSON.stringify(appState)};`,
    `import { updateConfig } from ${JSON.stringify(config)};`,
    `import { setStoredKey, removeStoredKey } from ${JSON.stringify(keys)};`,
    "const [who, rounds] = process.argv.slice(2);",
    ...body,
  ].join("\n"));
  return file;
}

function run(file: string, args: readonly string[]): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [file, ...args], { env: { ...process.env, FREEVIBE_HOME: join(dir, "home") }, stdio: ["ignore", "ignore", "inherit"] });
    child.on("error", reject);
    child.on("exit", (code) => resolve(code ?? -1));
  });
}

describe("two processes racing the shared files keep both sides' changes", () => {
  it("updateAppState: every project model either process saved is in app.json", async () => {
    const file = await driver("app-state", [
      "for (let i = 0; i < Number(rounds); i += 1) {",
      "  await updateAppState((state) => ({ ...state, projectModels: { ...state.projectModels, [`/${who}/${i}`]: `m-${who}` } }));",
      "}",
    ]);
    expect(await Promise.all([run(file, ["a", String(ROUNDS)]), run(file, ["b", String(ROUNDS)])])).toEqual([0, 0]);
    const saved = JSON.parse(await readFile(join(dir, "home", "app.json"), "utf8")) as { projectModels: Record<string, string> };
    expect(Object.keys(saved.projectModels)).toHaveLength(2 * ROUNDS);
  }, 60_000);

  it("setStoredKey / removeStoredKey: keys.env keeps every key either process stored", async () => {
    const file = await driver("keys", [
      "for (let i = 0; i < Number(rounds); i += 1) {",
      "  await setStoredKey(`K_${who.toUpperCase()}_${i}`, `v${i}`);",
      "  await setStoredKey(`TMP_${who.toUpperCase()}`, 'x');",
      "  await removeStoredKey(`TMP_${who.toUpperCase()}`);",
      "}",
    ]);
    expect(await Promise.all([run(file, ["a", String(ROUNDS)]), run(file, ["b", String(ROUNDS)])])).toEqual([0, 0]);
    const keys = parseEnvFile(await readFile(join(dir, "home", "keys.env"), "utf8"));
    expect(Object.keys(keys).sort()).toHaveLength(2 * ROUNDS);
  }, 60_000);

  it("updateConfig: each process's last value of its own field survives", async () => {
    const file = await driver("config", [
      "for (let i = 0; i < Number(rounds); i += 1) {",
      "  if (who === 'a') await updateConfig({ maxAttempts: (i % 9) + 1 });",
      "  else await updateConfig({ localModel: `model-${i}` });",
      "}",
    ]);
    expect(await Promise.all([run(file, ["a", String(ROUNDS)]), run(file, ["b", String(ROUNDS)])])).toEqual([0, 0]);
    const saved = JSON.parse(await readFile(join(dir, "home", "config.json"), "utf8")) as { maxAttempts: number; localModel: string };
    expect(saved.maxAttempts).toBe(((ROUNDS - 1) % 9) + 1);
    expect(saved.localModel).toBe(`model-${ROUNDS - 1}`);
  }, 60_000);
});
