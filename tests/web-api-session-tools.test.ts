/**
 * S6 over HTTP (web spec §2.4, §11 S6 security and E2E rows at the API level): `!` with `app.webShell`
 * (refused in chat-only and when off, 409, audit lines either way; its output card says whether it went
 * to the model), `/slash` typed in the composer (`/modo plan` equals the menu, panels as `ui-open`,
 * cards as `card`, a queued `/compactar` runs after the turn), the mode routes (Shift+Tab never reaches
 * Full; Full on the host asks with Cancel preselected; Auto on the host gives the notice), sessions (new,
 * list, resume with the handoff block, continue), changes and diffs by issued index only (400 otherwise),
 * undo through its card, and `/output`, `/thoughts`, `/history` redacted.
 */
import { readFile,writeFile,symlink,rm,link } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { updateAppState } from "../src/app/app-state.js";
import type { ProjectState, PromptWire, WireFrame } from "../src/web/protocol.js";
import { apiRig, type ApiRig } from "./helpers/web-api.js";
import { scripted, type Reply } from "./helpers/web-hub.js";
import { jsonOf, rawRequest, type RawResponse } from "./helpers/raw-http.js";
import { appHeaders } from "./helpers/app-plane.js";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

/** A project .env value: the project's redactor knows it, so it must never leave the process. */
const SECRET = "sk-proj-s6SECRETvalue0123456789abcdef";
const ENV = { ".env": `OPENAI_API_KEY=${SECRET}\n`, "README.md": "# app\n" };
const WRITE = scripted([{ name: "write_file", args: { path: "hola.txt", content: "hola\n" } }]);

async function rig(options: Parameters<typeof apiRig>[0] = {}): Promise<ApiRig> {
  const made = await apiRig(options);
  cleanup.push(made.close);
  return made;
}

const dataOf = <T>(response: { text: string }): T => jsonOf(response as never).data as T;
const ended = (kind: string) => (frame: WireFrame): boolean => frame.e.type === "activity" && frame.e["kind"] === kind && frame.e["state"] === "end";
const turnEnd = ended("turn");
const typed = (type: string) => (frame: WireFrame): boolean => frame.e.type === type;
const promptOf = (frame: WireFrame): PromptWire => frame.e["prompt"] as PromptWire;
const api = (pid: string, path: string): string => `/app/api/projects/${pid}/${path}`;

async function state(made: ApiRig, pid: string): Promise<ProjectState> {
  return dataOf<ProjectState>(await made.get(api(pid, "state")));
}

async function live(made: ApiRig, pid: string): Promise<ReturnType<ApiRig["stream"]>> {
  return made.stream(api(pid, "events"), (await state(made, pid)).lastSeq);
}

async function input(made: ApiRig, pid: string, text: string, id = "m1"): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await made.send("POST", api(pid, "input"), { text, clientMsgId: id });
  return { status: response.status, body: jsonOf(response) as Record<string, unknown> };
}

/** Node's client sends a DELETE body without a length unless told (browsers always send one). */
async function deleteWithBody(made: ApiRig, path: string, body: unknown): Promise<RawResponse> {
  const text = JSON.stringify(body);
  const headers = appHeaders(made.plane, made.session, { "content-type": "application/json", "content-length": String(Buffer.byteLength(text)) });
  return rawRequest(made.plane.port, { method: "DELETE", path, headers, body: text });
}

async function auditLines(made: ApiRig): Promise<readonly Record<string, unknown>[]> {
  await made.plane.plane.flush();
  const text = await readFile(join(made.base, "audit.jsonl"), "utf8").catch(() => "");
  return text.split("\n").filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>);
}

async function openChatOnly(made: ApiRig): Promise<string> {
  const root = await made.folder("proyectos/charla");
  const waiting = jsonOf(await made.send("POST", "/app/api/projects/open", { path: root, chatOnly: true })).data as { promptId: string };
  const hub = made.stream("/app/api/events");
  await made.send("POST", `/app/api/prompts/${waiting.promptId}/answer`, { value: "trust" });
  return String((await hub.next((frame) => frame.e.type === "project-opened")).e["pid"]);
}

