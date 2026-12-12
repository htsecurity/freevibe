/**
 * The pending security kinds through the web client (web spec §3.4, §11 S9 security), over HTTP on the
 * real plane and hub, scripted model, fake persistent sandbox; commands never spawn (every command card
 * is answered No) and nothing is fetched (every web card is answered No, or asked in-process).
 * - T-PEND-1 (web half): web_fetch asks in Plan, in the sandbox online and from a subtask child; a session grant names one exact
 *   host and never a look-alike that ends with it (`docs.python.org.evil.example`). The redirect and
 *   allowlist cases are tool-level (tests/web-fetch-hosts.test.ts), the IDN fixtures in
 *   tests/service-cards-web-idn.test.ts and tests/e2e/sandbox.spec.ts.
 * - T-PEND-2b (web half): apply the sandbox copy, leave the sandbox into Auto, and `npm test` shows the
 *   dirty card (the TUI half is tests/controller-sandbox-apply-review.test.ts).
 * - T-PEND-3 (web half): the Auto notice reaches a web client from setMode, a saved Auto at startup and
 *   leaving the sandbox into Auto; inside the sandbox none of them prints it. cycleMode (Shift+Tab) cycles
 *   only Preguntar, Editar sin preguntar and Solo planear, so it never turns Auto on. The fifth TUI
 *   trigger (/ajustes) is the settings page's (S8) and changes the same saved mode the startup case reads.
 */
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AFTER_CHANGES_COPY } from "../src/agent/service/copy.js";
import { PERMISSION_KEY_GUARD_MS } from "../src/agent/service/prompt-guard.js";
import type { ClientRef } from "../src/agent/service/prompt-broker.js";
import { isDocsHost } from "../src/agent/tools/web-hosts.js";
import { updateAppState } from "../src/app/app-state.js";
import type { ProjectState, PromptWire, WireFrame } from "../src/web/protocol.js";
import { fakePersistentSandbox, type FakePersistentSandbox } from "./helpers/fake-persistent-sandbox.js";
import { jsonOf } from "./helpers/raw-http.js";
import { apiRig, type ApiRig, type EventReader } from "./helpers/web-api.js";
import { chatJson } from "./helpers/fixtures.js";
import { scripted, toolCall, until, type ChatBody } from "./helpers/web-hub.js";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

const WEB: ClientRef = { id: "pend-test", kind: "web" };
const ORIGIN = { provider: "alpha", model: "alpha-coder" } as const;
const CHILD_TASK = "SUBTAREA-HIJA: lee la guía";

interface Rig {
  readonly made: ApiRig;
  readonly sandbox: FakePersistentSandbox;
  readonly pid: string;
  readonly root: string;
}

async function rig(savedMode?: "auto", team = false): Promise<Rig> {
  const sandbox = fakePersistentSandbox();
  cleanup.push(sandbox.cleanup);
  const made = await apiRig({ hub: { openSandbox: sandbox.open } });
  cleanup.push(made.close);
  const root = await made.folder("proyectos/app", { "package.json": JSON.stringify({ name: "app", scripts: { test: "vitest" } }) });
  await made.trust(root);
  if (savedMode !== undefined) await updateAppState((state) => ({ ...state, mode: savedMode }));
  // run_subtask is offered only with the model team on.
  if (team) await updateAppState((state) => ({ ...state, modelTeam: true }));
  const opened = await made.send("POST", "/app/api/projects/open", { path: root });
  const { pid } = jsonOf(opened).data as { pid: string };
  return { made, sandbox, pid, root };
}

const service = (r: Rig) => {
  const live = r.made.plane.plane.hub.live(r.pid);
  if (live === undefined) throw new Error("not live");
  return live.session.service;
};

const projectState = async (r: Rig): Promise<ProjectState> => jsonOf(await r.made.get(`/app/api/projects/${r.pid}/state`)).data as ProjectState;
const stream = async (r: Rig): Promise<EventReader> => r.made.stream(`/app/api/projects/${r.pid}/events`, (await projectState(r)).lastSeq);
const promptOpen = (frame: WireFrame): boolean => frame.e.type === "prompt-open";
const promptOf = (frame: WireFrame): PromptWire => frame.e["prompt"] as PromptWire;
const turnEnd = (frame: WireFrame): boolean => frame.e.type === "activity" && frame.e["kind"] === "turn" && frame.e["state"] === "end";
const autoNotice = (frame: WireFrame): boolean => frame.e.type === "notice" && (frame.e["notice"] as { kind?: string }).kind === "auto-host";
const autoNotices = (reader: EventReader): number => reader.frames.filter(autoNotice).length;
const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function answer(r: Rig, prompt: PromptWire, value: string): Promise<void> {
  await pause(PERMISSION_KEY_GUARD_MS + 50);
  const response = await r.made.send("POST", `/app/api/prompts/${prompt.id}/answer`, { value });
  expect(response.status).toBe(200);
}

