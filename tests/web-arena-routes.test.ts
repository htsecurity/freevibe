/**
 * The arena routes over HTTP (design "Web"), on the real engine with two offline mock providers (alpha
 * free, beta $0.01 per answer; tests/helpers/arena-fixtures.ts) and the app plane of tests/helpers/web-api.ts:
 * the route table, the strict bodies, the paid-run confirmation, the event stream (snapshot first, live
 * cost, the result last), stop, vote and history, diffs, trust and the check-command gate, and the
 * preview server whose origin becomes the shell's `frame-src`. Nothing reaches a real provider.
 */
import { readFile } from "node:fs/promises";
import { join, sep } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as client from "../src/direct/client.js";
import * as clientModels from "../src/direct/project-models.js";
import { PLANE_ROUTES } from "../src/web/plane.js";
import { ARENA_ROUTES } from "../src/web/routes/arena.js";
import { arenaStartBodySchema, arenaVoteBodySchema } from "../src/web/arena/schemas.js";
import type { ArenaDiffsWire, ArenaEventWire, ArenaHistoryWire, ArenaModelsWire, ArenaRunWire } from "../src/web/protocol-arena.js";
import type { WireFrame } from "../src/web/protocol.js";
import { SHELL_CSP, shellCsp } from "../src/web/static.js";
import { ALPHA, arenaRig, BETA, LIVE, liveModel, scripted, type ArenaRig } from "./helpers/arena-fixtures.js";
import type { LiveModelInfo } from "../src/providers/live-catalog.js";
import { updateAppState } from "../src/app/app-state.js";
import { registerLiveModelPrice } from "../src/agent/orchestrator/pricing.js";
import { jsonOf, rawRequest, type RawResponse } from "./helpers/raw-http.js";
import { writeRunRecord } from "../src/arena/store.js";
import type { LaneState } from "../src/arena/types.js";
import { apiRig, type ApiRig } from "./helpers/web-api.js";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const close of cleanup.splice(0).reverse()) await close();
});

interface Rig {
  readonly arena: ArenaRig;
  readonly api: ApiRig;
}

const PAGE = { tool: "write_file", args: { path: "index.html", content: "<h1>beta</h1>\n" } } as const;

async function rig(options: { readonly webShell?: boolean; readonly files?: Readonly<Record<string, string>>; readonly live?: () => readonly LiveModelInfo[] } = {}): Promise<Rig> {
  const arena = await arenaRig(options.files ?? {});
  cleanup.push(arena.close);
  const api = await apiRig({
    plane: {
      arena: { gateway: async () => arena.gateway, discover: async () => options.live?.() ?? LIVE, throttleMs: 10 },
      ...(options.webShell === false ? { features: () => Promise.resolve({ nativePicker: false, sandboxEngine: "none", webShell: false }) } : {}),
    },
  });
  cleanup.push(api.close);
  return { arena, api };
}

const data = <T>(response: RawResponse): T => jsonOf(response).data as T;
const errorOf = (response: RawResponse): { code: string; fields?: string[]; detail?: Record<string, unknown> } =>
  jsonOf(response).error as { code: string; fields?: string[]; detail?: Record<string, unknown> };
const eventOf = (frame: WireFrame): ArenaEventWire => frame.e as unknown as ArenaEventWire;

async function startRun(r: Rig, body: Record<string, unknown>): Promise<string> {
  const response = await r.api.send("POST", "/app/api/arena/runs", body);
  if (response.status !== 200) throw new Error(`start ${response.status}: ${response.text}`);
  return data<{ runId: string }>(response).runId;
}

async function finished(r: Rig, runId: string): Promise<ArenaRunWire> {
  const stream = r.api.stream(`/app/api/arena/runs/${runId}/events`);
  const done = await stream.next((frame) => frame.e.type === "arena-done" || (frame.e.type === "snapshot" && eventOf(frame).type === "snapshot" && (frame.e as unknown as { run: ArenaRunWire }).run.result !== undefined), 20_000);
  stream.close();
  const event = eventOf(done);
  if (event.type !== "arena-done" && event.type !== "snapshot") throw new Error("unexpected frame");
  return event.run;
}