describe("! from the browser (D22, SC-19)", () => {
  it("runs on the host, says whether the output went to the model, writes an audit line and keeps /output redacted", async () => {
    const made = await rig();
    const pid = await made.openTrusted("proyectos/app", ENV);
    const events = await live(made, pid);
    expect((await input(made, pid, "!ls")).status).toBe(202);
    const listed = await events.next(typed("shell-output"));
    expect(listed.e).toMatchObject({ command: "ls", sentToModel: true, where: "host" });
    expect(String(listed.e["output"])).toContain("README.md");

    expect((await input(made, pid, "!cat .env", "m2")).status).toBe(202);
    const cat = await events.next((frame) => frame.e.type === "shell-output" && frame.e["command"] === "cat .env");
    expect(cat.e["sentToModel"]).toBe(false);
    expect(JSON.stringify(cat.e)).not.toContain(SECRET);
    const output = dataOf<{ text: string }>(await made.get(api(pid, "output")));
    expect(output.text).toContain("OPENAI_API_KEY=");
    expect(output.text).not.toContain(SECRET);

    const lines = await auditLines(made);
    expect(lines.filter((line) => line["event"] === "shell.run").map((line) => line["command"])).toEqual(["ls", "cat .env"]);
    expect(made.recorded.join("\n")).not.toContain(SECRET);
  });

  it("is refused with 409 in chat-only and when app.webShell is off, with an audit line each", async () => {
    const made = await rig();
    const chat = await openChatOnly(made);
    const refusedChat = await input(made, chat, "!ls");
    expect(refusedChat.status).toBe(409);
    expect(refusedChat.body).toMatchObject({ error: { code: "refused" } });

    const pid = await made.openTrusted("proyectos/app");
    await updateAppState((saved) => ({ ...saved, webShell: false }));
    const refusedOff = await input(made, pid, "!echo hola");
    expect(refusedOff.status).toBe(409);
    await updateAppState((saved) => ({ ...saved, webShell: true }));
    const events = await live(made, pid);
    expect((await input(made, pid, "!echo hola", "m3")).status).toBe(202);
    await events.next(typed("shell-output"));

    const lines = await auditLines(made);
    expect(lines.filter((line) => line["event"] === "shell.refused").map((line) => [line["command"], line["reason"]])).toEqual([["ls", "chat-only"], ["echo hola", "web-shell-off"]]);
    expect(lines.filter((line) => line["event"] === "shell.run").map((line) => line["command"])).toEqual(["echo hola"]);
  });
});

describe("/slash typed in the composer (D8)", () => {
  it("/modo plan equals the menu; a panel is ui-open, a card is card, an unknown name suggests one", async () => {
    const made = await rig();
    const pid = await made.openTrusted("proyectos/app");
    const events = await live(made, pid);
    expect((await input(made, pid, "/modo plan")).status).toBe(202);
    await events.next((frame) => frame.e.type === "status" && (frame.e["status"] as { mode?: string }).mode === "plan");
    expect((await state(made, pid)).snapshot?.mode).toBe("plan");

    await input(made, pid, "/reanudar", "m2");
    expect((await events.next(typed("ui-open"))).e).toMatchObject({ panel: "/reanudar" });
    await input(made, pid, "/seguridad", "m3");
    expect((await events.next(typed("card"))).e).toMatchObject({ card: { kind: "security" } });
    await input(made, pid, "/", "m4");
    await events.next((frame) => frame.e.type === "ui-open" && frame.e["panel"] === "palette");
    await input(made, pid, "/modoo", "m5");
    const unknown = await events.next((frame) => frame.e.type === "info" && JSON.stringify(frame.e).includes("/modoo"));
    expect(JSON.stringify(unknown.e)).toContain("/modo");
  });

  it("a /compactar queued during a turn runs after it", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const slow: Reply = async (body) => {
      await gate;
      return scripted([])(body, undefined as never);
    };
    const made = await rig({ reply: slow });
    const pid = await made.openTrusted("proyectos/app");
    const events = await live(made, pid);
    expect(dataOf<unknown>(await made.send("POST", api(pid, "input"), { text: "hola", clientMsgId: "a" }))).toEqual({ accepted: "run" });
    expect(dataOf<unknown>(await made.send("POST", api(pid, "input"), { text: "/compactar", clientMsgId: "b" }))).toEqual({ accepted: "queued", position: 1 });
    release();
    const turn = await events.next(turnEnd);
    const compact = await events.next((frame) => frame.e.type === "activity" && frame.e["kind"] === "compact" && frame.e["state"] === "start");
    expect(compact.seq).toBeGreaterThan(turn.seq);
  });
});