async function send(r: Rig, text: string): Promise<void> {
  expect((await r.made.send("POST", `/app/api/projects/${r.pid}/input`, { text, clientMsgId: `m${Date.now()}` })).status).toBe(202);
}

async function enter(r: Rig, network: "offline" | "online"): Promise<void> {
  expect((await r.made.send("POST", `/app/api/projects/${r.pid}/sandbox/enter`, { network })).status).toBe(202);
  await until(async () => {
    const state = jsonOf(await r.made.get(`/app/api/projects/${r.pid}/sandbox`)).data as { on: boolean; opening: boolean };
    return state.on && !state.opening ? state : undefined;
  });
}

/** The model fetches `url`; the card that opens is answered No, so nothing is looked up or fetched. */
async function fetchCard(r: Rig, url: string): Promise<PromptWire> {
  r.made.setReply(scripted([{ name: "web_fetch", args: { url } }]));
  const reader = await stream(r);
  await send(r, "lee esa página");
  const prompt = promptOf(await reader.next(promptOpen));
  await answer(r, prompt, "deny");
  await reader.next(turnEnd);
  return prompt;
}

describe("T-PEND-1 in the web: web_fetch asks per host", () => {
  it("asks in Plan", async () => {
    const r = await rig();
    expect(await service(r).setMode("plan", WEB)).toEqual({ status: "applied" });
    const prompt = await fetchCard(r, "https://example.com/guia");
    expect(prompt.kind).toBe("permission/web");
    expect(prompt.detail?.["request"]).toMatchObject({ kind: "web", host: "example.com", url: "https://example.com/guia" });
  });

  it("asks in the sandbox with internet", async () => {
    const r = await rig();
    await enter(r, "online");
    const prompt = await fetchCard(r, "https://example.com/guia");
    expect(prompt.kind).toBe("permission/web");
    expect((await projectState(r)).snapshot?.sandbox).toBe("online");
  });

  it("in the sandbox without internet web_fetch is refused offline, before any card (as in the TUI)", async () => {
    const r = await rig();
    await enter(r, "offline");
    r.made.setReply(scripted([{ name: "web_fetch", args: { url: "https://example.com/guia" } }]));
    const reader = await stream(r);
    await send(r, "lee esa página");
    await reader.next(turnEnd);
    expect(reader.frames.some(promptOpen)).toBe(false);
    const ended = reader.frames.find((frame) => frame.e.type === "agent" && (frame.e["event"] as { type?: string }).type === "tool-end");
    expect(JSON.stringify(ended?.e)).toContain("offline");
  });

  it("asks for a subtask child, through the same service card", async () => {
    const r = await rig(undefined, true);
    r.made.setReply((body: ChatBody) => {
      const tools = body.messages.filter(({ role }) => role === "tool").length;
      if (JSON.stringify(body.messages).includes(CHILD_TASK)) return tools === 0 ? toolCall("child", { name: "web_fetch", args: { url: "https://example.com/hija" } }) : chatJson("hija hecha");
      return tools === 0 ? toolCall("parent", { name: "run_subtask", args: { role: "explore", task: CHILD_TASK } }) : chatJson("padre hecho");
    });
    const reader = await stream(r);
    await send(r, "usa una subtarea");
    await reader.next((frame) => frame.e.type === "agent" && (frame.e["event"] as { type?: string }).type === "subtask-start");
    const prompt = promptOf(await reader.next(promptOpen));
    expect(prompt.kind).toBe("permission/web");
    expect(prompt.detail?.["request"]).toMatchObject({ host: "example.com", url: "https://example.com/hija" });
    await answer(r, prompt, "deny");
    await reader.next(turnEnd);
  });

  it("a session grant names one exact host, never a look-alike that ends with it", async () => {
    const r = await rig();
    const reader = await stream(r);
    const decided = service(r).host.askPermission({ kind: "web", tool: "web_fetch", url: "https://example.org/a", host: "example.org", requestedBy: ORIGIN });
    const prompt = promptOf(await reader.next(promptOpen));
    expect(prompt.card.options.map((option) => option.value)).toEqual(["deny", "allow", "allow-session"]);
    await answer(r, prompt, "allow-session");
    expect(await decided).toMatchObject({ kind: "allow-session" });
    expect(service(r).allowsWebHost("example.org")).toBe(true);
    for (const lookAlike of ["example.org.evil.example", "evil-example.org", "sub.example.org"]) expect(service(r).allowsWebHost(lookAlike)).toBe(false);
    expect(isDocsHost("docs.python.org")).toBe(true);
    expect(isDocsHost("docs.python.org.evil.example")).toBe(false);
  });
});

