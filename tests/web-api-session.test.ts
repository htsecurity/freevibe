/**
 * The core loop over HTTP (web spec §2.4, §2.7, §2.8): two tabs receive the same frames; the first answer
 * wins; a reconnect mid-turn replays from `startSeq`; a seq that is gone gives `reset`; the queue, abort,
 * the input body rules, and T-ROUTE-RO (a stored session read from a link resumes nothing).
 */
import { afterEach, describe, expect, it } from "vitest";
import type { ProjectState, PromptWire, WireFrame } from "../src/web/protocol.js";
import { apiRig, type ApiRig } from "./helpers/web-api.js";
import { scripted } from "./helpers/web-hub.js";
import { jsonOf } from "./helpers/raw-http.js";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

const WRITE = scripted([{ name: "write_file", args: { path: "hola.txt", content: "hola\n" } }]);

async function rig(options: Parameters<typeof apiRig>[0] = {}): Promise<ApiRig> {
  const made = await apiRig(options);
  cleanup.push(made.close);
  return made;
}

const dataOf = <T>(response: { text: string }): T => jsonOf(response as never).data as T;
const turnEnd = (frame: WireFrame): boolean => frame.e.type === "activity" && frame.e["kind"] === "turn" && frame.e["state"] === "end";
const promptOpen = (frame: WireFrame): boolean => frame.e.type === "prompt-open";
const promptOf = (frame: WireFrame): PromptWire => frame.e["prompt"] as PromptWire;

async function state(made: ApiRig, pid: string): Promise<ProjectState> {
  const response = await made.get(`/app/api/projects/${pid}/state`);
  expect(response.status).toBe(200);
  return dataOf<ProjectState>(response);
}

async function input(made: ApiRig, pid: string, text: string, id = "m1"): Promise<{ status: number; data: unknown }> {
  const response = await made.send("POST", `/app/api/projects/${pid}/input`, { text, clientMsgId: id });
  return { status: response.status, data: jsonOf(response) };
}

describe("streams", () => {
  it("two tabs receive the same frames, and the user message carries the composer's id", async () => {
    const made = await rig();
    const pid = await made.openTrusted("proyectos/app");
    const { lastSeq } = await state(made, pid);
    const one = made.stream(`/app/api/projects/${pid}/events`, lastSeq);
    const two = made.stream(`/app/api/projects/${pid}/events`, lastSeq, await made.signInAgain());
    expect(await one.status).toBe(200);
    expect(await two.status).toBe(200);
    expect((await input(made, pid, "hola", "c-42")).status).toBe(202);
    await one.next(turnEnd);
    await two.next(turnEnd);
    const seqs = (reader: typeof one): string => reader.frames.filter((frame) => frame.seq <= (reader.frames.find(turnEnd)?.seq ?? 0)).map((frame) => `${frame.seq}:${frame.e.type}`).join(",");
    expect(seqs(one)).toBe(seqs(two));
    expect(one.frames.find((frame) => frame.e.type === "user-message")?.e).toMatchObject({ text: "hola", clientMsgId: "c-42" });
  });

  it("a reconnect mid-turn replays from startSeq (the open card included); a seq that is gone gives reset", async () => {
    const made = await rig({ reply: WRITE });
    const pid = await made.openTrusted("proyectos/app");
    const live = made.stream(`/app/api/projects/${pid}/events`, (await state(made, pid)).lastSeq);
    await input(made, pid, "crea hola.txt");
    const opened = await live.next(promptOpen);
    const now = await state(made, pid);
    expect(now.turn?.active).toBe(true);
    expect(now.pending.map((prompt) => prompt.id)).toEqual([promptOf(opened).id]);
    const startSeq = now.turn?.startSeq ?? 0;
    const again = made.stream(`/app/api/projects/${pid}/events`, startSeq - 1);
    await again.next(promptOpen);
    expect(again.frames[0]?.seq).toBe(startSeq);
    expect(again.frames[0]?.e).toMatchObject({ type: "activity", kind: "turn", state: "start" });
    expect(now.transcript.some((item) => JSON.stringify(item).includes("crea hola.txt"))).toBe(false);

    const gone = made.stream(`/app/api/projects/${pid}/events`, now.lastSeq + 1_000);
    expect((await gone.next(() => true)).e).toEqual({ type: "reset" });
    const hubGone = made.stream("/app/api/events", 999_999);
    expect((await hubGone.next(() => true)).e).toEqual({ type: "reset" });
  });
});

