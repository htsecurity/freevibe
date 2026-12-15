/** The arena routes from the page: each answer checked by hand before use (checks.ts). */
import { planeGet, planePost } from "../api.js";
import { accountModelsOf, diffsOf, historyOf, judgeOf, modelsOf, previewOf, runOf, startOf, voteOf } from "./checks.js";
const RUNS = "/app/api/arena/runs";
export const arenaApi = {
    accountModels: () => planePost("/app/api/arena/account-models", {}, accountModelsOf),
    models: () => planeGet("/app/api/arena/models", modelsOf),
    history: () => planeGet(RUNS, historyOf),
    run: (runId) => planeGet(`${RUNS}/${runId}`, runOf),
    start: (body) => planePost(RUNS, body, startOf),
    stop: (runId) => planePost(`${RUNS}/${runId}/stop`, {}, (data) => data ?? {}),
    vote: (runId, lane) => planePost(`${RUNS}/${runId}/vote`, { lane }, voteOf),
    /** Waits for the judge's answer (seconds to a minute); the server stops the judge if this page goes away. */
    judge: (runId, body) => planePost(`${RUNS}/${runId}/judge`, body, judgeOf),
    diffs: (runId, lane) => planeGet(`${RUNS}/${runId}/lanes/${lane}/diffs`, diffsOf),
    preview: () => planePost("/app/api/arena/preview", {}, previewOf),
    eventsPath: (runId) => `${RUNS}/${runId}/events`,
};