describe("arena route table and bodies", () => {
  it("every arena route is a session route of the plane, under /app/api/arena", () => {
    expect(ARENA_ROUTES.length).toBe(11);
    for (const route of ARENA_ROUTES) {
      expect(PLANE_ROUTES).toContain(route);
      expect(route.access).toBe("session");
      expect(typeof route.path === "string" ? route.path : route.path.source.replace(/\\/gu, "")).toContain("/app/api/arena");
    }
    const table = ARENA_ROUTES.map((route) => `${route.method} ${String(route.path)}`);
    expect(table).toContain("GET /app/api/arena/models");
    expect(table).toContain("POST /app/api/arena/account-models");
    expect(table).toContain("POST /app/api/arena/runs");
    expect(table).toContain("POST /app/api/arena/preview");
  });

  it("run paths take only a well-formed run id and a lane number", () => {
    const events = ARENA_ROUTES.find((route) => route.method === "GET" && String(route.path).includes("events"))?.path;
    const diffs = ARENA_ROUTES.find((route) => String(route.path).includes("diffs"))?.path;
    if (!(events instanceof RegExp) || !(diffs instanceof RegExp)) throw new Error("missing pattern routes");
    expect(events.exec("/app/api/arena/runs/20261210-153000-a1b2c3/events")?.[1]).toBe("20261210-153000-a1b2c3");
    for (const bad of ["/app/api/arena/runs/../events", "/app/api/arena/runs/20261210-153000-A1B2C3/events", "/app/api/arena/runs/20261210-153000-a1b2c3/x/events"]) {
      expect(events.test(bad), bad).toBe(false);
    }
    expect(diffs.exec("/app/api/arena/runs/20261210-153000-a1b2c3/lanes/2/diffs")?.slice(1)).toEqual(["20261210-153000-a1b2c3", "2"]);
    expect(diffs.test("/app/api/arena/runs/20261210-153000-a1b2c3/lanes/0/diffs")).toBe(false);
    expect(diffs.test("/app/api/arena/runs/20261210-153000-a1b2c3/lanes/12/diffs")).toBe(false);
  });

  it("the start body is strict: 2 to 6 distinct models, no folder path, no extra commands, no per-lane cap", () => {
    const ok = { task: "Build a page.", models: [ALPHA, BETA] };
    expect(arenaStartBodySchema.safeParse(ok).success).toBe(true);
    expect(arenaStartBodySchema.safeParse({ ...ok, caps: { maxCostUsd: 0.5, maxRequests: 10, minutes: 2 }, check: "npm test", pid: "0123456789abcdef", confirmPaid: true }).success).toBe(true);
    const refused: Record<string, unknown>[] = [
      { ...ok, models: [ALPHA] },
      { ...ok, models: [ALPHA, ALPHA] },
      { ...ok, models: ["a/1", "a/2", "a/3", "a/4", "a/5", "a/6", "a/7"] },
      { ...ok, projectRoot: "/etc" },
      { ...ok, allowCommands: ["rm -rf /"] },
      { ...ok, caps: { maxCostPerLaneUsd: 1 } },
      { ...ok, caps: { maxCostUsd: -1 } },
      { ...ok, confirmPaid: false },
      { ...ok, confirmAccount: false },
      { ...ok, paidRates: [{ model: BETA, inputPer1M: -1, outputPer1M: 10 }] },
      { ...ok, task: "   " },
      { ...ok, task: "hi‮there" },
      { ...ok, pid: "../x" },
      { ...ok, models: [ALPHA, "no slash"] },
    ];
    for (const body of refused) expect(arenaStartBodySchema.safeParse(body).success, JSON.stringify(body)).toBe(false);
    expect(arenaVoteBodySchema.safeParse({ lane: 1 }).success).toBe(true);
    expect(arenaVoteBodySchema.safeParse({ lane: 0 }).success).toBe(false);
    expect(arenaVoteBodySchema.safeParse({ lane: 1, extra: true }).success).toBe(false);
  });
});