describe("mode routes (P44, D18)", () => {
  it("Shift+Tab cycles the three basic modes, never Auto or Full; Full on the host asks with Cancel preselected; Auto on the host gives the notice", async () => {
    const made = await rig();
    const pid = await made.openTrusted("proyectos/app");
    const events = await live(made, pid);
    const seen = new Set<string>();
    for (let step = 0; step < 6; step += 1) {
      const cycled = dataOf<{ mode?: string }>(await made.send("POST", api(pid, "mode/cycle")));
      seen.add(cycled.mode ?? "");
    }
    expect([...seen].sort()).toEqual(["ask", "auto-edit", "plan"]);
    expect(seen.has("full")).toBe(false);
    expect(dataOf<{ status: string }>(await made.send("PUT", api(pid, "mode"), { mode: "auto" })).status).toBe("applied");
    await events.next((frame) => frame.e.type === "notice" && (frame.e["notice"] as { kind?: string }).kind === "auto-host");

    const full = dataOf<{ status: string; promptId?: string }>(await made.send("PUT", api(pid, "mode"), { mode: "full" }));
    expect(full.status).toBe("awaiting-consent");
    const card = promptOf(await events.next((frame) => frame.e.type === "prompt-open" && promptOf(frame).kind === "consent/full-mode"));
    expect(card.card.defaultValue).toBe(card.card.cancelValue);
    expect((await made.send("PUT", api(pid, "mode"), { mode: "root" })).status).toBe(400);
  });

  it("a saved Auto default's startup notice reaches /state, once, before the turns (P55, S6-R1-06)", async () => {
    const made = await rig();
    await updateAppState((saved) => ({ ...saved, mode: "auto" }));
    const pid = await made.openTrusted("proyectos/app");
    const opened = await state(made, pid);
    expect(opened.snapshot?.mode).toBe("auto");
    expect(opened.transcript).toEqual([expect.objectContaining({ kind: "notice", notice: { kind: "auto-host" } })]);
    const events = await live(made, pid);
    await input(made, pid, "hola");
    await events.next(turnEnd);
    const after = (await state(made, pid)).transcript.map((item) => item.kind);
    expect(after.slice(0, 2)).toEqual(["notice", "user"]);
    expect(after.filter((kind) => kind === "notice")).toHaveLength(1);
    await made.send("POST", api(pid, "new"));
    expect((await state(made, pid)).transcript).toEqual([]);
  });

  it("every turn to Auto or Full is in the audit log with how it came (SC-18, S6-R1-02)", async () => {
    const made = await rig();
    const pid = await made.openTrusted("proyectos/app");
    expect(dataOf<{ status: string }>(await made.send("PUT", api(pid, "mode"), { mode: "auto" })).status).toBe("applied");
    expect(dataOf<{ status: string }>(await made.send("PUT", api(pid, "mode"), { mode: "plan" })).status).toBe("applied");
    // plan → ask → auto-edit → plan: the cycle never reaches Auto, so it adds no line.
    for (let step = 0; step < 3; step += 1) await made.send("POST", api(pid, "mode/cycle"));
    await input(made, pid, "/modo manual");
    await input(made, pid, "/modo auto", "m2");
    const audited = async (): Promise<number> => (await auditLines(made)).filter((line) => line["event"] === "mode.change").length;
    await expect.poll(audited).toBe(2);
    const full = dataOf<{ status: string; promptId: string }>(await made.send("PUT", api(pid, "mode"), { mode: "full" }));
    expect((await made.send("POST", `/app/api/prompts/${full.promptId}/answer`, { value: "yes" })).status).toBe(200);
    await expect.poll(audited).toBe(3);
    const changes = (await auditLines(made)).filter((line) => line["event"] === "mode.change");
    expect(changes.map((line) => [line["to"], line["via"], line["by"]])).toEqual([
      ["auto", "menu", "web"], ["auto", "slash", "web"], ["full", "consent", "web"],
    ]);
    expect(changes.every((line) => line["pid"] === pid && typeof line["from"] === "string")).toBe(true);
  });
});

