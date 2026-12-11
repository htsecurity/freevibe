/**
 * The arena's AI judge over HTTP (judge-design "Web"), on the real engine and judge with the offline mock
 * providers of tests/helpers/arena-fixtures.ts (alpha free, beta $0.01 per answer): the strict body, 404,
 * 409 while the run goes on or while another judge of it thinks, a paid judge's confirmation, the cap,
 * an unknown model, nothing to judge, a provider error, the verdict saved and read back redacted, the
 * judge aborted when the page goes away, and the models route's judge list and default. Nothing reaches
 * a real provider: the mock upstream answers as the judge once the race is over.
 */
import { request } from "node:http";
import type { ServerResponse } from "node:http";
import { chmod, readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runMetaDir } from "../src/arena/paths.js";
import { arenaJudgeBodySchema } from "../src/web/arena/schemas.js";
import type { ArenaHistoryWire, ArenaJudgeWire, ArenaModelsWire, ArenaRunWire } from "../src/web/protocol-arena.js";
import { ALPHA, arenaRig, BETA, BETA_ANSWER_USD, judgeAnswerFor, judging, LIVE, scripted, type ArenaRig, type JudgeStep } from "./helpers/arena-fixtures.js";
import { appHeaders, GATEWAY_TOKEN } from "./helpers/app-plane.js";
import { replyJson, type MockRequest } from "./helpers/fixtures.js";
import { jsonOf, type RawResponse } from "./helpers/raw-http.js";
import { apiRig, type ApiRig } from "./helpers/web-api.js";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

interface Rig {
  readonly arena: ArenaRig;
  readonly api: ApiRig;
}

/** A key of the arena gateway: never in an answer, a saved verdict or the audit log. */
const PROVIDER_KEY = "sk-beta_api_key-secret-value";
/** A secret only the plane's redactor knows (the judge's own redaction does not): the route must redact. */
const PLANE_SECRET = "ZebraOrchidMarmalade42";
const page = (text: string) => ({ tool: "write_file", args: { path: "index.html", content: `<h1>${text}</h1>\n` } }) as const;

async function rig(): Promise<Rig> {
  const arena = await arenaRig();
  cleanup.push(arena.close);
  const api = await apiRig({ plane: { arena: { gateway: async () => arena.gateway, discover: async () => LIVE, throttleMs: 10 }, extraSecrets: () => [PLANE_SECRET] } });
  cleanup.push(api.close);
  return { arena, api };
}

const data = <T>(response: RawResponse): T => jsonOf(response).data as T;
interface ErrorBody {
  readonly code: string;
  readonly fields?: string[];
  readonly detail?: Record<string, unknown>;
  readonly message?: { readonly es: string; readonly en: string };
}
const errorOf = (response: RawResponse): ErrorBody => jsonOf(response).error as ErrorBody;

async function finished(r: Rig, runId: string): Promise<ArenaRunWire> {
  const stream = r.api.stream(`/app/api/arena/runs/${runId}/events`);
  const done = await stream.next((frame) => frame.e.type === "arena-done" || (frame.e.type === "snapshot" && (frame.e as unknown as { run: ArenaRunWire }).run.result !== undefined), 20_000);
  stream.close();
  return (done.e as unknown as { run: ArenaRunWire }).run;
}

/** A finished race where both lanes wrote a page (beta is paid, so the race is confirmed). */
async function race(r: Rig, write = true): Promise<string> {
  r.arena.alpha.setHandler(scripted(write ? [page("alpha"), { text: "Done." }] : [{ text: "Done." }]));
  r.arena.beta.setHandler(scripted(write ? [page("beta"), { text: "Done." }] : [{ text: "Done." }]));
  const response = await r.api.send("POST", "/app/api/arena/runs", { task: "Build a page.", models: [ALPHA, BETA], confirmPaid: true });
  if (response.status !== 200) throw new Error(`start ${response.status}: ${response.text}`);
  const { runId } = data<{ runId: string }>(response);
  await finished(r, runId);
  return runId;
}

