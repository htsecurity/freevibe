/**
 * The project page's model (web spec §5.3, §2.8): one reducer builds the transcript from `/state` and the
 * numbered frames, for live frames and for a replay alike. The fixture is a real recorded turn
 * (tests/fixtures/web-project-turn.json: write_file and run_command approved, then the answer).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { ProjectState, WireFrame } from "../src/web/protocol.js";
import { applyFrame, modelFromState, type ProjectModel } from "../web/project/model.js";
import { frameOf, projectStateOf, promptOf } from "../web/project/wire-check.js";

const fixture = JSON.parse(readFileSync(join(import.meta.dirname, "fixtures", "web-project-turn.json"), "utf8")) as { frames: WireFrame[]; state: ProjectState };
const before: ProjectState = { ...fixture.state, transcript: [], lastSeq: 1, snapshot: undefined } as unknown as ProjectState;

const run = (model: ProjectModel, frames: readonly WireFrame[]): ProjectModel => frames.reduce(applyFrame, model);

describe("the transcript of a recorded turn", () => {
  it("has the user message, both tool cards approved, the answer with its origin and the summary", () => {
    const model = run(modelFromState(before), fixture.frames);
    expect(model.items.map((item) => item.kind)).toEqual(["user", "tool", "tool", "assistant", "summary"]);
    const [user, file, command, answer, summary] = model.items;
    expect(user).toMatchObject({ text: "crea hola", clientMsgId: "c1" });
    expect(file).toMatchObject({ name: "write_file", target: "hola.txt", state: "ok", decision: "approved" });
    expect(file?.kind === "tool" && file.diff?.lines.length).toBe(1);
    expect(command).toMatchObject({ name: "run_command", target: "npm test", state: "ok", decision: "approved" });
    expect(command?.kind === "tool" && command.output.at(-1)).toBe("ok");
    expect(answer).toMatchObject({ text: "Listo **ya**.", origin: { provider: "alpha", model: "alpha-coder" } });
    expect(summary).toMatchObject({ summary: { requests: 3, commandsRun: 1, stoppedBy: "done" } });
    expect(model.turnActive).toBe(false);
    expect(model.pending).toEqual([]);
    expect(model.status?.mode).toBe("ask");
  });

  it("is the same when frames arrive twice (a reconnect replays what was seen)", () => {
    const once = run(modelFromState(before), fixture.frames);
    const twice = run(once, fixture.frames);
    expect(twice.items).toEqual(once.items);
    expect(twice.seen).toBe(once.seen);
  });

  it("rebuilds a running turn from /state plus the replay after startSeq - 1, the open card included", () => {
    const cut = fixture.frames.findIndex((frame) => frame.e.type === "prompt-open");
    const opened = fixture.frames[cut];
    const prompt = promptOf(opened?.e["prompt"]);
    expect(prompt).toBeDefined();
    const midTurn = { ...before, lastSeq: opened?.seq ?? 0, turn: { active: true, startSeq: 2 }, pending: prompt === undefined ? [] : [prompt] } as ProjectState;
    const model = run(modelFromState(midTurn), fixture.frames.slice(0, cut + 1));
    expect(model.pending.map((item) => item.id)).toEqual([prompt?.id]);
    expect(model.items.map((item) => item.kind)).toEqual(["user", "tool"]);
    expect(model.turnActive).toBe(true);
    const tool = model.items[1];
    expect(tool?.kind === "tool" && tool.promptId).toBe(prompt?.id);
  });

  it("joins text frames into one answer, and a reset asks for /state again", () => {
    const base = modelFromState(before);
    const frames: WireFrame[] = [
      { seq: 2, at: 0, e: { type: "text", text: "Hola, " } },
      { seq: 3, at: 0, e: { type: "text", text: "mundo." } },
      { seq: 4, at: 0, e: { type: "agent", event: { type: "notice", notice: { kind: "pruned", messages: 2 } }, text: { es: "recortado", en: "pruned" } } },
      { seq: 5, at: 0, e: { type: "held-draft", text: "otra cosa", reason: "unfinished" } },
    ];
    const model = run(base, frames);
    expect(model.items).toMatchObject([{ kind: "assistant", text: "Hola, mundo." }, { kind: "notice", text: { es: "recortado" } }]);
    expect(model.heldDraft).toEqual({ text: "otra cosa", reason: "unfinished" });
    expect(applyFrame(model, { seq: 6, at: 0, e: { type: "reset" } }).needsReset).toBe(true);
  });
});

describe("wire checks", () => {
  it("accept the recorded state and frames and refuse malformed ones", () => {
    expect(projectStateOf(fixture.state)?.pid).toBe(fixture.state.pid);
    expect(projectStateOf({ ...fixture.state, transcript: "x" })).toBeUndefined();
    for (const frame of fixture.frames) expect(frameOf(frame), JSON.stringify(frame).slice(0, 80)).toBeDefined();
    expect(frameOf({ seq: "1", at: 0, e: { type: "text" } })).toBeUndefined();
    expect(frameOf({ seq: 1, at: 0, e: {} })).toBeUndefined();
    const prompt = fixture.frames.find((frame) => frame.e.type === "prompt-open")?.e["prompt"];
    const card = (prompt as { card: Record<string, unknown> }).card;
    expect(promptOf(prompt)?.card.cancelValue).toBe("deny");
    expect(promptOf({ ...(prompt as object), id: "short" })).toBeUndefined();
    expect(promptOf({ ...(prompt as object), card: { ...card, options: [{ value: 1 }] } })).toBeUndefined();
  });
});

describe("the status line's meters (P76)", () => {
  const meter = { unit: "requests", window: "day", used: 2, limit: 2, basis: "freevibe-only", shared: false, scope: "key", resetRule: "calendar-utc" };
  const status = { model: "alpha/alpha-coder", mode: "ask", chatOnly: false, running: false, turnRequests: 1 };
  const frame = (meters: unknown): WireFrame => ({ seq: 99, at: 1, e: { type: "status", status: { ...status, meters } } });

  it("keeps each well-formed meter of a status frame", () => {
    const model = run(modelFromState(before), [frame([{ provider: "alpha", meter }])]);
    expect(model.status?.meters).toEqual([{ provider: "alpha", meter }]);
  });

  it("drops a malformed meter and keeps the rest of the status", () => {
    const model = run(modelFromState(before), [frame([{ provider: "alpha", meter: { ...meter, used: "2" } }, { provider: 3, meter }, { provider: "beta", meter }])]);
    expect(model.status?.meters).toEqual([{ provider: "beta", meter }]);
    expect(model.status?.turnRequests).toBe(1);
    expect(run(modelFromState(before), [frame("x")]).status?.meters).toEqual([]);
  });
});