describe("sessions (P16–P18)", () => {
  it("new, list, resume (the handoff block closes the resumed part) and continue", async () => {
    const made = await rig();
    const pid = await made.openTrusted("proyectos/app");
    const events = await live(made, pid);
    await input(made, pid, "primera conversación");
    await events.next(turnEnd);
    const first = (await state(made, pid)).session.id ?? "";
    expect(dataOf<unknown>(await made.send("POST", api(pid, "new")))).toEqual({ status: "applied" });
    const second = await state(made, pid);
    expect(second.session.id).not.toBe(first);
    expect(second.session.resumed).toBe(false);
    const listed = dataOf<readonly { id: string; firstPrompt: string }[]>(await made.get(api(pid, "sessions")));
    expect(listed.map((item) => item.id)).toContain(first);

    expect(dataOf<unknown>(await made.send("POST", api(pid, "resume"), { sessionId: first }))).toEqual({ status: "resumed", id: first });
    const resumed = await state(made, pid);
    expect(resumed.session).toEqual({ id: first, resumed: true });
    expect(resumed.transcript.at(-1)).toMatchObject({ kind: "handoff" });
    expect(dataOf<{ status: string }>(await made.send("POST", api(pid, "resume"), { sessionId: "no-such-session" })).status).toBe("refused");
    expect((await made.send("POST", api(pid, "resume"), { sessionId: "../x" })).status).toBe(400);
    expect(dataOf<{ status: string }>(await made.send("POST", api(pid, "continue"))).status).toMatch(/resumed|none/u);
  });

  it("POST /new sent with an input is refused busy; the message stays in the session the page shows (S6-R1-03)", async () => {
    const made = await rig();
    const pid = await made.openTrusted("proyectos/app");
    const events = await live(made, pid);
    const [sent, renewed] = await Promise.all([input(made, pid, "carrera"), made.send("POST", api(pid, "new"))]);
    expect(sent.status).toBe(202);
    expect(dataOf<unknown>(renewed)).toEqual({ status: "refused", code: "busy" });
    await events.next(turnEnd);
    const after = await state(made, pid);
    expect(after.transcript.filter((item) => item.kind === "user").map((item) => item["text"])).toEqual(["carrera"]);
  });
});

describe("changes, diff and undo (P21, P22, F13)", () => {
  it("a diff comes only by an index GET /changes issued; undo asks, restores and reports", async () => {
    const made = await rig({ reply: WRITE });
    const pid = await made.openTrusted("proyectos/app");
    await updateAppState((saved) => ({ ...saved, mode: "auto-edit" }));
    expect((await made.send("PUT", api(pid, "mode"), { mode: "auto-edit" })).status).toBe(200);
    const events = await live(made, pid);
    expect((await made.send("POST", api(pid, "changes/diff"), { index: 0 })).status).toBe(400);
    await input(made, pid, "crea hola.txt");
    await events.next(turnEnd);
    const files = dataOf<readonly { index: number; path: string }[]>(await made.get(api(pid, "changes")));
    expect(files.map((file) => file.path)).toEqual(["hola.txt"]);
    const index = files[0]?.index ?? -1;
    const diff = await made.send("POST", api(pid, "changes/diff"), { index });
    expect(diff.status).toBe(200);
    expect(dataOf<{ path: string }>(diff).path).toBe("hola.txt");
    expect((await made.send("POST", api(pid, "changes/diff"), { index: index + 7 })).status).toBe(400);
    expect((await made.send("POST", api(pid, "changes/diff"), { path: "hola.txt" })).status).toBe(400);

    const plan = dataOf<{ id: string; files: readonly { rel: string }[] }>(await made.get(api(pid, "undo")));
    expect(plan.files.map((file) => file.rel)).toEqual(["hola.txt"]);
    const asked = dataOf<{ status: string; promptId: string }>(await made.send("POST", api(pid, "undo"), { turnId: plan.id }));
    expect(asked.status).toBe("awaiting-consent");
    expect((await made.send("POST", `/app/api/prompts/${asked.promptId}/answer`, { value: "yes" })).status).toBe(200);
    const report = await events.next((frame) => frame.e.type === "info" && JSON.stringify(frame.e).includes("Restaurados"));
    expect(JSON.stringify(report.e)).toContain("Restaurados: 1");
    expect(dataOf<readonly unknown[]>(await made.get(api(pid, "changes")))).toEqual([]);
    expect((await made.send("POST", api(pid, "changes/diff"), { index })).status).toBe(400);
  });
});

