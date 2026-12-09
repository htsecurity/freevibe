/**
 * Presence markers, the cross-process write epoch and the tree fingerprint (web spec D11, §1.4 F4, §10.1).
 */
import { spawn } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { freevibePaths } from "../src/lib/paths.js";
import { isRelatedRoot, liveMarkers, markProject, relatedHolders, rootKey, type ProjectPresence } from "../src/lib/project-presence.js";
import { sameFingerprint, treeFingerprint } from "../src/lib/tree-fingerprint.js";
import { sharedWrites } from "../src/lib/write-epoch.js";
import { transpileForChild } from "./helpers/child-modules.js";

const posixOnly = process.platform === "win32" ? it.skip : it;

let base: string;
let previousHome: string | undefined;
const held: ProjectPresence[] = [];

beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), "fv-presence-")));
  previousHome = process.env.FREEVIBE_HOME;
  process.env.FREEVIBE_HOME = join(base, "home");
  await mkdir(join(base, "app", "packages", "api"), { recursive: true });
  await mkdir(join(base, "app2"), { recursive: true });
});

afterEach(async () => {
  await Promise.all(held.splice(0).map((marker) => marker.release()));
  if (previousHome === undefined) delete process.env.FREEVIBE_HOME;
  else process.env.FREEVIBE_HOME = previousHome;
  await rm(base, { recursive: true, force: true });
});

async function mark(root: string, client: "tui" | "headless" | "web", options: Parameters<typeof markProject>[2] = {}): Promise<ProjectPresence> {
  const marker = await markProject(root, client, options);
  held.push(marker);
  return marker;
}

async function deadPid(): Promise<number> {
  const child = spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
  const pid = child.pid ?? 0;
  await new Promise<void>((resolve) => child.on("exit", () => resolve()));
  return pid;
}

function markerDir(root: string): string {
  return join(freevibePaths().locks, rootKey(root));
}

describe("isRelatedRoot", () => {
  it("matches the same folder, an ancestor and a descendant, on a separator boundary", () => {
    expect(isRelatedRoot("/w/app", "/w/app")).toBe(true);
    expect(isRelatedRoot("/w/app", "/w/app/packages/api")).toBe(true);
    expect(isRelatedRoot("/w/app/packages/api", "/w/app")).toBe(true);
    expect(isRelatedRoot("/w/app", "/w/app2")).toBe(false);
    expect(isRelatedRoot("/w/app2", "/w/app")).toBe(false);
    expect(isRelatedRoot("/w/a", "/w/b")).toBe(false);
  });
});

describe("markProject", () => {
  posixOnly("writes a private marker with the real root and an agent id, and removes it on release", async () => {
    const marker = await mark(join(base, "app"), "tui");
    const dir = markerDir(join(base, "app"));
    const [name] = await readdir(dir);
    expect(name).toBe(`tui-${process.pid}-${marker.agentId}.json`);
    expect((await stat(dir)).mode & 0o777).toBe(0o700);
    expect((await stat(join(dir, name ?? ""))).mode & 0o777).toBe(0o600);
    expect(JSON.parse(await readFile(join(dir, name ?? ""), "utf8"))).toMatchObject({ v: 1, pid: process.pid, client: "tui", root: join(base, "app"), sandbox: false });
    await marker.release();
    expect(await readdir(dir)).toEqual([]);
  });

  it("refreshes the marker (and brings it back when deleted) until released", async () => {
    let now = 1_000;
    const marker = await mark(join(base, "app"), "headless", { refreshMs: 15, clock: () => now });
    const dir = markerDir(join(base, "app"));
    const file = join(dir, `headless-${process.pid}-${marker.agentId}.json`);
    await rm(file);
    now = 2_000;
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(JSON.parse(await readFile(file, "utf8"))).toMatchObject({ since: 1_000, refreshed: 2_000 });
    await marker.release();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(await readdir(dir)).toEqual([]);
  });

  it("records the sandbox and the session through update()", async () => {
    const marker = await mark(join(base, "app"), "web", { origin: "http://127.0.0.1:4141" });
    await marker.update({ sandbox: true, sessionId: "20261207-101010-abcdef01" });
    const [holder] = await relatedHolders(join(base, "app"));
    expect(holder).toMatchObject({ client: "web", sandbox: true, sessionId: "20261207-101010-abcdef01", origin: "http://127.0.0.1:4141" });
  });
});