describe("arena routes over HTTP", () => {
  it("lists the models a run can pin with their prices, free first, and the default pick", async () => {
    const r = await rig();
    const response = await r.api.get("/app/api/arena/models");
    expect(response.status).toBe(200);
    const wire = data<ArenaModelsWire>(response);
    expect(wire.models.map((model) => model.ref)).toEqual([ALPHA, BETA]);
    expect(wire.models[0]).toMatchObject({ free: true, inPer1M: 0, outPer1M: 0, provider: "alpha" });
    expect(wire.models[1]).toMatchObject({ free: false, inPer1M: 1000, outPer1M: 1000 });
    expect(wire.defaults).toEqual([ALPHA, BETA]);
    expect(wire).toMatchObject({ minLanes: 2, maxLanes: 6, checkAllowed: true, projects: [] });
  });

  it("fills the default pick to two lanes from the same ranking when only one provider is ready (unchanged since v0.5.0)", async () => {
    let live: readonly LiveModelInfo[] = [];
    const r = await rig({ live: () => live });
    const defaultsOf = async (): Promise<readonly string[]> => data<ArenaModelsWire>(await r.api.get("/app/api/arena/models")).defaults;
    // One cloud provider: its two best models, ties broken by the shown name.
    live = [liveModel("kilo/z-ref", { displayName: "Able", coding: 40 }), liveModel("kilo/a-ref", { displayName: "Zed", coding: 40 }), liveModel("kilo/weak", { coding: 10 })];
    expect(await defaultsOf()).toEqual(["kilo/z-ref", "kilo/a-ref"]);
    // A tool-capable local model ranks in this fill (the CLI's fill leaves local models out).
    live = [liveModel("kilo/a", { coding: 40 }), liveModel("kilo/b", { coding: 30 }), liveModel("ollama/loc", { keyState: "local", coding: 99 })];
    expect(await defaultsOf()).toEqual(["ollama/loc", "kilo/a"]);
    // The page shows each pick's price before starting, so its fill may take a paid model (the CLI's never does).
    live = [liveModel("openrouter/free-one", { coding: 20 }), liveModel("openrouter/paid-big", { isFree: false, coding: 90 })];
    expect(await defaultsOf()).toEqual(["openrouter/free-one", "openrouter/paid-big"]);
    // Only one model: one default (the page asks for a second).
    live = [liveModel("kilo/only")];
    expect(await defaultsOf()).toEqual(["kilo/only"]);
  });

  it("a paid run needs the owner's yes: 409 with the worst case and nothing spent, then it runs", async () => {
    const r = await rig();
    r.arena.beta.setHandler(scripted([PAGE, { text: "Done." }]));
    const body = { task: "Build a page.", models: [ALPHA, BETA], caps: { maxCostUsd: 0.5 } };
    const refused = await r.api.send("POST", "/app/api/arena/runs", body);
    expect(refused.status).toBe(409);
    expect(errorOf(refused)).toMatchObject({ code: "refused", detail: { needsConfirmation: true, worstCaseUsd: 0.25 } });
    expect(r.arena.alpha.requests.length + r.arena.beta.requests.length).toBe(0);
    const runId = await startRun(r, { ...body, confirmPaid: true });
    const run = await finished(r, runId);
    expect(run.result?.lanes.map((lane) => lane.status)).toEqual(["finished", "finished"]);
    expect(run.result?.lanes[1]?.files).toEqual([expect.objectContaining({ path: "index.html", change: "added", added: 1 })]);
    expect(run.result?.lanes[1]?.preview).toBe("index.html");
    expect(run.result?.lanes[1]?.costUsd).toBeCloseTo(0.02, 6);
    // The copy is shown, never the raw absolute path of a folder in the home (copies sit in a temp folder here).
    expect(run.lanes[0]?.copyPath).toContain(runId);
  });

  it("an unknown model is refused as unknown before any price is asked about, with an audit line", async () => {
    const r = await rig();
    const refused = await r.api.send("POST", "/app/api/arena/runs", { task: "Build a page.", models: [BETA, "nowhere/ghost"] });
    expect(refused.status).toBe(409);
    expect(errorOf(refused)).toMatchObject({ code: "refused", detail: { reason: "unknown-model", models: "nowhere/ghost" } });
    expect(errorOf(refused).detail?.needsConfirmation).toBeUndefined();
    expect(r.arena.alpha.requests.length + r.arena.beta.requests.length).toBe(0);
    const audit = await readFile(join(r.api.base, "audit.jsonl"), "utf8");
    expect(audit).toContain("\"arena.start.refused\"");
    expect(audit).toContain("unknown-model");
  });

  it("a router is refused with its reason: the check sees every listed model, not only those that can race (0.5.2)", async () => {
    const r = await rig({ live: () => [...LIVE, liveModel("alpha/auto", { eligible: false, ineligible: "route" })] });
    const refused = await r.api.send("POST", "/app/api/arena/runs", { task: "Build a page.", models: [ALPHA, "alpha/auto"] });
    expect(refused.status).toBe(409);
    const error = jsonOf(refused).error as { detail?: Record<string, unknown>; message?: { en: string; es: string } };
    expect(error.detail).toMatchObject({ reason: "unknown-model", models: "alpha/auto" });
    expect(error.message?.en).toBe("Not available for the arena: alpha/auto is a router: it picks another model on each request, so pick a fixed model.");
    // The picker still lists only the models that can race.
    const models = await r.api.get("/app/api/arena/models");
    expect(models.status).toBe(200);
    expect(JSON.stringify(jsonOf(models))).not.toContain("alpha/auto");
  });

  it("free models start without a confirmation; the stream sends a snapshot first, then live cost, then the result", async () => {
    const r = await rig();
    r.arena.alpha.setHandler(scripted([PAGE, { text: "Done." }], 60));
    const other = "alpha/alpha-mini";
    const live = [...LIVE, { ...LIVE[0], ref: other, modelId: "alpha-mini", displayName: "alpha-mini" }] as typeof LIVE;
    // The engine prices from the registered live prices (the real discovery fills them; this test injects it).
    registerLiveModelPrice(other, { inputPer1M: 0, outputPer1M: 0, isFree: true, quality: 3, speed: 3, supportsEffort: false });
    const own = await arenaFree(r, live);
    const runId = await startRun(own, { task: "Build a page.", models: [ALPHA, other] });
    const stream = own.api.stream(`/app/api/arena/runs/${runId}/events`);
    const first = await stream.next(() => true);
    expect(first.e.type).toBe("snapshot");
    const update = await stream.next((frame) => frame.e.type === "lane-update" && (frame.e as unknown as { lane: { requests: number } }).lane.requests > 0);
    expect(eventOf(update)).toMatchObject({ type: "lane-update", totalCostUsd: 0 });
    const done = await stream.next((frame) => frame.e.type === "arena-done", 20_000);
    const kinds = stream.frames.map((frame) => frame.e.type);
    expect(kinds.indexOf("arena-done")).toBe(kinds.length - 1);
    expect(kinds.filter((kind) => kind === "lane-done").length).toBe(2);
    const run = eventOf(done);
    expect(run.type === "arena-done" && run.run.live).toBe(false);
    stream.close();
  });

  it("refuses a second run while one is going, and stop ends it with every lane stopped", async () => {
    const r = await rig();
    r.arena.beta.setHandler(scripted([PAGE, PAGE, PAGE, { text: "Done." }], 400));
    r.arena.alpha.setHandler(scripted([PAGE, PAGE, PAGE, { text: "Done." }], 400));
    const body = { task: "Build a page.", models: [ALPHA, BETA], confirmPaid: true };
    const runId = await startRun(r, body);
    const again = await r.api.send("POST", "/app/api/arena/runs", body);
    expect(again.status).toBe(409);
    expect(errorOf(again).code).toBe("busy");
    // The busy answer names the run that is going, so the page can link to it; history marks it live.
    expect(errorOf(again).detail).toEqual({ runId });
    const during = data<ArenaHistoryWire>(await r.api.get("/app/api/arena/runs"));
    expect(during.runs[0]).toMatchObject({ runId, done: false, live: true });
    const early = await r.api.send("POST", `/app/api/arena/runs/${runId}/vote`, { lane: 1 });
    expect(early.status).toBe(409);
    expect((await r.api.send("POST", `/app/api/arena/runs/${runId}/stop`, {})).status).toBe(200);
    const run = await finished(r, runId);
    expect(run.result?.stoppedBy).toBe("user");
    expect(run.result?.lanes.every((lane) => lane.status === "stopped" || lane.status === "finished")).toBe(true);
    expect((await r.api.send("POST", `/app/api/arena/runs/${runId}/stop`, {})).status).toBe(409);
  });

  it("vote, history with the leaderboard, a run read back, and a lane's diff", async () => {
    const r = await rig();
    r.arena.beta.setHandler(scripted([PAGE, { text: "Done." }]));
    const runId = await startRun(r, { task: "Build a page.", models: [ALPHA, BETA], confirmPaid: true });
    await finished(r, runId);
    expect((await r.api.send("POST", `/app/api/arena/runs/${runId}/vote`, { lane: 9 })).status).toBe(400);
    const voted = await r.api.send("POST", `/app/api/arena/runs/${runId}/vote`, { lane: 2 });
    expect(voted.status).toBe(200);
    expect(data<{ lane: number }>(voted).lane).toBe(2);
    const history = data<ArenaHistoryWire>(await r.api.get("/app/api/arena/runs"));
    expect(history.runs[0]).toMatchObject({ runId, done: true, winner: BETA });
    expect(history.leaderboard[0]).toMatchObject({ model: BETA, wins: 1, runs: 1, finishRate: 1 });
    const run = data<ArenaRunWire>(await r.api.get(`/app/api/arena/runs/${runId}`));
    expect(run).toMatchObject({ runId, live: false, vote: { lane: 2 } });
    const diffs = data<ArenaDiffsWire>(await r.api.get(`/app/api/arena/runs/${runId}/lanes/2/diffs`));
    expect(diffs.files[0]).toMatchObject({ path: "index.html", added: 1, isNewFile: true });
    expect(diffs.files[0]?.lines.some((line) => line.kind === "add" && line.text === "<h1>beta</h1>")).toBe(true);
    expect((await r.api.get("/app/api/arena/runs/20991231-000000-abcdef")).status).toBe(404);
  });

  it("a run with no result that is not live here (a terminal run, an interrupted one) reads back as unfinished, never live", async () => {
    const r = await rig();
    const runId = "20261210-120000-abcdef";
    const lane = { lane: 1, model: ALPHA, provider: "alpha", status: "running", costUsd: 0, promptTokens: 0, completionTokens: 0, requests: 1, elapsedMs: 5, activity: { kind: "thinking" }, servedBy: [], mismatch: false, copyPath: join(r.arena.copiesRoot, runId, "1-alpha-coder") };
    await writeRunRecord({
      v: 1, runId, createdAt: Date.now(), copiesDir: join(r.arena.copiesRoot, runId), lanes: [lane as LaneState],
      spec: { task: "Orphan.", models: [ALPHA], caps: { maxCostUsd: 1, maxCostPerLaneUsd: 1, maxRequests: 40, minutes: 10, checkSeconds: 120 } },
    });
    const run = data<ArenaRunWire>(await r.api.get(`/app/api/arena/runs/${runId}`));
    expect(run).toMatchObject({ runId, live: false, lanes: [{ lane: 1, status: "running" }] });
    expect(run.result).toBeUndefined();
    const history = data<ArenaHistoryWire>(await r.api.get("/app/api/arena/runs"));
    expect(history.runs[0]).toMatchObject({ runId, done: false });
    expect(history.runs[0]?.live).toBeUndefined();
  });

  it("a project must be trusted; a trusted one is copied into every lane and left untouched", async () => {
    const r = await rig();
    r.arena.beta.setHandler(scripted([{ tool: "write_file", args: { path: "notes.md", content: "# notes\n" } }, { text: "Done." }]));
    const formerPid = await r.api.openTrusted("former", { "readme.md": "# former\n" });
    await updateAppState((state) => ({ ...state, trustedFolders: Object.fromEntries(Object.entries(state.trustedFolders).filter(([folder]) => !folder.endsWith(`${sep}former`))) }));
    const refused = await r.api.send("POST", "/app/api/arena/runs", { task: "Edit.", models: [ALPHA, BETA], pid: formerPid, confirmPaid: true });
    expect(refused.status).toBe(409);
    expect(r.arena.alpha.requests.length + r.arena.beta.requests.length).toBe(0);
    const trustedPid = await r.api.openTrusted("trusted-site", { "readme.md": "# site\n" });
    const runId = await startRun(r, { task: "Edit.", models: [ALPHA, BETA], pid: trustedPid, confirmPaid: true });
    const run = await finished(r, runId);
    expect(run.project).toBe("trusted-site");
    expect(run.result?.lanes[1]?.files).toEqual([expect.objectContaining({ path: "notes.md", change: "added" })]);
    expect(await readFile(join(r.api.home, "trusted-site", "readme.md"), "utf8")).toBe("# site\n");
    await expect(readFile(join(r.api.home, "trusted-site", "notes.md"), "utf8")).rejects.toThrow();
    const missing = await r.api.send("POST", "/app/api/arena/runs", { task: "Edit.", models: [ALPHA, BETA], pid: "0123456789abcdef" });
    expect(missing.status).toBe(404);
  });

  it("a check command is refused and audited while browser commands are off", async () => {
    const r = await rig({ webShell: false });
    const response = await r.api.send("POST", "/app/api/arena/runs", { task: "Build.", models: [ALPHA, BETA], check: "npm test", confirmPaid: true });
    expect(response.status).toBe(403);
    expect(r.arena.alpha.requests.length + r.arena.beta.requests.length).toBe(0);
    await r.api.plane.plane.flush();
    const audit = await readFile(join(r.api.base, "audit.jsonl"), "utf8");
    expect(audit).toContain("\"arena.start.refused\"");
    expect(audit).toContain("web-shell-off");
    expect(data<ArenaModelsWire>(await r.api.get("/app/api/arena/models")).checkAllowed).toBe(false);
  });

  it("a started run is audited with its models and check command", async () => {
    const r = await rig();
    const runId = await startRun(r, { task: "Build.", models: [ALPHA, BETA], check: "true", confirmPaid: true });
    const run = await finished(r, runId);
    expect(run.result?.lanes[0]?.check).toMatchObject({ command: "true", status: "passed" });
    await r.api.plane.plane.flush();
    const lines = (await readFile(join(r.api.base, "audit.jsonl"), "utf8")).trim().split("\n").map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(lines.find((line) => line["event"] === "arena.start")).toMatchObject({ models: `${ALPHA}, ${BETA}`, check: "true" });
  });
});