describe("read-backs stay redacted (§11 S6 security)", () => {
  // The thought text itself is redacted by the service (tests/service-session-tools.test.ts, "one thought per
  // model step"); the mock upstream answers whole JSON bodies, whose reasoning the gateway does not stream.
  it("/thoughts (none: null, n checked), /history and the context, security, loops, stats and grants answers", async () => {
    const made = await rig();
    const pid = await made.openTrusted("proyectos/app", ENV);
    // S6-R1-12: none yet is an answer, not a missing resource (no console error in the browser).
    const none = await made.get(api(pid, "thoughts"));
    expect(none.status).toBe(200);
    expect(dataOf<unknown>(none)).toEqual({ thought: null, total: 0 });
    expect(dataOf<unknown>(await made.get(api(pid, "thoughts?n=3")))).toEqual({ thought: null, total: 0 });
    const events = await live(made, pid);
    await input(made, pid, `recuerda ${SECRET}`);
    await events.next(turnEnd);
    expect((await made.get(api(pid, "thoughts?n=0"))).status).toBe(400);
    const history = dataOf<readonly string[]>(await made.get(api(pid, "history")));
    expect(history.some((entry) => entry.startsWith("recuerda "))).toBe(true);
    expect(dataOf<{ usedTokens: number; compactable: boolean }>(await made.get(api(pid, "context")))).toMatchObject({ compactable: true });
    expect(dataOf<unknown>(await made.get(api(pid, "security")))).toEqual({ kind: "host" });
    expect(dataOf<{ detectors: readonly string[] }>(await made.get(api(pid, "loops"))).detectors).toHaveLength(5);
    expect(dataOf<{ turns: number }>(await made.get(api(pid, "stats"))).turns).toBe(1);
    expect(dataOf<readonly string[]>(await made.get(api(pid, "grants")))).toEqual([]);
    expect(dataOf<unknown>(await deleteWithBody(made, api(pid, "grants"), { command: "npm test" }))).toEqual({ revoked: false });
    expect(made.recorded.join("\n")).not.toContain(SECRET);
  });
});


describe("files after resuming",()=>{
  it("reads only a current, safe file from this conversation, without fabricating a historical diff",async()=>{
    const made=await rig({reply:WRITE});
    const pid=await made.openTrusted("proyectos/app",ENV);
    const file=join(made.home,"proyectos/app/hola.txt");
    await made.send("PUT",api(pid,"mode"),{mode:"auto-edit"});
    const events=await live(made,pid);
    await input(made,pid,"Crea hola.txt");
    await events.next(turnEnd);
    const first=(await state(made,pid)).session.id;
    expect((await state(made,pid)).transcript.some(e=>e.kind==="user")).toBe(true);
    const reopen=async()=>{
      await made.send("POST",api(pid,"new"));
      await made.send("POST",api(pid,"resume"),{sessionId:first});
    };
    await reopen();
    const [row]=dataOf<Array<{index:number;current:string;path:string}>>(await made.get(api(pid,"changes")));
    expect(row?.path).toBe("hola.txt");
    const address=api(pid,"changes/diff");
    const args={index:row?.index,current:row?.current};
    expect((await made.send("POST",address,{index:args.index})).status).toBe(400);
    expect((await made.send("POST",address,{...args,path:"hola.txt"})).status).toBe(400);
    expect((await made.send("POST",address,{...args,current:"A".repeat(43)})).status).toBe(400);
    await writeFile(file,"Editado hoy");
    expect(dataOf(await made.send("POST",address,args))).toEqual({current:true,text:"Editado hoy"});
    for(const text of ["token=private1234",SECRET,"x".repeat(162000),"a\0b"]){
      await writeFile(file,text);
      expect((await made.send("POST",address,args)).status).toBe(400);
    }
    await rm(file);
    expect((await made.send("POST",address,args)).status).toBe(400);
    const outside=join(made.home,"outside.txt");
    await writeFile(outside,"outside");
    await link(outside,file);
    expect((await made.send("POST",address,args)).status).toBe(400);
    await rm(file);
    if(process.platform!=="win32"){
      await symlink(outside,file);
      expect((await made.send("POST",address,args)).status).toBe(400);
      await rm(file);
    }
    await writeFile(file,"This file is safe again");
    await made.send("POST",api(pid,"new"));
    expect((await made.send("POST",address,args)).status).toBe(400);
    expect(made.recorded.join("")).not.toContain(SECRET);
  });
});
