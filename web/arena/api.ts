/** The arena routes from the page: each answer checked by hand before use (checks.ts). */
import { planeGet, planePost } from "../api.js";
import type { PlaneResult } from "../envelope.js";
import type { ArenaDiffsWire, ArenaHistoryWire, ArenaJudgeWire, ArenaModelsWire, ArenaRunWire } from "../../src/web/protocol-arena.js";
import type { StartRequest } from "./form-model.js";
import { accountModelsOf, diffsOf, historyOf, judgeOf, modelsOf, previewOf, runOf, startOf, voteOf } from "./checks.js";

export type { StartRequest } from "./form-model.js";

/** What POST /app/api/arena/runs/<id>/judge takes (src/web/arena/schemas.ts): the page always names its model. */
export interface JudgeRequest {
  readonly model: string;
  readonly confirmPaid?: true;
  /** The page's language: the verdict is written in it. */
  readonly lang: "es" | "en";
}

const RUNS = "/app/api/arena/runs";

export const arenaApi = {
  accountModels: () => planePost("/app/api/arena/account-models", {}, accountModelsOf),
  models: (): Promise<PlaneResult<ArenaModelsWire>> => planeGet("/app/api/arena/models", modelsOf),
  history: (): Promise<PlaneResult<ArenaHistoryWire>> => planeGet(RUNS, historyOf),
  run: (runId: string): Promise<PlaneResult<ArenaRunWire>> => planeGet(`${RUNS}/${runId}`, runOf),
  start: (body: StartRequest): Promise<PlaneResult<{ readonly runId: string }>> => planePost(RUNS, body, startOf),
  stop: (runId: string): Promise<PlaneResult<unknown>> => planePost(`${RUNS}/${runId}/stop`, {}, (data) => data ?? {}),
  vote: (runId: string, lane: number): Promise<PlaneResult<{ readonly lane: number }>> => planePost(`${RUNS}/${runId}/vote`, { lane }, voteOf),
  /** Waits for the judge's answer (seconds to a minute); the server stops the judge if this page goes away. */
  judge: (runId: string, body: JudgeRequest): Promise<PlaneResult<ArenaJudgeWire>> => planePost(`${RUNS}/${runId}/judge`, body, judgeOf),
  diffs: (runId: string, lane: number): Promise<PlaneResult<ArenaDiffsWire>> => planeGet(`${RUNS}/${runId}/lanes/${lane}/diffs`, diffsOf),
  preview: (): Promise<PlaneResult<{ readonly origin: string }>> => planePost("/app/api/arena/preview", {}, previewOf),
  eventsPath: (runId: string): string => `${RUNS}/${runId}/events`,
};
