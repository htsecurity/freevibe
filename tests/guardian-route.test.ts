import { EventEmitter } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { account } from "../src/direct/client.js";
import { reviewSnapshot } from "../src/guardian/reviewer.js";
import type { ParallelReport } from "../src/guardian/protocol.js";
import { GUARDIAN_ROUTES } from "../src/web/routes/guardian.js";
import type { RouteContext } from "../src/web/routes/types.js";

// Exercise the production handler with real local reads. No installed CLI can be invoked.
vi.mock("../src/direct/client.js", () => ({account: vi.fn(async () => "ready")}));
vi.mock("../src/guardian/reviewer.js", () => ({
  reviewerPath: vi.fn(async () => "/test-only/stand-in"),
  reviewSnapshot: vi.fn(async () => "ok"),
}));

interface Reply { id: string; ticket: string; text: string; reviewers: string[]; parallel?: ParallelReport; revision: number }

describe("Guardian consent and project lifetime", () => {
  let folder: string;
  let endProject: () => void;
  let ended: Promise<void>;
  let enabled: boolean;
  let id: string;
  const redact = (text: string): string => text.replaceAll("private-marker", "[redacted]");
  const project = { get root() { return folder; }, session: { redact }, ended: () => ended };
  let connected = true;
  const services = { auth: { hasLiveSession: (key:string) => connected && key === "owner" }, hub: { live: () => project }, redact, features: async () => ({ webShell: enabled }) };

  async function request(body: unknown, key = "owner"): Promise<Reply> {
    const route = GUARDIAN_ROUTES[0];
    if (!route) throw new Error("Missing Guardian route");
    let payload = "";
    const res = Object.assign(new EventEmitter(), {
      writeHead: (status: number) => expect(status).toBe(200),
      end: (data: string) => { payload = data; },
    });
    const ctx = { params: ["test-project"], body, session: { key }, services, res } as unknown as RouteContext;
    await route.handle(ctx);
    return (JSON.parse(payload) as { data: Reply }).data;
  }
  const preview = (reviewer = "codex") => request({ action: "preview", id, lang: "es", reviewer, goal: "Keep private-marker" });
  const send = (ticket: string, key?: string) => request({ action: "send", id, ticket, confirm: true }, key);

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    vi.clearAllMocks();
    vi.mocked(account).mockReset().mockResolvedValue("ready");
    enabled = true;
    connected = true;
    ended = new Promise<void>(resolve => { endProject = resolve; });
    folder = await mkdtemp(join(tmpdir(), "fv-consent-"));
    await writeFile(join(folder, "cart.json"), '{"fee":0}');
    id = (await request({ action: "start" })).id;
    await writeFile(join(folder, "cart.json"), '{"fee":4.99}');
  });

  afterEach(async () => {
    endProject();
    await Promise.resolve();
    vi.useRealTimers();
    await rm(folder, { force: true, recursive: true });
  });

  const plan = { writer: "codex", reviewer: "claude", confirm: true, lang: "es", limit: 3 };
  const action = (action: string) => request({action, id});
  async function pair(): Promise<void> {
    const start = await request({action:"start",parallel:plan});
    id = start.id;
    expect(start.parallel).toMatchObject({reviewer:"claude",limit:3,used:0,phase:"waiting"});
  }

  it("lists only this project's worktrees on request without relying on paid tools or opening a project",async()=>{
    enabled=false;
    expect(await request({action:"folders"})).toEqual({folders:[],partial:false});
    await expect(request({action:"folders",root:folder})).rejects.toMatchObject({status:400});
    await expect(request({action:"folders"},"other")).rejects.toMatchObject({status:409});
    expect(reviewSnapshot).not.toHaveBeenCalled();
  });

  it("requires distinct agents, a valid allowance, consent and the project owner", async () => {
    expect((await request({action:"options"})).reviewers).toEqual(["codex","claude"]);
    for (const invalid of [{planOnly:"false"},{limit:0},{limit:4},{limit:15},{reviewer:"copilot"},{confirm:false},{reviewer:"codex"},{goal:"x".repeat(361)}]) {
      await expect(request({action:"start",parallel:{...plan,...invalid}})).rejects.toMatchObject({status:400});
    }
    await expect(request({action:"start",parallel:plan},"other")).rejects.toMatchObject({status:409});
    enabled=false;
    await expect(pair()).rejects.toMatchObject({status:409});
    expect(reviewSnapshot).not.toHaveBeenCalled();
    enabled=true;
    await pair();
    await expect(request({action:"pulse",id},"other")).rejects.toMatchObject({status:409});
    await expect(request({action:"resume",id,confirm:false})).rejects.toMatchObject({status:400});
    await expect(preview()).rejects.toMatchObject({status:409});
    expect(reviewSnapshot).not.toHaveBeenCalled();
  });

  it("requires a verified account by default and counts no review for an authentication failure", async () => {
    await request({action:"options"});
    expect(account).not.toHaveBeenCalled();
    for (const status of ["unknown","api","signed-out","missing","disabled"] as const) {
      vi.mocked(account).mockResolvedValueOnce(status);
      await expect(pair()).rejects.toMatchObject({status:409});
      expect(account).toHaveBeenLastCalledWith("claude",folder);
    }
    expect((await action("scan")).parallel).toBeUndefined();
    await pair();
    await writeFile(join(folder,"cart.json"), '{"fee":9}');
    await action("scan");
    vi.setSystemTime(Date.now()+4_000);
    vi.mocked(account).mockResolvedValueOnce("api");
    expect((await action("scan")).parallel).toMatchObject({phase:"failed",blocked:"account",used:0});
    expect(reviewSnapshot).not.toHaveBeenCalled();
    await request({action:"resume",id,confirm:true});
    await action("scan");
    vi.setSystemTime(Date.now()+4_000);
    expect((await action("scan")).parallel).toMatchObject({used:1});
    expect(reviewSnapshot).toHaveBeenCalledOnce();
  });

  it("only keeps the CLI's own billing when explicitly selected", async () => {
    vi.mocked(account).mockResolvedValue("api");
    const start=await request({action:"start",parallel:{...plan,planOnly:false}});
    expect(start.parallel).toMatchObject({phase:"waiting",used:0});
    expect(account).not.toHaveBeenCalled();
    expect(reviewSnapshot).not.toHaveBeenCalled();
  });

  it("returns live local changes during review and cancels in-flight work on pause", async () => {
    let finish!: (s:string) => void;
    vi.mocked(reviewSnapshot).mockImplementationOnce(()=>new Promise<string>(resolve=>{finish=resolve;}));
    await pair();
    await writeFile(join(folder,"cart.json"), '{"fee":9}');
    expect((await action("scan")).parallel?.phase).toBe("queued");
    vi.setSystemTime(Date.now()+4_000);
    const started=await action("scan");
    expect(started.parallel).toMatchObject({phase:"reviewing",used:1});
    expect(reviewSnapshot).toHaveBeenCalledExactlyOnceWith("claude",folder,expect.stringContaining('{"fee":9}'),expect.any(AbortSignal));
    await writeFile(join(folder,"cart.json"), '{"fee":10}');
    const newer=await action("scan");
    expect(newer.revision).toBeGreaterThan(started.revision);
    expect(newer.parallel).toMatchObject({reviewing:started.revision,queued:newer.revision});
    expect((await action("pause")).parallel?.phase).toBe("paused");
    expect(vi.mocked(reviewSnapshot).mock.calls[0]?.[3]?.aborted).toBe(true);
    finish("late");
    expect((await action("pulse")).parallel?.result).toBeUndefined();
    await request({action:"resume",id,confirm:true});
    await action("scan");
    vi.setSystemTime(Date.now()+12_000);
    await action("scan");
    expect(vi.mocked(reviewSnapshot)).toHaveBeenCalledTimes(2);
    expect((await action("pulse")).parallel?.result).toMatchObject({revision:newer.revision,number:2,text:"ok"});
  });

  it("rechecks permissions before dispatch and does not send if the session has ended", async () => {
    await pair();
    await writeFile(join(folder,"cart.json"), '{"fee":11}');
    await action("scan");
    vi.setSystemTime(Date.now()+6_000);
    enabled=false;
    expect((await action("scan")).parallel?.phase).toBe("failed");
    enabled=true;
    await request({action:"resume",id,confirm:true});
    await action("scan");
    vi.setSystemTime(Date.now()+6_000);
    connected=false;
    expect((await action("scan")).parallel?.phase).toBe("paused");
    expect(reviewSnapshot).not.toHaveBeenCalled();
  });

  it("expires exactly at two minutes, with no paid subprocess", async () => {
    const old = await preview();
    vi.advanceTimersByTime(120_000);
    await expect(send(old.ticket)).rejects.toMatchObject({ status: 409 });
    expect(reviewSnapshot).not.toHaveBeenCalled();
    const next = await preview("claude");
    vi.advanceTimersByTime(119_999);
    await expect(send(next.ticket)).resolves.toMatchObject({ text: "ok" });
    expect(reviewSnapshot).toHaveBeenCalledExactlyOnceWith("claude", folder, next.text, expect.any(AbortSignal));
  });

  it("checks a manual plan at send, never for a preview, and consumes a blocked ticket", async () => {
    const packet=await preview("claude");
    expect(account).not.toHaveBeenCalled();
    vi.mocked(account).mockResolvedValue("api");
    await expect(send(packet.ticket)).rejects.toMatchObject({status:409});
    expect(account).toHaveBeenCalledExactlyOnceWith("claude",folder);
    await expect(request({action:"send",id,ticket:packet.ticket,confirm:true,planOnly:false})).rejects.toThrow();
    expect(reviewSnapshot).not.toHaveBeenCalled();
    const second=await preview("claude");
    await expect(request({action:"send",id,ticket:second.ticket,confirm:true,planOnly:"false"})).rejects.toMatchObject({status:400});
    await request({action:"send",id,ticket:second.ticket,confirm:true,planOnly:false});
    expect(reviewSnapshot).toHaveBeenCalledExactlyOnceWith("claude",folder,second.text,expect.any(AbortSignal));
    expect(account).toHaveBeenCalledOnce();
    await expect(send((await preview("claude")).ticket)).rejects.toThrow();
    expect(reviewSnapshot).toHaveBeenCalledOnce();
  });

  it("rejects manual send when the session ends during verification", async () => {
    const packet=await preview();
    vi.mocked(account).mockImplementationOnce(async()=>{connected=false;return "ready";});
    await expect(send(packet.ticket)).rejects.toMatchObject({status:409});
    expect(reviewSnapshot).not.toHaveBeenCalled();
  });

  it("binds the approval to the owner, the latest exact preview and the selected tool", async () => {
    const first = await preview("claude");
    const latest = await preview();
    expect(latest.text).toContain("[redacted]");
    expect(latest.text).not.toContain("private-marker");
    await expect(send(first.ticket)).rejects.toMatchObject({ status: 409 });
    await expect(send(latest.ticket, "other")).rejects.toMatchObject({ status: 409 });
    await expect(request({ action: "send", id, ticket: latest.ticket, confirm: false })).rejects.toMatchObject({ status: 400 });
    await expect(request({ action: "send", id, ticket: latest.ticket, confirm: true, reviewer: "claude" })).rejects.toMatchObject({ status: 400 });
    expect(reviewSnapshot).not.toHaveBeenCalled();
    await send(latest.ticket);
    await expect(send(latest.ticket)).rejects.toMatchObject({ status: 409 });
    expect(reviewSnapshot).toHaveBeenCalledExactlyOnceWith("codex", folder, latest.text, expect.any(AbortSignal));
  });

  it("switching to copy cancels an older direct send and disabling web commands prevents a new one", async () => {
    const paid = await preview();
    const copy = await preview("copy");
    await expect(send(paid.ticket)).rejects.toMatchObject({ status: 409 });
    await expect(send(copy.ticket)).rejects.toMatchObject({ status: 409 });
    const next = await preview();
    enabled = false;
    await expect(send(next.ticket)).rejects.toMatchObject({ status: 409 });
    enabled = true;
    await expect(send(next.ticket)).rejects.toMatchObject({ status: 409 });
    expect(reviewSnapshot).not.toHaveBeenCalled();
  });

  it("stopping, idling and closing the project invalidate approval and release the watch", async () => {
    const open = await preview();
    await request({ action: "stop", id });
    await expect(send(open.ticket)).rejects.toMatchObject({ status: 409 });
    id = (await request({ action: "start" })).id;
    vi.advanceTimersByTime(15 * 60_000);
    await expect(request({ action: "scan", id })).rejects.toMatchObject({ status: 409 });
    id = (await request({ action: "start" })).id;
    await writeFile(join(folder, "cart.json"), '{"fee":7}');
    const last = await preview();
    endProject();
    await Promise.resolve();
    await expect(send(last.ticket)).rejects.toMatchObject({ status: 409 });
    expect(reviewSnapshot).not.toHaveBeenCalled();
  });
});