describe("answers", () => {
  it("the first answer wins; a second tab gets 409 already-answered", async () => {
    const made = await rig({ reply: WRITE });
    const pid = await made.openTrusted("proyectos/app");
    const live = made.stream(`/app/api/projects/${pid}/events`, (await state(made, pid)).lastSeq);
    await input(made, pid, "crea hola.txt");
    const { id } = promptOf(await live.next(promptOpen));
    await new Promise((resolve) => setTimeout(resolve, 300));
    const other = await made.signInAgain();
    const first = await made.send("POST", `/app/api/prompts/${id}/answer`, { value: "allow" });
    const second = await made.send("POST", `/app/api/prompts/${id}/answer`, { value: "deny" }, other);
    expect(first.status).toBe(200);
    expect(second.status).toBe(409);
    expect(jsonOf(second).error).toMatchObject({ code: "already-answered" });
    await live.next(turnEnd);
  });
});

describe("input, queue and abort", () => {
  it("queues input while a turn runs, lists it, removes it by id; abort ends the turn", async () => {
    const made = await rig({ reply: WRITE });
    const pid = await made.openTrusted("proyectos/app");
    const live = made.stream(`/app/api/projects/${pid}/events`, (await state(made, pid)).lastSeq);
    expect(dataOf<unknown>(await made.send("POST", `/app/api/projects/${pid}/input`, { text: "crea hola.txt", clientMsgId: "a" }))).toEqual({ accepted: "run" });
    await live.next(promptOpen);
    const queued = await made.send("POST", `/app/api/projects/${pid}/input`, { text: "y luego adiós", clientMsgId: "b" });
    expect(queued.status).toBe(202);
    expect(dataOf<unknown>(queued)).toEqual({ accepted: "queued", position: 1 });
    const items = dataOf<readonly { id: string; text: string }[]>(await made.get(`/app/api/projects/${pid}/queue`));
    expect(items.map((item) => item.text)).toEqual(["y luego adiós"]);
    expect((await made.send("DELETE", `/app/api/projects/${pid}/queue/${items[0]?.id ?? ""}`)).status).toBe(200);
    expect(dataOf<readonly unknown[]>(await made.get(`/app/api/projects/${pid}/queue`))).toEqual([]);
    expect((await made.send("DELETE", `/app/api/projects/${pid}/queue/${items[0]?.id ?? ""}`)).status).toBe(404);

    expect(dataOf<unknown>(await made.send("POST", `/app/api/projects/${pid}/abort`))).toEqual({ aborted: true });
    await live.next(turnEnd);
    expect((await state(made, pid)).pending).toEqual([]);
  });

  // S6 runs `!` and `/slash` (tests/web-api-session-tools.test.ts); only the body rules stay here.
  it("an empty or huge text is 400", async () => {
    const made = await rig();
    const pid = await made.openTrusted("proyectos/app");
    expect((await input(made, pid, "")).status).toBe(400);
    expect((await input(made, pid, "x".repeat(100_001))).status).toBe(400);
  });
});

describe("T-ROUTE-RO (F14, server side)", () => {
  it("reading a stored session changes nothing in the live one", async () => {
    const made = await rig();
    const pid = await made.openTrusted("proyectos/app");
    const live = made.stream(`/app/api/projects/${pid}/events`, (await state(made, pid)).lastSeq);
    await input(made, pid, "hola");
    await live.next(turnEnd);
    const before = await state(made, pid);
    const sessionId = before.session.id ?? "";
    expect(sessionId).not.toBe("");
    const seen = live.frames.length;
    const page = await made.get(`/app/api/projects/${pid}/sessions/${sessionId}`);
    expect(page.status).toBe(200);
    expect(JSON.stringify(dataOf<unknown>(page))).toContain("hola");
    const after = await state(made, pid);
    expect(after.session).toEqual(before.session);
    expect(after.lastSeq).toBe(before.lastSeq);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(live.frames.slice(seen).filter((frame) => frame.e.type === "session-opened")).toEqual([]);
    expect((await made.get(`/app/api/projects/${pid}/sessions/not-a-session`)).status).toBe(404);
  });
});
