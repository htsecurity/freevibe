/**
 * Projects and folders over HTTP (web spec §2.3, §6): the list, the gate as a hub chain seen on
 * `/app/api/events`, 423 `heldBy`, the chat-only workspace, close and remove-recent, "Crear carpeta nueva",
 * the native picker's single flight, and T-F4b (web open, then a TUI writes on the same root: the web's
 * next project task asks without the session option).
 */
import { access } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { updateAppState } from "../src/app/app-state.js";
import { markProject, type ProjectPresence } from "../src/lib/project-presence.js";
import { sharedWrites } from "../src/lib/write-epoch.js";
import { createFolderPicker, type CommandRunner } from "../src/web/fs-pick.js";
import type { ProjectState, ProjectSummary, PromptWire, WireFrame } from "../src/web/protocol.js";
import { exchange, mint } from "./helpers/app-plane.js";
import { jsonOf, setCookies } from "./helpers/raw-http.js";
import { apiRig, type ApiRig } from "./helpers/web-api.js";
import { scripted, until } from "./helpers/web-hub.js";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

async function rig(options: Parameters<typeof apiRig>[0] = {}): Promise<ApiRig> {
  const made = await apiRig(options);
  cleanup.push(made.close);
  return made;
}

const promptOpen = (frame: WireFrame): boolean => frame.e.type === "prompt-open";
const promptOf = (frame: WireFrame): PromptWire => frame.e["prompt"] as PromptWire;
const projectsOf = async (made: ApiRig): Promise<readonly ProjectSummary[]> => jsonOf(await made.get("/app/api/projects")).data as readonly ProjectSummary[];

describe("the gate over HTTP", () => {
  it("an untrusted folder: awaiting-consent, the card on the hub stream, then project-opened", async () => {
    const made = await rig();
    const root = await made.folder("proyectos/app");
    const opened = await made.send("POST", "/app/api/projects/open", { path: root });
    const answer = jsonOf(opened).data as { status: string; promptId: string };
    expect(answer.status).toBe("awaiting-consent");
    const hub = made.stream("/app/api/events");
    expect((await hub.next(() => true)).e.type).toBe("projects");
    const card = promptOf(await hub.next(promptOpen));
    expect(card).toMatchObject({ id: answer.promptId, kind: "consent/trust-folder", scope: { kind: "hub" } });
    expect((await made.send("POST", `/app/api/prompts/${answer.promptId}/answer`, { value: "trust" })).status).toBe(200);
    const done = await hub.next((frame) => frame.e.type === "project-opened");
    expect(done.e).toMatchObject({ promptId: answer.promptId });
    const listed = await projectsOf(made);
    expect(listed).toEqual([expect.objectContaining({ pid: done.e["pid"], name: "app", trusted: true, live: "open", chatOnly: false })]);
    await made.plane.plane.flush();
  });

  it("423 project-locked with heldBy while a TUI holds the folder", async () => {
    const made = await rig();
    const root = await made.folder("proyectos/app");
    await made.trust(root);
    const tui = await markProject(root, "tui");
    cleanup.push(() => tui.release());
    const refused = await made.send("POST", "/app/api/projects/open", { path: root });
    expect(refused.status).toBe(423);
    expect(jsonOf(refused).error).toMatchObject({ code: "project-locked", heldBy: { client: "tui", relation: "same" } });
  });

  it("a missing folder is 404, a relative path is 400", async () => {
    const made = await rig();
    expect((await made.send("POST", "/app/api/projects/open", { path: join(made.home, "no-existe") })).status).toBe(404);
    expect((await made.send("POST", "/app/api/projects/open", { path: "relativo/app" })).status).toBe(400);
  });

  it("chat-only: its own card, a temp workspace without files, removed when closed", async () => {
    const made = await rig();
    const root = await made.folder("proyectos/app");
    const answer = jsonOf(await made.send("POST", "/app/api/projects/open", { path: root, chatOnly: true })).data as { promptId: string };
    const hub = made.stream("/app/api/events");
    expect(promptOf(await hub.next(promptOpen)).card.options.map((option) => option.value)).toEqual(["trust", "exit"]);
    await made.send("POST", `/app/api/prompts/${answer.promptId}/answer`, { value: "trust" });
    const pid = String((await hub.next((frame) => frame.e.type === "project-opened")).e["pid"]);
    const state = jsonOf(await made.get(`/app/api/projects/${pid}/state`)).data as ProjectState;
    expect(state).toMatchObject({ chatOnly: true, name: "Solo chat" });
    const workspace = made.plane.plane.hub.live(pid)?.root ?? "";
    expect(workspace).not.toBe(root);
    await access(workspace);
    expect((await made.send("DELETE", `/app/api/projects/${pid}`)).status).toBe(200);
    await expect(access(workspace)).rejects.toThrow();
  });
});