describe("T-PEND-2b in the web: apply, leave into Auto, npm test asks", () => {
  it("shows the dirty card on the host after the copy was applied", async () => {
    const r = await rig();
    await enter(r, "offline");
    const copy = r.sandbox.copy();
    if (copy === undefined) throw new Error("no copy");
    await writeFile(path.join(copy, "nuevo.ts"), "export const nuevo = 1;\n");
    const reader = await stream(r);
    const applied = await r.made.send("POST", `/app/api/projects/${r.pid}/sandbox/apply`, {});
    const { promptId } = jsonOf(applied).data as { promptId: string };
    expect((await r.made.send("POST", `/app/api/prompts/${promptId}/answer`, { value: "apply-normal" })).status).toBe(200);
    await reader.next((frame) => frame.e.type === "info" && JSON.stringify(frame.e).includes("Aplicados: 1"));

    expect(await service(r).setMode("auto", WEB)).toEqual({ status: "applied" });
    const exit = await r.made.send("POST", `/app/api/projects/${r.pid}/sandbox/exit`, {});
    expect(jsonOf(exit).data).toEqual({ mode: "auto" });

    r.made.setReply(scripted([{ name: "run_command", args: { command: "npm test" } }]));
    const host = await stream(r);
    await send(r, "pasa los tests");
    const prompt = promptOf(await host.next(promptOpen));
    expect(prompt.kind).toBe("permission/command");
    expect(prompt.card.title).toEqual(AFTER_CHANGES_COPY.title);
    await answer(r, prompt, "deny");
    await host.next(turnEnd);
  });
});

describe("T-PEND-3 in the web: the Auto notice reaches a web client", () => {
  it("from setMode on the host, each time Auto is turned on; cycleMode never reaches Auto", async () => {
    const r = await rig();
    const reader = await stream(r);
    expect(await service(r).setMode("auto", WEB)).toEqual({ status: "applied" });
    await reader.next(autoNotice);
    expect(await service(r).setMode("ask", WEB)).toEqual({ status: "applied" });
    for (let step = 0; step < 3; step += 1) service(r).cycleMode();
    expect((await projectState(r)).snapshot?.mode).toBe("ask");
    expect(autoNotices(reader)).toBe(1);
    expect(await service(r).setMode("auto", WEB)).toEqual({ status: "applied" });
    await until(() => (autoNotices(reader) === 2 ? true : undefined));
  });

  it("at startup from a saved Auto", async () => {
    const r = await rig("auto");
    const replay = r.made.stream(`/app/api/projects/${r.pid}/events`, 0);
    await replay.next(autoNotice);
    expect((await projectState(r)).snapshot?.mode).toBe("auto");
  });

  it("leaving the sandbox into Auto; inside the sandbox nothing prints it", async () => {
    const r = await rig();
    await enter(r, "offline");
    const reader = await stream(r);
    expect(await service(r).setMode("auto", WEB)).toEqual({ status: "applied" });
    expect(await service(r).setMode("ask", WEB)).toEqual({ status: "applied" });
    service(r).cycleMode();
    service(r).cycleMode();
    expect((await projectState(r)).snapshot?.mode).toBe("plan");
    expect(await service(r).setMode("auto", WEB)).toEqual({ status: "applied" });
    expect((await projectState(r)).snapshot?.mode).toBe("auto");
    expect(autoNotices(reader)).toBe(0);
    expect((await r.made.send("POST", `/app/api/projects/${r.pid}/sandbox/exit`, {})).status).toBe(200);
    await reader.next(autoNotice);
    expect(autoNotices(reader)).toBe(1);
  });
});
