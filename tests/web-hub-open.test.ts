/**
 * AgentHub open, presence and the cap (web spec §1.7, §6.2, F4, D3, D11): single-flight per realpath,
 * 423 for a TUI marker on a related folder, two LiveProjects on nested roots see each other (T-F4c iii),
 * and the fourth project parks an idle one or answers `limit` when all are busy. Real embedded gateways
 * on one scripted mock upstream; HOME and FREEVIBE_HOME are temp folders.
 */
import { afterEach, describe, expect, it } from "vitest";
import type { ClientRef } from "../src/agent/service/prompt-broker.js";
import { markProject, relatedHolders, type ProjectPresence } from "../src/lib/project-presence.js";
import { HubError } from "../src/web/hub.js";
import type { LiveProject } from "../src/web/live-project.js";
import { hubRig, scripted, until, type HubRig } from "./helpers/web-hub.js";

const WEB: ClientRef = { id: "tab-1", kind: "web" };
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

async function rig(options: Parameters<typeof hubRig>[0] = {}): Promise<HubRig> {
  const made = await hubRig(options);
  cleanup.push(made.close);
  return made;
}

async function openTrusted(made: HubRig, rel: string): Promise<LiveProject> {
  const root = await made.folder(rel);
  await made.trust(root);
  const answer = await made.hub.open({ path: root });
  if (answer.status !== "open") throw new Error(`expected open, got ${answer.status}`);
  return made.hub.project(answer.pid);
}

/** Starts a turn that stops on a write_file permission card; resolves once the card is pending. */
async function busyWithCard(project: LiveProject): Promise<void> {
  project.session.service.input("crea hola.txt", WEB);
  await until(() => project.session.service.pending().length > 0);
}

async function failure(promise: Promise<unknown>): Promise<HubError> {
  try {
    await promise;
  } catch (error: unknown) {
    if (error instanceof HubError) return error;
    throw error;
  }
  throw new Error("expected a HubError");
}

describe("AgentHub.open", () => {
  it("ten concurrent opens of one folder give one trust card and then one LiveProject", async () => {
    const made = await rig();
    const root = await made.folder("proyectos/app");
    const answers = await Promise.all(Array.from({ length: 10 }, () => made.hub.open({ path: root })));
    const ids = new Set(answers.map((answer) => (answer.status === "awaiting-consent" ? answer.promptId : "open")));
    expect([...ids]).toHaveLength(1);
    const [promptId] = [...ids];
    expect(promptId).not.toBe("open");
    expect(made.hubFrames.filter((frame) => frame.e.type === "prompt-open")).toHaveLength(1);

    expect(await made.desk.answer(promptId ?? "", { value: "trust" }, WEB)).toEqual({ ok: true });
    const opened = await until(() => made.hubFrames.find((frame) => frame.e.type === "project-opened"));
    expect(opened.e).toMatchObject({ type: "project-opened", promptId });

    const again = await Promise.all(Array.from({ length: 10 }, () => made.hub.open({ path: root })));
    expect(new Set(again.map((answer) => JSON.stringify(answer))).size).toBe(1);
    expect(again[0]).toEqual({ status: "open", pid: opened.e["pid"] });
    expect((await made.hub.projects()).filter((summary) => summary.live === "open")).toHaveLength(1);
  });

  it("Cancel on the trust card ends the chain as cancelled and opens nothing", async () => {
    const made = await rig();
    const root = await made.folder("proyectos/app");
    const answer = await made.hub.open({ path: root });
    expect(answer.status).toBe("awaiting-consent");
    if (answer.status !== "awaiting-consent") return;
    await made.desk.answer(answer.promptId, { value: "exit" }, WEB);
    const failed = await until(() => made.hubFrames.find((frame) => frame.e.type === "project-open-failed"));
    expect(failed.e).toMatchObject({ reason: "cancelled", promptId: answer.promptId });
    expect((await made.hub.projects()).some((summary) => summary.live === "open")).toBe(false);
  });

  it("the home folder asks first; 'create' makes ~/proyectos/<name> and gates that folder", async () => {
    const made = await rig();
    const answer = await made.hub.open({ path: "~" });
    if (answer.status !== "awaiting-consent") throw new Error("expected a card");
    const card = made.hubFrames.find((frame) => frame.e.type === "prompt-open");
    expect(card?.e).toMatchObject({ prompt: { kind: "consent/home-folder" } });
    await made.desk.answer(answer.promptId, { value: "create", field: "nuevo" }, WEB);
    const trust = await until(() => made.hubFrames.filter((frame) => frame.e.type === "prompt-open")[1]);
    expect(trust.e).toMatchObject({ prompt: { kind: "consent/trust-folder" } });
    await made.desk.answer(String((trust.e["prompt"] as { id: string }).id), { value: "trust" }, WEB);
    await until(() => made.hubFrames.find((frame) => frame.e.type === "project-opened"));
    const [summary] = (await made.hub.projects()).filter((item) => item.live === "open");
    expect(summary?.name).toBe("nuevo");
    expect(summary?.displayPath).toBe(["~", "proyectos", "nuevo"].join(summary?.displayPath.includes("\\") ? "\\" : "/"));
  });
});