describe("freevibe web <folder>", () => {
  it("a trusted launch folder opens during the exchange; the page's first hub stream still gets project-opened", async () => {
    const made = await rig();
    const root = await made.folder("proyectos/app");
    await made.trust(root);
    const signed = await exchange(made.plane, await mint(made.plane, { folder: root }));
    expect(signed.status).toBe(200);
    const appToken = (jsonOf(signed).data as { appToken: string }).appToken;
    const cookie = setCookies(signed).find((line) => line.startsWith("fv_app="))?.split(";")[0] ?? "";
    const session = { sid: cookie.slice("fv_app=".length), appToken, cookie };
    await until(async () => (await projectsOf(made)).some((summary) => summary.live === "open"));
    const hub = made.stream("/app/api/events", undefined, session);
    const opened = await hub.next((frame) => frame.e.type === "project-opened");
    expect(opened.e["pid"]).toBe((await projectsOf(made))[0]?.pid);
    const other = made.stream("/app/api/events");
    await other.next((frame) => frame.e.type === "projects");
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(other.frames.some((frame) => frame.e.type === "project-opened")).toBe(false);
  });
});

describe("freevibe web <folder>: the outcome is the launching session's alone (S5-R2-05)", () => {
  it("a hub stream of another session that was open before the launch never sees the outcome; the launching session's open stream does", async () => {
    const made = await rig();
    const root = await made.folder("proyectos/app");
    await made.trust(root);
    const other = made.stream("/app/api/events");
    await other.next((frame) => frame.e.type === "projects");
    const plain = await exchange(made.plane, await mint(made.plane));
    expect((jsonOf(plain).data as { opensFolder: boolean }).opensFolder).toBe(false);
    const signed = await exchange(made.plane, await mint(made.plane, { folder: root }));
    expect((jsonOf(signed).data as { opensFolder: boolean }).opensFolder).toBe(true);
    const appToken = (jsonOf(signed).data as { appToken: string }).appToken;
    const cookie = setCookies(signed).find((line) => line.startsWith("fv_app="))?.split(";")[0] ?? "";
    const mine = made.stream("/app/api/events", undefined, { sid: cookie.slice("fv_app=".length), appToken, cookie });
    const opened = await mine.next((frame) => frame.e.type === "project-opened");
    await until(async () => (await projectsOf(made)).some((summary) => summary.live === "open"));
    expect(opened.e["pid"]).toBe((await projectsOf(made))[0]?.pid);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(other.frames.some((frame) => frame.e.type === "project-opened")).toBe(false);
    const late = made.stream("/app/api/events");
    await late.next((frame) => frame.e.type === "projects");
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(late.frames.some((frame) => frame.e.type === "project-opened")).toBe(false);
  });
});

describe("freevibe web <folder>: the launching tab knows its own cards exactly (S5-R3-04)", () => {
  it("the exchange returns the launch's chain id, and the launch's card carries it; a plain code has none", async () => {
    const made = await rig();
    const root = await made.folder("proyectos/app");
    const plain = jsonOf(await exchange(made.plane, await mint(made.plane))).data as { launchChain?: string };
    expect(plain.launchChain).toBeUndefined();
    const hub = made.stream("/app/api/events");
    await hub.next((frame) => frame.e.type === "projects");
    const signed = jsonOf(await exchange(made.plane, await mint(made.plane, { folder: root }))).data as { launchChain?: string };
    expect(signed.launchChain).toMatch(/^[A-Za-z0-9_-]{22}$/u);
    const card = promptOf(await hub.next(promptOpen));
    expect(card.detail?.["chain"]).toBe(signed.launchChain);
  });

  it("an open from the page carries the page's chain id; a malformed one is 400", async () => {
    const made = await rig();
    const root = await made.folder("proyectos/app");
    const chain = "a".repeat(22);
    const opened = await made.send("POST", "/app/api/projects/open", { path: root, chain });
    expect(opened.status).toBe(200);
    const hub = made.stream("/app/api/events");
    expect(promptOf(await hub.next(promptOpen)).detail?.["chain"]).toBe(chain);
    const other = await made.folder("proyectos/otra");
    expect((await made.send("POST", "/app/api/projects/open", { path: other, chain: "corto" })).status).toBe(400);
  });
});