/** A rig whose live list is `live` (two free alpha models, so no confirmation is needed). */
async function arenaFree(r: Rig, live: typeof LIVE): Promise<Rig> {
  await r.api.close();
  cleanup.splice(cleanup.indexOf(r.api.close), 1);
  const api = await apiRig({ plane: { arena: { gateway: async () => r.arena.gateway, discover: async () => live, throttleMs: 10 } } });
  cleanup.push(api.close);
  return { arena: r.arena, api };
}

describe("the preview server and the shell's frame-src", () => {
  it("frames nothing but an exact IPv4 loopback origin with a port", () => {
    expect(shellCsp()).toBe(SHELL_CSP);
    expect(shellCsp("http://127.0.0.1:5173")).toBe(`${SHELL_CSP}; frame-src http://127.0.0.1:5173`);
    for (const bad of ["http://localhost:5173", "https://127.0.0.1:5173", "http://127.0.0.1:5173/x", "http://127.0.0.1:5173; script-src *", "http://127.0.0.1:0", "http://127.0.0.1", "*"]) {
      expect(shellCsp(bad), bad).toBe(SHELL_CSP);
    }
  });

  it("the shell's CSP is SC-7 verbatim until the preview server runs, then frames exactly its origin", async () => {
    const r = await rig();
    const shell = (): Promise<RawResponse> => rawRequest(r.api.plane.port, { path: "/" });
    const before = await shell();
    expect(before.headers["content-security-policy"]).toBe(SHELL_CSP);
    expect(before.text).not.toContain("fv-frame-origin");
    const started = await r.api.send("POST", "/app/api/arena/preview", {});
    expect(started.status).toBe(200);
    const origin = data<{ origin: string }>(started).origin;
    expect(origin).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/u);
    const after = await shell();
    expect(after.headers["content-security-policy"]).toBe(`${SHELL_CSP}; frame-src ${origin}`);
    expect(after.text).toContain(`<meta name="fv-frame-origin" content="${origin}">`);
    // The same server again: one preview port per process.
    expect(data<{ origin: string }>(await r.api.send("POST", "/app/api/arena/preview", {})).origin).toBe(origin);
  });

  it("a finished lane's page is served from the preview port with the sandbox CSP, through its capability URL", async () => {
    const r = await rig();
    r.arena.beta.setHandler(scripted([PAGE, { text: "Done." }]));
    const runId = await startRun(r, { task: "Build a page.", models: [ALPHA, BETA], confirmPaid: true });
    await finished(r, runId);
    const withoutPreview = data<ArenaRunWire>(await r.api.get(`/app/api/arena/runs/${runId}`));
    expect(withoutPreview.result?.lanes[1]?.previewUrl).toBeUndefined();
    const origin = data<{ origin: string }>(await r.api.send("POST", "/app/api/arena/preview", {})).origin;
    const run = data<ArenaRunWire>(await r.api.get(`/app/api/arena/runs/${runId}`));
    const url = run.result?.lanes[1]?.previewUrl ?? "";
    expect(url.startsWith(`${origin}/`)).toBe(true);
    expect(run.result?.lanes[0]?.previewUrl).toBeUndefined();
    const page = await fetch(url);
    expect(page.status).toBe(200);
    expect(await page.text()).toBe("<h1>beta</h1>\n");
    expect(page.headers.get("content-security-policy")).toMatch(/^sandbox allow-scripts; connect-src http:\/\/127\.0\.0\.1:\d+ http:\/\/localhost:\d+; form-action 'none'/u);
  });
});

