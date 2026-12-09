/**
 * Which tab follows a `ui-open` (S6-R1-09): the frame carries the composer id of the `/command` that asked
 * for it, so the tab that sent it opens the panel however long the command waited in the queue behind a
 * turn, and no other tab does. A frame without an id keeps the old rule (this tab sent a `/command` lately).
 */
import { afterEach, describe, expect, it } from "vitest";
import type { ProjectState, WireFrame } from "../src/web/protocol.js";
import { chatJson } from "./helpers/fixtures.js";
import { jsonOf } from "./helpers/raw-http.js";
import { apiRig, type ApiRig } from "./helpers/web-api.js";
import { followsUiOpen, UI_OPEN_FOLLOW_MS } from "../web/project/ui-open.js";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

const api = (pid: string, path: string): string => `/app/api/projects/${pid}/${path}`;
/** How long the scripted model takes, so a `/command` sent meanwhile waits in the queue. */
const SLOW_REPLY_MS = 300;

describe("a ui-open names the /command that asked for it", () => {
  it("carries the composer id, also for a /command that waited behind a turn", async () => {
    const made: ApiRig = await apiRig({
      reply: async () => {
        await new Promise((resolve) => setTimeout(resolve, SLOW_REPLY_MS));
        return chatJson("Hecho.");
      },
    });
    cleanup.push(made.close);
    const pid = await made.openTrusted("proyectos/app");
    const state = jsonOf(await made.get(api(pid, "state"))).data as ProjectState;
    const events = made.stream(api(pid, "events"), state.lastSeq);
    await made.send("POST", api(pid, "input"), { text: "/diff", clientMsgId: "m-now" });
    expect((await events.next((frame: WireFrame) => frame.e.type === "ui-open")).e).toMatchObject({ panel: "/diff", clientMsgId: "m-now" });
    await made.send("POST", api(pid, "input"), { text: "hola", clientMsgId: "m-turn" });
    const queued = jsonOf(await made.send("POST", api(pid, "input"), { text: "/diff", clientMsgId: "m-queued" })).data;
    expect(queued).toMatchObject({ accepted: "queued" });
    const late = await events.next((frame: WireFrame) => frame.e.type === "ui-open" && frame.e["clientMsgId"] !== "m-now");
    expect(late.e).toMatchObject({ panel: "/diff", clientMsgId: "m-queued" });
  });
});

describe("the tab that follows a ui-open", () => {
  it("is the one that sent its /command, however late it comes", () => {
    const late = 10 * UI_OPEN_FOLLOW_MS;
    expect(followsUiOpen({ panel: "/diff", clientMsgId: "a" }, ["a"], 0, late)).toBe(true);
    expect(followsUiOpen({ panel: "/diff", clientMsgId: "b" }, ["a"], late - 1, late)).toBe(false);
  });

  it("without an id, is the one that sent a /command lately", () => {
    expect(followsUiOpen({ panel: "/diff" }, [], 1_000, 1_000 + UI_OPEN_FOLLOW_MS)).toBe(true);
    expect(followsUiOpen({ panel: "/diff" }, [], 1_000, 1_001 + UI_OPEN_FOLLOW_MS)).toBe(false);
    expect(followsUiOpen({ panel: "/diff" }, [], undefined, 5)).toBe(false);
  });
});