describe("the project list", () => {
  it("close keeps the recent; remove-recent drops it and keeps trust", async () => {
    const made = await rig();
    const pid = await made.openTrusted("proyectos/app");
    expect((await made.send("DELETE", `/app/api/projects/${pid}`)).status).toBe(200);
    expect((await projectsOf(made)).find((summary) => summary.pid === pid)).toMatchObject({ live: "closed", trusted: true });
    expect((await made.send("DELETE", `/app/api/projects/${pid}`)).status).toBe(404);
    expect((await made.send("DELETE", `/app/api/projects/${pid}/recent`)).status).toBe(200);
    expect(await projectsOf(made)).toEqual([]);
    expect((await made.send("DELETE", `/app/api/projects/${pid}/recent`)).status).toBe(404);
  });
});

describe("folders", () => {
  it("Crear carpeta nueva makes ~/proyectos/<name> once; names with paths are 400", async () => {
    const made = await rig();
    const created = await made.send("POST", "/app/api/fs/new-project", { name: "tienda" });
    expect(created.status).toBe(200);
    expect(jsonOf(created).data).toEqual({ path: join(made.home, "proyectos", "tienda") });
    expect((await made.send("POST", "/app/api/fs/new-project", { name: "tienda" })).status).toBe(409);
    for (const name of ["../fuera", "a/b", ".."]) expect((await made.send("POST", "/app/api/fs/new-project", { name })).status).toBe(400);
  });

  it("pick: unavailable without a native dialog", async () => {
    const made = await rig();
    expect(jsonOf(await made.send("POST", "/app/api/fs/pick")).data).toEqual({ unavailable: true });
  });

  it("the picker runs one dialog at a time and maps its answer", async () => {
    const calls: string[] = [];
    let finish: (stdout: string) => void = () => undefined;
    const run: CommandRunner = (command) => {
      calls.push(command.file);
      return new Promise((resolve) => { finish = (stdout) => resolve({ code: stdout === "" ? 1 : 0, stdout }); });
    };
    const picker = createFolderPicker({ platform: "darwin", run });
    const both = Promise.all([picker.pick("es"), picker.pick("es")]);
    await new Promise((resolve) => setTimeout(resolve, 10));
    finish("/Users/ana/proyectos/app/\n");
    expect(await both).toEqual([{ path: "/Users/ana/proyectos/app" }, { path: "/Users/ana/proyectos/app" }]);
    expect(calls).toEqual(["osascript"]);
    const cancelled = picker.pick("en");
    await new Promise((resolve) => setTimeout(resolve, 10));
    finish("");
    expect(await cancelled).toEqual({ cancelled: true });
    const none = createFolderPicker({ platform: "linux", run: async () => ({ missing: true }) });
    expect(await none.pick("es")).toEqual({ unavailable: true });
  });
});

describe("T-F4b", () => {
  it("web open, then a TUI writes on the same root: the next npm test in Auto asks without the session option", async () => {
    const made = await rig({ reply: scripted([{ name: "run_command", args: { command: "npm test" } }]) });
    const root = await made.folder("proyectos/app", { "package.json": "{\"scripts\":{\"test\":\"node -e 0\"}}\n" });
    await made.trust(root);
    await updateAppState((state) => ({ ...state, mode: "auto" }));
    const pid = jsonOf(await made.send("POST", "/app/api/projects/open", { path: root })).data as { pid: string };
    const tui: ProjectPresence = await markProject(root, "tui");
    cleanup.push(() => tui.release());
    await sharedWrites(root, tui.agentId, "tui").bump();
    const state = jsonOf(await made.get(`/app/api/projects/${pid.pid}/state`)).data as ProjectState;
    const live = made.stream(`/app/api/projects/${pid.pid}/events`, state.lastSeq);
    await made.send("POST", `/app/api/projects/${pid.pid}/input`, { text: "ejecuta los tests", clientMsgId: "m1" });
    const card = promptOf(await live.next(promptOpen));
    expect(card.kind).toBe("permission/command");
    expect(card.card.options.map((option) => option.value)).not.toContain("allow-session");
    expect(card.detail?.["otherAgent"]).toMatchObject({ client: "tui" });
    await made.send("POST", `/app/api/projects/${pid.pid}/abort`);
  });
});