const judgePath = (runId: string): string => `/app/api/arena/runs/${runId}/judge`;
const sentCount = (r: Rig): number => r.arena.alpha.requests.length + r.arena.beta.requests.length;

async function auditLines(r: Rig): Promise<Record<string, unknown>[]> {
  await r.api.plane.plane.flush();
  const text = await readFile(join(r.api.base, "audit.jsonl"), "utf8");
  return text.trim().split("\n").map((line) => JSON.parse(line) as Record<string, unknown>);
}

/** Answers as the judge after `ms` (a judge that is still thinking). */
function slowJudge(ms: number, steps: readonly JudgeStep[]): (req: MockRequest, res: ServerResponse) => Promise<void> {
  const answer = judging(steps);
  return async (req, res) => {
    await new Promise((resolve) => setTimeout(resolve, ms));
    answer(req, res);
  };
}

async function waitFor(check: () => boolean, ms = 5_000): Promise<void> {
  const until = Date.now() + ms;
  while (!check()) {
    if (Date.now() > until) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe("the judge body", () => {
  it("is strict: an exact model, a cap in dollars, and only a yes to the paid worst case", () => {
    expect(arenaJudgeBodySchema.safeParse({}).success).toBe(true);
    expect(arenaJudgeBodySchema.safeParse({ model: ALPHA, maxCostUsd: 0.5, confirmPaid: true }).success).toBe(true);
    for (const body of [{ model: "no slash" }, { maxCostUsd: -1 }, { maxCostUsd: 1_001 }, { confirmPaid: false }, { lane: 1 }, { model: ALPHA, vote: 2 }]) {
      expect(arenaJudgeBodySchema.safeParse(body).success, JSON.stringify(body)).toBe(false);
    }
  });
});

describe("POST /app/api/arena/runs/<id>/judge", () => {
  it("a free judge reads the run, saves its verdict and answers it redacted; the run reads it back and the vote stays the user's", async () => {
    const r = await rig();
    const runId = await race(r);
    const voted = await r.api.send("POST", `/app/api/arena/runs/${runId}/vote`, { lane: 1 });
    expect(voted.status).toBe(200);
    r.arena.alpha.setHandler(judging([(letters) => ({
      ...judgeAnswerFor(letters, letters[1]),
      summary: `[${letters[1] ?? "B"}] wins; key ${PROVIDER_KEY}, token ${GATEWAY_TOKEN} and ${PLANE_SECRET} leaked into the answer.`,
    })]));
    const before = r.arena.beta.requests.length;
    const response = await r.api.send("POST", judgePath(runId), { model: ALPHA });
    expect(response.status, response.text).toBe(200);
    const verdict = data<ArenaJudgeWire>(response);
    expect(verdict).toMatchObject({ model: ALPHA, costUsd: 0, lang: "es" });
    expect(verdict.lanes.map((lane) => lane.lane)).toEqual([1, 2]);
    expect(new Set(verdict.lanes.map((lane) => lane.letter)).size).toBe(2);
    const winner = verdict.lanes.find((lane) => lane.lane === verdict.winner);
    expect(winner?.score).toBe(9);
    expect(r.arena.beta.requests.length).toBe(before);
    const run = data<ArenaRunWire>(await r.api.get(`/app/api/arena/runs/${runId}`));
    expect(run.judge).toEqual(verdict);
    expect(run.vote?.lane).toBe(1);
    const lines = await auditLines(r);
    expect(lines.find((line) => line["event"] === "arena.judge")).toMatchObject({ runId, model: ALPHA, costUsd: 0 });
    const everything = [...r.api.recorded, JSON.stringify(lines)].join("\n");
    expect(everything).not.toContain(PROVIDER_KEY);
    expect(everything).not.toContain(GATEWAY_TOKEN);
    expect(everything).not.toContain(PLANE_SECRET);
    expect(verdict.summary).toContain("leaked into the answer");
  });

  it("404 for an unknown run, 409 while the run is still going", async () => {
    const r = await rig();
    expect((await r.api.send("POST", judgePath("20991231-000000-abcdef"), {})).status).toBe(404);
    r.arena.alpha.setHandler(scripted([page("a"), page("a"), { text: "Done." }], 400));
    r.arena.beta.setHandler(scripted([page("b"), page("b"), { text: "Done." }], 400));
    const started = await r.api.send("POST", "/app/api/arena/runs", { task: "Build.", models: [ALPHA, BETA], confirmPaid: true });
    const { runId } = data<{ runId: string }>(started);
    const early = await r.api.send("POST", judgePath(runId), { model: ALPHA });
    expect(early.status).toBe(409);
    expect(errorOf(early).code).toBe("busy");
    await r.api.send("POST", `/app/api/arena/runs/${runId}/stop`, {});
    await finished(r, runId);
  });

  it("a paid judge needs the owner's yes to its worst case (nothing sent), then it runs and its real cost is saved", async () => {
    const r = await rig();
    const runId = await race(r);
    r.arena.beta.setHandler(judging([(letters) => judgeAnswerFor(letters)]));
    const before = sentCount(r);
    const asked = await r.api.send("POST", judgePath(runId), { model: BETA, maxCostUsd: 1_000 });
    expect(asked.status).toBe(409);
    const detail = errorOf(asked).detail ?? {};
    expect(detail.needsConfirmation).toBe(true);
    expect(typeof detail.worstCaseUsd).toBe("number");
    expect(detail.worstCaseUsd as number).toBeGreaterThan(0);
    expect(detail.worstCaseUsd as number).toBeLessThanOrEqual(1_000);
    expect(sentCount(r)).toBe(before);
    const response = await r.api.send("POST", judgePath(runId), { model: BETA, maxCostUsd: 1_000, confirmPaid: true });
    expect(response.status, response.text).toBe(200);
    expect(data<ArenaJudgeWire>(response).costUsd).toBeCloseTo(BETA_ANSWER_USD, 6);
    expect(sentCount(r)).toBe(before + 1);
  });

  it("a judge over its cap is refused before anything is sent or confirmed, with the cap and an audit line", async () => {
    const r = await rig();
    const runId = await race(r);
    const before = sentCount(r);
    const response = await r.api.send("POST", judgePath(runId), { model: BETA, confirmPaid: true });
    expect(response.status).toBe(409);
    expect(errorOf(response)).toMatchObject({ code: "refused", detail: { reason: "over-cap", capUsd: 0.25 } });
    expect(errorOf(response).detail?.needsConfirmation).toBeUndefined();
    const unconfirmed = await r.api.send("POST", judgePath(runId), { model: BETA });
    expect(errorOf(unconfirmed).detail).toMatchObject({ reason: "over-cap" });
    expect(sentCount(r)).toBe(before);
    expect((await auditLines(r)).find((line) => line["event"] === "arena.judge.refused")).toMatchObject({ runId, model: BETA, reason: "over-cap" });
  });

  it("an unknown or malformed model is a 400 on the model field", async () => {
    const r = await rig();
    const runId = await race(r);
    const unknown = await r.api.send("POST", judgePath(runId), { model: "nowhere/ghost" });
    expect(unknown.status).toBe(400);
    expect(errorOf(unknown)).toMatchObject({ code: "invalid", fields: ["model"] });
    const malformed = await r.api.send("POST", judgePath(runId), { model: "no slash" });
    expect(malformed.status).toBe(400);
    expect((await r.api.send("POST", judgePath(runId), { model: ALPHA, extra: true })).status).toBe(400);
  });

  it("a second judge of the same run while the first one thinks is busy; the first still answers", async () => {
    const r = await rig();
    const runId = await race(r);
    r.arena.alpha.setHandler(slowJudge(400, [(letters) => judgeAnswerFor(letters)]));
    const before = r.arena.alpha.requests.length;
    const first = r.api.send("POST", judgePath(runId), { model: ALPHA });
    await waitFor(() => r.arena.alpha.requests.length > before);
    const second = await r.api.send("POST", judgePath(runId), { model: ALPHA });
    expect(second.status).toBe(409);
    expect(errorOf(second).code).toBe("busy");
    expect((await first).status).toBe(200);
    // Once it answered, a re-judge is allowed and replaces the verdict.
    r.arena.alpha.setHandler(judging([(letters) => judgeAnswerFor(letters, letters[1])]));
    const again = await r.api.send("POST", judgePath(runId), { model: ALPHA });
    expect(again.status).toBe(200);
    expect(data<ArenaRunWire>(await r.api.get(`/app/api/arena/runs/${runId}`)).judge?.at).toBe(data<ArenaJudgeWire>(again).at);
  });

  it("no judge model given: the engine's pick within the cap (the free one here)", async () => {
    const r = await rig();
    const runId = await race(r);
    r.arena.alpha.setHandler(judging([(letters) => judgeAnswerFor(letters)]));
    const response = await r.api.send("POST", judgePath(runId), {});
    expect(response.status, response.text).toBe(200);
    expect(data<ArenaJudgeWire>(response).model).toBe(ALPHA);
  });

  it("a run where no model changed a file has nothing to judge; a provider error is a 502 with its reason", async () => {
    const r = await rig();
    const empty = await race(r, false);
    const nothing = await r.api.send("POST", judgePath(empty), { model: ALPHA });
    expect(nothing.status).toBe(409);
    expect(errorOf(nothing).detail).toMatchObject({ reason: "nothing-to-judge" });
    const runId = await race(r);
    r.arena.alpha.setHandler((_req, res) => replyJson(res, 400, { error: { message: "bad request", type: "invalid_request_error" } }));
    const failed = await r.api.send("POST", judgePath(runId), { model: ALPHA });
    expect(failed.status).toBe(502);
    expect(errorOf(failed)).toMatchObject({ code: "rejected", detail: { reason: "upstream" } });
    expect(data<ArenaRunWire>(await r.api.get(`/app/api/arena/runs/${runId}`)).judge).toBeUndefined();
    // An answer that is not JSON, twice, is an invalid answer.
    r.arena.alpha.setHandler(judging([() => "I think B is best."]));
    const invalid = await r.api.send("POST", judgePath(runId), { model: ALPHA });
    expect(invalid.status).toBe(502);
    expect(errorOf(invalid).detail).toMatchObject({ reason: "invalid-answer" });
  });

  it("an answer cut at its length limit is a 502 too-long, with no repair request", async () => {
    const r = await rig();
    const runId = await race(r);
    r.arena.alpha.setHandler(judging([(letters) => judgeAnswerFor(letters)], "length"));
    const before = r.arena.alpha.requests.length;
    const cut = await r.api.send("POST", judgePath(runId), { model: ALPHA });
    expect(cut.status).toBe(502);
    expect(errorOf(cut)).toMatchObject({ code: "rejected", detail: { reason: "too-long" } });
    expect(r.arena.alpha.requests.length).toBe(before + 1);
  });

  it("the judge stops when the page goes away: nothing is saved and the next judge may start", async () => {
    const r = await rig();
    const runId = await race(r);
    r.arena.alpha.setHandler(slowJudge(600, [(letters) => judgeAnswerFor(letters)]));
    const before = r.arena.alpha.requests.length;
    const body = JSON.stringify({ model: ALPHA });
    const client = request({
      host: "127.0.0.1", port: r.api.plane.port, method: "POST", path: judgePath(runId),
      headers: appHeaders(r.api.plane, r.api.session, { "content-type": "application/json", "content-length": String(Buffer.byteLength(body)) }),
    });
    client.on("error", () => undefined);
    client.end(body);
    await waitFor(() => r.arena.alpha.requests.length > before);
    client.destroy();
    let refused: Record<string, unknown> | undefined;
    const until = Date.now() + 5_000;
    while (refused === undefined && Date.now() < until) {
      refused = (await auditLines(r)).find((line) => line["event"] === "arena.judge.refused");
      if (refused === undefined) await new Promise((resolve) => setTimeout(resolve, 50));
    }
    expect(refused).toMatchObject({ runId, reason: "aborted" });
    expect(data<ArenaRunWire>(await r.api.get(`/app/api/arena/runs/${runId}`)).judge).toBeUndefined();
    r.arena.alpha.setHandler(judging([(letters) => judgeAnswerFor(letters)]));
    expect((await r.api.send("POST", judgePath(runId), { model: ALPHA })).status).toBe(200);
  });
});

describe("the judge from the page: what it is asked, told and charged", () => {
  it("asks to pay the real prompt's worst case (below the whole-budget figure the list shows), never more than the cap", async () => {
    const r = await rig();
    const runId = await race(r);
    const listed = data<ArenaModelsWire>(await r.api.get("/app/api/arena/models")).judges?.find((model) => model.ref === BETA)?.worstCaseUsd ?? 0;
    const asked = await r.api.send("POST", judgePath(runId), { model: BETA, maxCostUsd: 1_000 });
    const worst = errorOf(asked).detail?.worstCaseUsd as number;
    expect(worst).toBeGreaterThan(0);
    expect(worst).toBeLessThan(listed);
    // The figure asked about is rounded up: the judge may spend the unrounded worst case, never more than shown.
    const shownUsd = /can cost up to \$(\d+\.\d+)/u.exec(errorOf(asked).message?.en ?? "")?.[1];
    expect(Number(shownUsd)).toBeGreaterThanOrEqual(worst);
    expect(Number(shownUsd) - worst).toBeLessThan(0.01);
    expect(errorOf(asked).message?.es).toContain(`$${shownUsd ?? ""}`);
  });

  it("an over-cap refusal says the page's cap is fixed and how to judge it from the terminal", async () => {
    const r = await rig();
    const runId = await race(r);
    const refused = await r.api.send("POST", judgePath(runId), { model: BETA });
    const message = errorOf(refused).message;
    expect(message?.en).toContain(`freevibe arena judge ${runId} --max-cost`);
    expect(message?.es).toContain(`freevibe arena judge ${runId} --max-cost`);
    // The page has no cap control: the sentence never tells the user to raise it, and names the cheaper model once.
    expect(message?.en).not.toContain("raise the cap");
    expect(message?.es).not.toContain("sube el tope");
    expect(message?.en.match(/cheaper model/gu)).toHaveLength(1);
    expect(message?.es.match(/modelo más barato/gu)).toHaveLength(1);
    expect(message?.en).toMatch(/over its cap of \$0\.2500\. The cap is fixed here: pick a cheaper model, or judge it in the terminal/u);
  });

  it("writes the verdict in the page's language when it sends one", async () => {
    const r = await rig();
    const runId = await race(r);
    r.arena.alpha.setHandler(judging([(letters) => judgeAnswerFor(letters)]));
    const response = await r.api.send("POST", judgePath(runId), { model: ALPHA, lang: "en" });
    expect(response.status, response.text).toBe(200);
    expect(data<ArenaJudgeWire>(response).lang).toBe("en");
    expect(arenaJudgeBodySchema.safeParse({ lang: "fr" }).success).toBe(false);
  });

  it("a failed paid judge says, in both languages, what it cost; the detail carries it too", async () => {
    const r = await rig();
    const runId = await race(r);
    r.arena.beta.setHandler(judging([() => "I think B is best.", () => "Still B."]));
    const failed = await r.api.send("POST", judgePath(runId), { model: BETA, maxCostUsd: 1_000, confirmPaid: true });
    expect(failed.status).toBe(502);
    const error = errorOf(failed);
    expect(error.detail).toMatchObject({ reason: "invalid-answer" });
    expect(error.detail?.costUsd as number).toBeCloseTo(2 * BETA_ANSWER_USD, 6);
    expect(error.message?.en).toContain("It cost $0.02");
    expect(error.message?.es).toContain("Ha costado $0.02");
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("a verdict the disk refuses is a 500 that says what it cost, and an audit line", async () => {
    const r = await rig();
    const runId = await race(r);
    r.arena.beta.setHandler(judging([(letters) => judgeAnswerFor(letters)]));
    const meta = runMetaDir(runId);
    await chmod(meta, 0o555);
    cleanup.push(() => chmod(meta, 0o755));
    const response = await r.api.send("POST", judgePath(runId), { model: BETA, maxCostUsd: 1_000, confirmPaid: true });
    await chmod(meta, 0o755);
    expect(response.status, response.text).toBe(500);
    expect(errorOf(response).detail).toMatchObject({ reason: "not-saved" });
    expect(errorOf(response).detail?.costUsd as number).toBeCloseTo(BETA_ANSWER_USD, 6);
    expect(errorOf(response).message?.en).toContain("$0.01");
    expect((await auditLines(r)).find((line) => line["event"] === "arena.judge.refused")).toMatchObject({ runId, model: BETA, reason: "save-error" });
    expect(data<ArenaRunWire>(await r.api.get(`/app/api/arena/runs/${runId}`)).judge).toBeUndefined();
  });
});

describe("the history with an AI judge", () => {
  it("names each judged run's pick and counts the judge's wins apart from the votes", async () => {
    const r = await rig();
    const runId = await race(r);
    expect((await r.api.send("POST", `/app/api/arena/runs/${runId}/vote`, { lane: 1 })).status).toBe(200);
    r.arena.alpha.setHandler(judging([(letters) => judgeAnswerFor(letters, letters[1])]));
    const judged = data<ArenaJudgeWire>(await r.api.send("POST", judgePath(runId), { model: ALPHA }));
    const picked = judged.winner === 1 ? ALPHA : BETA;
    const history = data<ArenaHistoryWire>(await r.api.get("/app/api/arena/runs"));
    expect(history.runs.find((run) => run.runId === runId)).toMatchObject({ winner: ALPHA, judge: { model: ALPHA, pick: picked } });
    const rowOf = (model: string) => history.leaderboard.find((row) => row.model === model);
    expect(rowOf(picked)?.judgeWins).toBe(1);
    expect(rowOf(ALPHA)?.wins).toBe(1);
    expect(rowOf(picked === ALPHA ? BETA : ALPHA)?.judgeWins).toBe(0);
  });
});

describe("GET /app/api/arena/models for the judge", () => {
  it("lists the models that can judge with their worst case, and the default pick within the default cap", async () => {
    const r = await rig();
    const wire = data<ArenaModelsWire>(await r.api.get("/app/api/arena/models"));
    // The race's own fields are unchanged.
    expect(wire.models.map((model) => model.ref)).toEqual([ALPHA, BETA]);
    expect(wire.defaults).toEqual([ALPHA, BETA]);
    expect(wire.judgeDefault).toBe(ALPHA);
    expect(wire.judgeCapUsd).toBe(0.25);
    expect(wire.judges?.map((model) => model.ref).sort()).toEqual([ALPHA, BETA]);
    expect(wire.judges?.find((model) => model.ref === ALPHA)).toMatchObject({ free: true, worstCaseUsd: 0, floorUsd: 0 });
    const beta = wire.judges?.find((model) => model.ref === BETA);
    expect(beta?.free).toBe(false);
    expect(beta?.worstCaseUsd).toBeGreaterThan(0.25);
    // Beta's answers alone ($1000 per million output tokens) pass the default cap: the route refuses it (see over-cap above).
    expect(beta?.floorUsd).toBeGreaterThan(0.25);
    expect(beta?.floorUsd).toBeLessThan(beta?.worstCaseUsd ?? 0);
    // `auto` marks what the engine's own pick may choose: the page prefers one of them that did not race.
    expect(wire.judges?.find((model) => model.ref === ALPHA)?.auto).toBe(true);
    expect(beta?.auto).toBeUndefined();
  });
});
