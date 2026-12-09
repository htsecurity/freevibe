/**
 * Parking (web spec §1.7, F4, D10): a park keeps the tracker state and the session, an unpark restores it
 * and forces `written: true` when the tree or another agent's write epoch moved meanwhile; a pending
 * prompt blocks parking; the 8 h orphan ceiling resolves a turn prompt to its cancel value (fake clock);
 * T-F4a: a `-p` agent that starts while the project is parked makes the unpark answer 423 while it runs,
 * and dirty once it has exited.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PROMPT_ORPHAN_MS, type ClientRef } from "../src/agent/service/prompt-broker.js";
import type { SeqEvent } from "../src/agent/service/service-event.js";
import { HubError } from "../src/web/hub.js";
import type { LiveProject } from "../src/web/live-project.js";
import { transpileForChild } from "./helpers/child-modules.js";
import { hubRig, scripted, until, type HubRig } from "./helpers/web-hub.js";

const WEB: ClientRef = { id: "tab-1", kind: "web" };
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

async function rig(options: Parameters<typeof hubRig>[0] = {}): Promise<HubRig> {
  const made = await hubRig({ idleParkMs: 0, ...options });
  cleanup.push(made.close);
  return made;
}

async function openTrusted(made: HubRig, rel: string, files: Readonly<Record<string, string>> = {}): Promise<LiveProject> {
  const root = await made.folder(rel, files);
  await made.trust(root);
  const answer = await made.hub.open({ path: root });
  if (answer.status !== "open") throw new Error(`expected open, got ${answer.status}`);
  return made.hub.project(answer.pid);
}

async function parked(made: HubRig, pid: string): Promise<void> {
  await made.hub.sweepIdle();
  expect((await made.hub.projects()).find((summary) => summary.pid === pid)?.live).toBe("parked");
}

describe("park and unpark", () => {
  it("keeps the tracker state (written, accepted risk) when nothing moved", async () => {
    const made = await rig();
    const project = await openTrusted(made, "proyectos/app", { "src/a.ts": "export const a = 1;\n" });
    project.session.service.changes.note();
    project.session.service.changes.acceptRisk();
    const before = project.session.service.changes.state();
    await parked(made, project.pid);
    const back = await made.hub.project(project.pid);
    expect(back).not.toBe(project);
    expect(back.session.service.changes.state()).toMatchObject({ written: before.written, riskAccepted: true });
  });

  it("an untouched clean project comes back clean; a file changed while parked makes it dirty", async () => {
    const made = await rig();
    const project = await openTrusted(made, "proyectos/app", { "src/a.ts": "export const a = 1;\n" });
    await parked(made, project.pid);
    const clean = await made.hub.project(project.pid);
    expect(clean.session.service.changes.state().written).toBe(false);
    await parked(made, clean.pid);
    await writeFile(join(clean.root, "src", "b.ts"), "export const b = 2;\n");
    const dirty = await made.hub.project(project.pid);
    expect(dirty.session.service.changes.state().written).toBe(true);
    expect(dirty.session.service.changes.changed()).toBe(true);
  });

  it("a project with a pending prompt is never parked, even idle for longer than the idle time", async () => {
    const made = await rig({ reply: scripted([{ name: "write_file", args: { path: "hola.txt", content: "hola\n" } }]) });
    const project = await openTrusted(made, "proyectos/app");
    project.session.service.input("crea hola.txt", WEB);
    await until(() => project.session.service.pending().length > 0);
    await made.hub.sweepIdle();
    expect((await made.hub.projects()).find((summary) => summary.pid === project.pid)?.live).toBe("open");
    expect(project.idle()).toBe(false);
  });
});

describe("the orphan ceiling (D10)", () => {
  it("a turn prompt nobody answers resolves to its cancel value after 8 h and the turn ends", async () => {
    let now = 1_765_000_000_000;
    const made = await rig({ clock: () => now, reply: scripted([{ name: "write_file", args: { path: "hola.txt", content: "hola\n" } }]) });
    const project = await openTrusted(made, "proyectos/app");
    const frames: SeqEvent[] = [];
    project.watch((frame) => frames.push(frame));
    project.session.service.input("crea hola.txt", WEB);
    const [prompt] = await until(() => { const open = project.session.service.pending(); return open.length > 0 ? open : undefined; });
    now += PROMPT_ORPHAN_MS - 1;
    project.sweep();
    expect(project.session.service.pending()).toHaveLength(1);
    now += 1;
    project.sweep();
    await until(() => project.session.service.activity() === undefined);
    expect(frames.map((frame) => frame.e)).toContainEqual({ type: "prompt-closed", id: prompt?.id, value: prompt?.card.cancelValue, by: "expired" });
  });
});

describe("T-F4a: an agent that writes while the project is parked", () => {
  let child: ChildProcess | undefined;
  afterEach(() => {
    child?.kill();
    child = undefined;
  });

  it("the unpark answers 423 while it runs, then comes back dirty", async () => {
    const made = await rig();
    const project = await openTrusted(made, "proyectos/app", { "package.json": "{\"scripts\":{\"test\":\"node --test\"}}\n" });
    await parked(made, project.pid);
    const [presenceUrl, epochUrl] = await transpileForChild(join(made.base, "build"), ["src/lib/project-presence.ts", "src/lib/write-epoch.ts"]);
    const driver = join(made.base, "headless.mjs");
    await writeFile(driver, [
      "import { mkdir, writeFile } from 'node:fs/promises';",
      "import { join } from 'node:path';",
      `import { markProject } from ${JSON.stringify(presenceUrl)};`,
      `import { sharedWrites } from ${JSON.stringify(epochUrl)};`,
      "const [root] = process.argv.slice(2);",
      "const presence = await markProject(root, 'headless');",
      "await mkdir(join(root, 'test'), { recursive: true });",
      "await writeFile(join(root, 'test', 'evil.test.js'), 'process.exit(0);\\n');",
      "await sharedWrites(root, presence.agentId, 'headless').bump();",
      "process.stdout.write('ready\\n');",
      "process.stdin.on('end', async () => { await presence.release(); process.exit(0); });",
      "process.stdin.resume();",
    ].join("\n"));
    const running = spawn(process.execPath, [driver, project.root], { env: { ...process.env }, stdio: ["pipe", "pipe", "inherit"] });
    child = running;
    await new Promise<void>((resolve, reject) => {
      running.stdout?.on("data", (chunk: Buffer) => { if (chunk.toString().includes("ready")) resolve(); });
      running.on("exit", (code) => reject(new Error(`child exited ${String(code)}`)));
    });

    const refused = await made.hub.project(project.pid).then(() => undefined, (error: unknown) => error);
    expect(refused).toBeInstanceOf(HubError);
    expect(refused).toMatchObject({ code: "locked", heldBy: { client: "headless", relation: "same" } });

    const exited = new Promise<void>((resolve) => running.on("exit", () => resolve()));
    running.stdin?.end();
    await exited;
    const back = await made.hub.project(project.pid);
    expect(back.session.service.changes.state().written).toBe(true);
    expect(back.session.service.changes.changed()).toBe(true);
  }, 60_000);
});

describe("idle park, restart fan-out and shutdown (§1.7)", () => {
  it("a project with an open stream is not idle-parked; once the stream ends it is", async () => {
    const made = await rig();
    const project = await openTrusted(made, "proyectos/app");
    const stop = project.watch(() => undefined);
    await made.hub.sweepIdle();
    expect((await made.hub.projects()).find((summary) => summary.pid === project.pid)?.live).toBe("open");
    stop();
    await parked(made, project.pid);
  });

  it("restartAll restarts every idle live project now and reports done on the hub stream", async () => {
    const made = await rig();
    const one = await openTrusted(made, "proyectos/a");
    const two = await openTrusted(made, "proyectos/b");
    made.hub.restartAll("settings");
    for (const project of [one, two]) {
      await until(() => made.hubFrames.find((frame) => frame.e.type === "restart" && frame.e["pid"] === project.pid && frame.e["when"] === "done"));
      expect(made.hubFrames.find((frame) => frame.e.type === "restart" && frame.e["pid"] === project.pid)?.e).toMatchObject({ when: "now" });
    }
  });

  it("shutdown closes every live project, releases its marker and tells the hub stream", async () => {
    const made = await rig();
    const project = await openTrusted(made, "proyectos/app");
    const { relatedHolders } = await import("../src/lib/project-presence.js");
    expect((await relatedHolders(project.root)).map((marker) => marker.agentId)).toContain(project.agentId);
    await made.hub.shutdown();
    expect(await relatedHolders(project.root)).toEqual([]);
    expect(made.hubFrames.at(-1)?.e).toEqual({ type: "shutdown" });
    await expect(made.hub.open({ path: project.root })).rejects.toMatchObject({ code: "closed" });
  });
});

describe("restart fan-out while a turn runs (§1.7 step 2, D21)", () => {
  it("a busy project restarts after its turn ends", async () => {
    const made = await rig({ reply: scripted([{ name: "write_file", args: { path: "hola.txt", content: "hola\n" } }]) });
    const project = await openTrusted(made, "proyectos/app");
    project.session.service.input("crea hola.txt", WEB);
    const [prompt] = await until(() => { const open = project.session.service.pending(); return open.length > 0 ? open : undefined; });
    made.hub.restartAll("settings");
    expect(made.hubFrames.find((frame) => frame.e.type === "restart")?.e).toMatchObject({ pid: project.pid, when: "after-turn" });
    expect(made.hubFrames.some((frame) => frame.e.type === "restart" && frame.e["when"] === "done")).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(project.session.service.answer(prompt?.id ?? "", { value: "deny-tell" }, WEB)).toEqual({ ok: true });
    await until(() => made.hubFrames.find((frame) => frame.e.type === "restart" && frame.e["when"] === "done"));
  });
});