describe("the folder cards name their folder (S5-R2-01)", () => {
  const folderOf = (frame: { readonly e: Readonly<Record<string, unknown>> } | undefined): unknown => (frame?.e["prompt"] as { detail?: { folder?: unknown } } | undefined)?.detail?.folder;
  const sep = (text: string): string => text.split("/").join(process.platform === "win32" ? "\\" : "/");

  it("the home card names ~ and the trust card names the folder it will trust", async () => {
    const made = await rig();
    const answer = await made.hub.open({ path: "~" });
    if (answer.status !== "awaiting-consent") throw new Error("expected a card");
    expect(folderOf(made.hubFrames.find((frame) => frame.e.type === "prompt-open"))).toBe("~");
    await made.desk.answer(answer.promptId, { value: "create", field: "nuevo" }, WEB);
    const trust = await until(() => made.hubFrames.filter((frame) => frame.e.type === "prompt-open")[1]);
    expect(folderOf(trust)).toBe(sep("~/proyectos/nuevo"));
  });

  it("a bidi control in the folder name reaches the card spelled, not stripped", async () => {
    const made = await rig();
    const root = await made.folder("proyectos/factura\u202Etxt.exe");
    const answer = await made.hub.open({ path: root });
    expect(answer.status).toBe("awaiting-consent");
    expect(folderOf(made.hubFrames.find((frame) => frame.e.type === "prompt-open"))).toBe(sep("~/proyectos/factura⟨U+202E⟩txt.exe"));
  });
});

describe("a folder chain is tagged with its chain id (S5-R3-04)", () => {
  const CHAIN = "c".repeat(22);
  const chainOf = (frame: { readonly e: Readonly<Record<string, unknown>> } | undefined): unknown => (frame?.e["prompt"] as { detail?: { chain?: unknown } } | undefined)?.detail?.chain;

  it("every card of the chain carries the opener's chain id, and so does the outcome", async () => {
    const made = await rig();
    const answer = await made.hub.open({ path: "~", chain: CHAIN });
    if (answer.status !== "awaiting-consent") throw new Error("expected a card");
    expect(chainOf(made.hubFrames.find((frame) => frame.e.type === "prompt-open"))).toBe(CHAIN);
    await made.desk.answer(answer.promptId, { value: "create", field: "nuevo" }, WEB);
    const trust = await until(() => made.hubFrames.filter((frame) => frame.e.type === "prompt-open")[1]);
    expect(chainOf(trust)).toBe(CHAIN);
    await made.desk.answer(String((trust.e["prompt"] as { id: string }).id), { value: "trust" }, WEB);
    const opened = await until(() => made.hubFrames.find((frame) => frame.e.type === "project-opened"));
    expect(opened.e).toMatchObject({ promptId: answer.promptId, chain: CHAIN });
  });

  it("an open without a chain id gets a fresh one; a second opener of the same folder joins the first chain", async () => {
    const made = await rig();
    const root = await made.folder("proyectos/app");
    const first = await made.hub.open({ path: root });
    const second = await made.hub.open({ path: root, chain: CHAIN });
    expect(second).toEqual(first);
    const chain = chainOf(made.hubFrames.find((frame) => frame.e.type === "prompt-open"));
    expect(chain).toMatch(/^[A-Za-z0-9_-]{22}$/u);
    expect(chain).not.toBe(CHAIN);
  });
});

