/**
 * S6-R2-04: the composer id of a queued input travels with that queued item. A `/command` removed from the
 * queue, or held after Esc, takes its id with it, so the next identical command's `ui-open` names the new
 * id (the tab that sent it follows it, S6-R1-09), never the removed one.
 */
import { afterEach, describe, expect, it } from "vitest";
import type { WireFrame } from "../src/web/protocol.js";
import { apiRig, type ApiRig } from "./helpers/web-api.js";
import { scripted, type Reply } from "./helpers/web-hub.js";
import { jsonOf } from "./helpers/raw-http.js";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

const api = (pid: string, path: string): string => `/app/api/projects/${pid}/${path}`;
const dataOf = <T>(response: { text: string }): T => jsonOf(response as never).data as T;
const uiOpen = (frame: WireFrame): boolean => frame.e.type === "ui-open";
const turnEnd = (frame: WireFrame): boolean => frame.e.type === "activity" && frame.e["kind"] === "turn" && frame.e["state"] === "end";

/** A project whose first turn waits for `release()`. */
async function gatedProject(): Promise<{ made: ApiRig; pid: string; release: () => void; events: ReturnType<ApiRig["stream"]> }> {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const slow: Reply = async (body) => {
    await gate;
    return scripted([])(body, undefined as never);
  };
  const made = await apiRig({ reply: slow });
  cleanup.push(made.close);
  const pid = await made.openTrusted("proyectos/app");
  const state = dataOf<{ lastSeq: number }>(await made.get(api(pid, "state")));
  return { made, pid, release, events: made.stream(api(pid, "events"), state.lastSeq) };
}

const send = async (made: ApiRig, pid: string, text: string, clientMsgId: string): Promise<unknown> =>
  dataOf<unknown>(await made.send("POST", api(pid, "input"), { text, clientMsgId }));

describe("a queued /command's composer id (S6-R2-04)", () => {
  it("removed from the queue: the next identical command's ui-open carries the new id", async () => {
    const { made, pid, release, events } = await gatedProject();
    expect(await send(made, pid, "hola", "turn-1")).toEqual({ accepted: "run" });
    expect(await send(made, pid, "/diff", "OLD")).toEqual({ accepted: "queued", position: 1 });
    const [queued] = dataOf<ReadonlyArray<{ id: string }>>(await made.get(api(pid, "queue")));
    expect((await made.send("DELETE", api(pid, `queue/${queued?.id ?? ""}`))).status).toBe(200);
    expect(await send(made, pid, "/diff", "NEW")).toEqual({ accepted: "queued", position: 1 });
    release();
    await events.next(turnEnd);
    expect((await events.next(uiOpen)).e).toMatchObject({ panel: "/diff", clientMsgId: "NEW" });
  });

  it("held after Esc: the held command's id is dropped with it", async () => {
    const { made, pid, release, events } = await gatedProject();
    await send(made, pid, "hola", "turn-1");
    await events.next((frame) => frame.e.type === "user-message");
    expect(await send(made, pid, "/diff", "HELD")).toEqual({ accepted: "queued", position: 1 });
    await made.send("POST", api(pid, "abort"));
    release();
    await events.next(turnEnd);
    expect((await events.next((frame) => frame.e.type === "held-draft")).e).toMatchObject({ text: "/diff" });
    expect(await send(made, pid, "/diff", "AFTER")).toEqual({ accepted: "run" });
    expect((await events.next(uiOpen)).e).toMatchObject({ panel: "/diff", clientMsgId: "AFTER" });
  });

  it("each of two identical queued commands keeps its own id, in order", async () => {
    const { made, pid, release, events } = await gatedProject();
    await send(made, pid, "hola", "turn-1");
    await send(made, pid, "/diff", "FIRST");
    await send(made, pid, "/diff", "SECOND");
    release();
    await events.next(() => events.frames.filter(uiOpen).length >= 2);
    expect(events.frames.filter(uiOpen).map((frame) => frame.e["clientMsgId"])).toEqual(["FIRST", "SECOND"]);
  });
});