describe("relatedHolders", () => {
  it("lists other agents on the same root, an ancestor or a descendant, but not on a sibling with a shared prefix", async () => {
    const web = await mark(join(base, "app"), "web");
    const tui = await mark(join(base, "app", "packages", "api"), "tui");
    await mark(join(base, "app2"), "headless");

    const fromApi = await relatedHolders(join(base, "app", "packages", "api"), { excludeAgentId: tui.agentId });
    expect(fromApi.map((holder) => holder.agentId)).toEqual([web.agentId]);
    const fromApp = await relatedHolders(join(base, "app"), { excludeAgentId: web.agentId });
    expect(fromApp.map((holder) => holder.agentId)).toEqual([tui.agentId]);
    expect((await relatedHolders(join(base, "app"))).map((holder) => holder.client).sort()).toEqual(["tui", "web"]);
  });

  it("tells two agents of one process apart by agent id", async () => {
    const first = await mark(join(base, "app"), "web");
    const second = await mark(join(base, "app"), "web");
    expect((await relatedHolders(join(base, "app"), { excludeAgentId: first.agentId })).map((holder) => holder.agentId)).toEqual([second.agentId]);
  });

  it("removes stale markers: pid gone, or pid reused with another start time", async () => {
    const dir = markerDir(join(base, "app"));
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const write = async (pid: number, started: string, agentId: string): Promise<void> => {
      const marker = { v: 1, pid, started, agentId, client: "tui", root: join(base, "app"), sandbox: false, since: 1, refreshed: 1 };
      await writeFile(join(dir, `tui-${pid}-${agentId}.json`), JSON.stringify(marker), { mode: 0o600 });
    };
    await write(await deadPid(), "Mon Jan  1 00:00:00 2024", "aaaaaaaaaaaaaaaa");
    await write(process.pid, "Thu Jan  1 00:00:00 1970", "bbbbbbbbbbbbbbbb");
    expect(await relatedHolders(join(base, "app"))).toEqual([]);
    expect(await readdir(dir)).toEqual([]);
  });

  it("marks a project when this process's own start time cannot be read, and the marker stays live", async () => {
    const startedAt = async (pid: number): Promise<string | undefined> => {
      if (pid === process.pid) throw new Error("ps failed");
      return undefined;
    };
    const marker = await mark(join(base, "app"), "tui", { startedAt });
    expect((await liveMarkers({ startedAt })).map((found) => found.agentId)).toEqual([marker.agentId]);
    expect((await liveMarkers()).map((found) => found.agentId)).toEqual([marker.agentId]);
  });

  posixOnly("ignores a marker another user could have written (wider mode) without deleting it", async () => {
    const marker = await mark(join(base, "app"), "tui");
    const file = join(markerDir(join(base, "app")), `tui-${process.pid}-${marker.agentId}.json`);
    await chmod(file, 0o644);
    expect(await liveMarkers()).toEqual([]);
    expect((await stat(file)).isFile()).toBe(true);
  });
});