describe("project names and paths keep invisible characters spelled (SC-9, S5-R2-06)", () => {
  it("the list names a bidi folder with ⟨U+202E⟩, and the hub stream's redaction keeps it", async () => {
    const made = await rig();
    const project = await openTrusted(made, "proyectos/factura\u202Etxt.exe");
    const [summary] = (await made.hub.projects()).filter((item) => item.pid === project.pid);
    expect(summary?.name).toBe("factura⟨U+202E⟩txt.exe");
    expect(summary?.displayPath).toMatch(/factura⟨U\+202E⟩txt\.exe$/u);
    const listed = await until(() => made.hubFrames.filter((frame) => frame.e.type === "projects").at(-1));
    expect(JSON.stringify(listed.e)).toContain("factura⟨U+202E⟩txt.exe");
    expect(JSON.stringify(listed.e)).not.toContain("facturatxt.exe");
  });
});

describe("presence (D11, F4)", () => {
  const held: ProjectPresence[] = [];
  afterEach(async () => {
    for (const presence of held.splice(0)) await presence.release();
  });

  for (const [relation, markerRel] of [["same", "proyectos/app"], ["parent", "proyectos"], ["child", "proyectos/app/packages/api"]] as const) {
    it(`a TUI marker on the ${relation} folder answers 423 with heldBy`, async () => {
      const made = await rig();
      const root = await made.folder("proyectos/app");
      await made.folder("proyectos/app/packages/api");
      await made.trust(root);
      held.push(await markProject(await made.folder(markerRel), "tui"));
      const error = await failure(made.hub.open({ path: root }));
      expect(error.code).toBe("locked");
      expect(error.heldBy).toMatchObject({ client: "tui", relation });
    });
  }

  it("T-F4c (iii): two LiveProjects on nested roots see each other by agent id", async () => {
    const made = await rig();
    const app = await openTrusted(made, "proyectos/app");
    const api = await openTrusted(made, "proyectos/app/packages/api");
    expect(app.agentId).toBeDefined();
    expect(api.agentId).not.toBe(app.agentId);
    expect((await relatedHolders(app.root, { excludeAgentId: app.agentId })).map((marker) => marker.agentId)).toContain(api.agentId);
    await app.session.service.changes.refresh();
    expect(app.session.service.changes.otherAgent()).toMatchObject({ client: "web" });
    // The live web agent alone makes project tasks ask (without option 3); a write by it also counts as one.
    expect(app.session.service.changes.changed()).toBe(true);
    expect(app.session.service.changes.state().written).toBe(false);
    api.session.service.changes.note();
    await api.session.service.changes.settled();
    await app.session.service.changes.refresh();
    expect(app.session.service.changes.state().written).toBe(true);
  });
});

describe("the cap of live projects (§1.7)", () => {
  it("a fourth project parks the least recently used idle one", async () => {
    const made = await rig();
    const first = await openTrusted(made, "proyectos/a");
    await openTrusted(made, "proyectos/b");
    await openTrusted(made, "proyectos/c");
    await openTrusted(made, "proyectos/d");
    const summaries = await made.hub.projects();
    expect(summaries.filter((summary) => summary.live === "open")).toHaveLength(3);
    expect(summaries.find((summary) => summary.pid === first.pid)?.live).toBe("parked");
  });

  it("answers limit when all three are busy, and a pending prompt blocks parking", async () => {
    const made = await rig({ reply: scripted([{ name: "write_file", args: { path: "hola.txt", content: "hola\n" } }]) });
    const projects = [await openTrusted(made, "proyectos/a"), await openTrusted(made, "proyectos/b"), await openTrusted(made, "proyectos/c")];
    for (const project of projects) await busyWithCard(project);
    const fourth = await made.folder("proyectos/d");
    await made.trust(fourth);
    expect((await failure(made.hub.open({ path: fourth }))).code).toBe("limit");
    await expect(projects[0]?.park()).rejects.toThrow(/busy/u);
    expect((await made.hub.projects()).filter((summary) => summary.live === "open")).toHaveLength(3);
  });
});