describe("Arena managed account lanes", () => {
  const accountRefs = ["account/claude/claude-studio", "account/codex/gpt-studio"];
  const endpoint = "/app/api/arena/account-models";
  const runs = "/app/api/arena/runs";
  const body = { task: "Build a page.", models: accountRefs, caps: { maxCostUsd: 0 } };

  function installed() {
    const access = vi.spyOn(client, "account").mockResolvedValue("ready");
    const catalog = vi.spyOn(clientModels, "accountModels").mockImplementation(async (_project, who) =>
      [who === "claude" ? "claude-studio" : "gpt-studio", "default", "auto"].map(id =>
        ({ id, label: id, levels: [], speeds: [], recommended: false, auto: false })));
    const written = new Set<string>();
    const turn = vi.spyOn(client, "directTurn").mockImplementation(async (who, root, packet, _signal, enabled, _progress, native, model) => {
      if (!root || native !== undefined || !model || !await enabled() || !packet.includes("write_file")) return { access: "disabled" };
      const text = written.has(root) ? { answer: "Done." }
        : { tool: "write_file", args: { path: "index.html", content: `<h1>${who} ${model.id}</h1>\n` } };
      written.add(root);
      return { access: "ready", answer: { text: JSON.stringify(text), stats: { input: 20, output: 13, usd: 9 } } };
    });
    return { access, catalog, turn, written };
  }

  it("only lists the explicitly requested, signed-in clients and exact model IDs", async () => {
    const mock = installed();
    const r = await rig();
    const api = data<ArenaModelsWire>(await r.api.get("/app/api/arena/models"));
    expect(api.models.find(m => m.ref === BETA)?.premium).toBe(true);
    expect(mock.access).not.toHaveBeenCalled();
    const offered = data<Pick<ArenaModelsWire, "models">>(await r.api.send("POST", endpoint, {}));
    expect(offered.models.map(m => m.ref)).toEqual(accountRefs);
    expect(offered.models.map(m => m.account)).toEqual(["claude", "codex"]);
    expect(offered.models.every(m => !m.free)).toBe(true);
    mock.access.mockImplementation(async who => who === "claude" ? "api" : "missing");
    expect(data<Pick<ArenaModelsWire, "models">>(await r.api.send("POST", endpoint, {})).models).toEqual([]);
    expect(mock.turn).not.toHaveBeenCalled();
  });

  it("needs quota consent, pins both account models at a zero API budget, edits different copies and accepts a blind vote", async () => {
    const mock = installed();
    const r = await rig();
    const denied = await r.api.send("POST", runs, { ...body, confirmPaid: true });
    expect(denied.status).toBe(409);
    expect(errorOf(denied).detail).toMatchObject({ needsConfirmation: true, usesAccount: true, worstCaseUsd: 0 });
    expect(mock.turn).not.toHaveBeenCalled();
    const runId = await startRun(r, { ...body, confirmAccount: true });
    const run = await finished(r, runId);
    expect(run.result?.lanes.map(lane => lane.status)).toEqual(["finished", "finished"]);
    expect(mock.written.size).toBe(2);
    expect(new Set(mock.turn.mock.calls.map(args => args[7]?.id))).toEqual(new Set(["claude-studio", "gpt-studio"]));
    expect(run.result?.totalCostUsd).toBe(0);
    for (const [i, lane] of (run.result?.lanes ?? []).entries()) {
      expect(lane).toMatchObject({ preview: "index.html", costUsd: 0, requests: 2, mismatch: false, servedBy: [accountRefs[i]] });
    }
    expect(r.arena.alpha.requests.length + r.arena.beta.requests.length).toBe(0);
    expect((await r.api.send("POST", runs + "/" + runId + "/vote", { lane: 2 })).status).toBe(200);
  });

  it("mixed runs require two separate confirmations and charge only the API lane", async () => {
    const mock = installed();
    const r = await rig();
    r.arena.beta.setHandler(scripted([PAGE, { text: "Done." }]));
    const req = { ...body, models: [accountRefs[0], BETA], caps: { maxCostUsd: 0.6 } };
    for (const flags of [{}, { confirmPaid: true }, { confirmAccount: true }]) {
      const no = await r.api.send("POST", runs, { ...req, ...flags });
      expect(errorOf(no).detail).toMatchObject({ needsConfirmation: true, usesAccount: true, worstCaseUsd: 0.3 });
    }
    expect(mock.turn).not.toHaveBeenCalled();
    expect(r.arena.beta.requests).toHaveLength(0);
    const id = await startRun(r, { ...req, confirmAccount: true, confirmPaid: true });
    const result = (await finished(r, id)).result;
    expect(result?.lanes.map(v => v.status)).toEqual(["finished", "finished"]);
    expect(result?.totalCostUsd).toBeCloseTo(0.02, 6);
    expect(result?.lanes[0]?.costUsd).toBe(0);
  });

  it("stops a stale selection before any lane sends, even if the client now uses API billing", async () => {
    const mock = installed();
    const r = await rig();
    await r.api.send("POST", endpoint, {});
    for (const status of ["signed-out", "missing", "api", "unknown"] as const) {
      mock.access.mockResolvedValue(status);
      const rejected = await r.api.send("POST", runs, { ...body, confirmAccount: true, confirmPaid: true });
      expect(errorOf(rejected).detail?.reason).toBe("account-unavailable");
    }
    mock.access.mockResolvedValue("ready");
    mock.catalog.mockResolvedValue([]);
    const gone = await r.api.send("POST", runs, { ...body, confirmAccount: true });
    expect(errorOf(gone).detail?.reason).toBe("account-unavailable");
    expect(mock.turn).not.toHaveBeenCalled();
    expect(r.arena.alpha.requests.length + r.arena.beta.requests.length).toBe(0);
  });

  it("stops a paid model on a zero cap before even consulting the account", async () => {
    const mock = installed();
    const r = await rig();
    const denied = await r.api.send("POST", runs, { ...body, models: [accountRefs[0], BETA], confirmPaid: true, confirmAccount: true });
    expect(denied.status).toBe(400);
    expect(mock.access).not.toHaveBeenCalled();
    expect(r.arena.beta.requests).toHaveLength(0);
  });

  it("does not reuse consent after rates change, even if the total cap stays unchanged", async () => {
    const r = await rig();
    const req = { task: "Build a page.", models: [ALPHA, BETA], confirmPaid: true };
    const rate = { model: BETA, inputPer1M: 1_000, outputPer1M: 1_000 };
    for (const paidRates of [[], [{ ...rate, model: ALPHA }], [{ ...rate, outputPer1M: 999 }], [rate, rate]]) {
      const denied = await r.api.send("POST", runs, { ...req, paidRates });
      expect(denied.status).toBe(409);
      expect(errorOf(denied).detail?.reason).toBe("rates-changed");
    }
    expect(r.arena.alpha.requests.length + r.arena.beta.requests.length).toBe(0);
  });

  it("rechecks the rates after discovery and before the first send", async () => {
    let calls = 0;
    const r = await rig({ live: () => ++calls === 1 ? LIVE : LIVE.map(m => m.ref === BETA ? { ...m, outputPer1M: m.outputPer1M + 1 } : m) });
    const denied = await r.api.send("POST", runs, { task: "Task.", models: [ALPHA, BETA], confirmPaid: true });
    expect(denied.status).toBe(400);
    expect(r.arena.alpha.requests.length + r.arena.beta.requests.length).toBe(0);
  });

  it("never invokes a client when local tools are off", async () => {
    const mock = installed();
    const r = await rig({ webShell: false });
    expect((await r.api.send("POST", endpoint, {})).status).toBe(403);
    expect((await r.api.send("POST", runs, { ...body, confirmAccount: true })).status).toBe(403);
    expect(mock.access).not.toHaveBeenCalled();
    expect(mock.turn).not.toHaveBeenCalled();
  });
});