describe("sharedWrites (the write epoch)", () => {
  it("counts another agent's write on a related root, but never this agent's own", async () => {
    const app = join(base, "app");
    const mine = sharedWrites(app, "1111111111111111", "web");
    const other = sharedWrites(app, "2222222222222222", "tui");
    const start = await mine.snapshot();
    await mine.bump();
    expect(await mine.advancedSince(start)).toBe(false);
    await other.bump();
    expect(await mine.advancedSince(start)).toBe(true);
    const after = await mine.snapshot();
    expect(await mine.advancedSince(after)).toBe(false);
    expect(JSON.parse(await readFile(join(markerDir(app), "writes.json"), "utf8"))).toMatchObject({ root: app, epoch: 2, writerId: "2222222222222222", client: "tui" });
  });

  it("sees writes on an ancestor or a descendant, and an epoch file that appears after the snapshot", async () => {
    const api = sharedWrites(join(base, "app", "packages", "api"), "1111111111111111", "tui");
    const start = await api.snapshot();
    expect(start.epochs).toEqual({});
    await sharedWrites(join(base, "app2"), "3333333333333333", "tui").bump();
    expect(await api.advancedSince(start)).toBe(false);
    await sharedWrites(join(base, "app"), "2222222222222222", "web").bump();
    expect(await api.advancedSince(start)).toBe(true);
  });

  it("lists other live agents on related roots by agent id", async () => {
    const web = await mark(join(base, "app"), "web");
    const tui = await mark(join(base, "app", "packages", "api"), "tui");
    const fromWeb = sharedWrites(join(base, "app"), web.agentId, "web");
    expect((await fromWeb.otherAgents()).map((holder) => holder.agentId)).toEqual([tui.agentId]);
  });

  it("a failed bump never rejects; it reports the error", async () => {
    await mkdir(join(base, "home"), { recursive: true });
    await writeFile(join(base, "home", "locks"), "not a folder");
    const errors: unknown[] = [];
    await expect(sharedWrites(join(base, "app"), "1111111111111111", "tui", { onError: (error) => errors.push(error) }).bump()).resolves.toBeUndefined();
    expect(errors).toHaveLength(1);
  });

  it("two processes bumping one root at once lose no write (under the lock)", async () => {
    const [epochUrl] = await transpileForChild(join(base, "build"), ["src/lib/write-epoch.ts"]);
    const driver = join(base, "bump.mjs");
    await writeFile(driver, [
      `import { sharedWrites } from ${JSON.stringify(epochUrl)};`,
      "const [root, agent, rounds] = process.argv.slice(2);",
      "const writes = sharedWrites(root, agent, 'tui', { onError: (error) => { console.error(error); process.exitCode = 1; } });",
      "for (let i = 0; i < Number(rounds); i += 1) await writes.bump();",
    ].join("\n"));
    const run = (agent: string): Promise<number> => new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [driver, join(base, "app"), agent, "40"], { env: { ...process.env, FREEVIBE_HOME: join(base, "home") }, stdio: ["ignore", "ignore", "inherit"] });
      child.on("error", reject);
      child.on("exit", (code) => resolve(code ?? -1));
    });
    expect(await Promise.all([run("aaaaaaaaaaaaaaaa"), run("bbbbbbbbbbbbbbbb")])).toEqual([0, 0]);
    expect(JSON.parse(await readFile(join(markerDir(join(base, "app")), "writes.json"), "utf8"))).toMatchObject({ epoch: 80 });
  }, 60_000);
});

describe("treeFingerprint", () => {
  it("is stable for an unchanged tree, changes with a file, and ignores the skipped folders", async () => {
    const app = join(base, "app");
    await writeFile(join(app, "a.txt"), "one");
    await mkdir(join(app, "node_modules", "x"), { recursive: true });
    const first = await treeFingerprint(app);
    expect(first.complete).toBe(true);
    expect(sameFingerprint(first, await treeFingerprint(app))).toBe(true);

    await writeFile(join(app, "node_modules", "x", "index.js"), "ignored");
    expect(sameFingerprint(first, await treeFingerprint(app))).toBe(true);

    await writeFile(join(app, "packages", "api", "evil.test.js"), "x");
    const second = await treeFingerprint(app);
    expect(sameFingerprint(first, second)).toBe(false);

    const past = new Date(Date.now() - 60_000);
    await utimes(join(app, "a.txt"), past, past);
    expect(sameFingerprint(second, await treeFingerprint(app))).toBe(false);
  });

  it("over the entry cap or the time cap it is incomplete and never equal, not even to itself", async () => {
    const app = join(base, "app");
    await writeFile(join(app, "a.txt"), "1");
    await writeFile(join(app, "b.txt"), "2");
    const capped = await treeFingerprint(app, { maxEntries: 1 });
    expect(capped.complete).toBe(false);
    expect(sameFingerprint(capped, capped)).toBe(false);
    let tick = 0;
    expect((await treeFingerprint(app, { maxMs: 5, clock: () => (tick += 10) })).complete).toBe(false);
    expect((await treeFingerprint(join(base, "missing"))).complete).toBe(false);
  });
});
