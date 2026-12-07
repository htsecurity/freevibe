import { describe, expect, it } from "vitest";
import { TurnLoopDetector } from "../src/agent/loop-detector.js";
import type { HistoryEntry, ToolCall, ToolResult } from "../src/agent/types.js";

const ok = (content = "ok"): ToolResult => ({ content, ok: true, summary: { en: "ok", es: "ok" } });
const fail = (content = "error"): ToolResult => ({ content, ok: false, summary: { en: "err", es: "err" } });
const call = (id: string, name: string, args: Record<string, unknown>): ToolCall => ({
  id,
  name,
  args: JSON.stringify(args),
});

describe("TurnLoopDetector", () => {
  it("detects exact repeated calls", () => {
    const detector = new TurnLoopDetector();
    expect(detector.recordStep([{ call: call("1", "read_file", { path: "a.ts" }), result: ok() }], "")).toBeUndefined();
    expect(detector.recordStep([{ call: call("2", "read_file", { path: "a.ts" }), result: ok() }], "")).toBeUndefined();
    const hit = detector.recordStep([{ call: call("3", "read_file", { path: "a.ts" }), result: ok() }], "");
    expect(hit?.kind).toBe("exact-repeat");
  });

  it("detects A <-> B oscillation loops", () => {
    const detector = new TurnLoopDetector();
    const a = call("1", "read_file", { path: "a.ts" });
    const b = call("2", "grep", { pattern: "foo" });
    expect(detector.recordStep([{ call: a, result: ok() }], "")).toBeUndefined();
    expect(detector.recordStep([{ call: b, result: ok() }], "")).toBeUndefined();
    expect(detector.recordStep([{ call: a, result: ok() }], "")).toBeUndefined();
    const hit = detector.recordStep([{ call: b, result: ok() }], "");
    expect(hit?.kind).toBe("oscillation");
  });

  it("detects repeated failure error-thrashing", () => {
    const detector = new TurnLoopDetector();
    expect(detector.recordStep([{ call: call("1", "run_command", { command: "npm test 1" }), result: fail("Cannot find module foo line 12") }], "")).toBeUndefined();
    expect(detector.recordStep([{ call: call("2", "run_command", { command: "npm test 2" }), result: fail("Cannot find module foo line 19") }], "")).toBeUndefined();
    const hit = detector.recordStep([{ call: call("3", "run_command", { command: "npm test 3" }), result: fail("Cannot find module foo line 40") }], "");
    expect(hit?.kind).toBe("error-thrash");
  });

  it("detects assistant text repetition loops", () => {
    const detector = new TurnLoopDetector();
    const repeated = "I will now inspect the repository structure and run tests to verify everything works.";
    expect(detector.recordStep([], repeated)).toBeUndefined();
    expect(detector.recordStep([], repeated)).toBeUndefined();
    const hit = detector.recordStep([], repeated);
    expect(hit?.kind).toBe("text-repeat");
  });
});

/* ───────────────────────── Realistic work stays quiet; real loops fire ───────────────────────── */

const edited = (path: string, added = 1, removed = 1, marker = path): ToolResult => ({
  content: `Edited ${path}`,
  ok: true,
  summary: { en: "edited", es: "editado" },
  diff: { path, added, removed, isNewFile: false, lines: [{ kind: "add", line: 1, text: marker }] },
});
const ran = (exit: number, body: string, seconds = "0.5"): ToolResult => ({
  content: `exit ${exit} · ${seconds} s\n${body}`,
  ok: exit === 0,
  summary: { en: `exit ${exit}`, es: `salida ${exit}` },
});
const testRun = (failing: string): ToolResult =>
  ran(1, `> app@1.0.0 test\n> vitest run\n\n RUN  v3.2.4 /Users/x/app\n\n FAIL  tests/${failing}.test.ts > ${failing} works\nAssertionError: expected 1 to be 2`, "2.3");
/** One failing vitest test with `assertion` as its error, plus the stack, code frame and timing vitest prints. */
const testFailure = (name: string, assertion: string): ToolResult =>
  ran(1, `> app@1.0.0 test\n> vitest run\n\n RUN  v3.2.4 /Users/x/app\n\n ❯ tests/${name}.test.ts (1 test | 1 failed) 4ms\n   × ${name} works 3ms\n\n⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯\n\n FAIL  tests/${name}.test.ts > ${name} works\nAssertionError: ${assertion}\n ❯ tests/${name}.test.ts:5:20\n      3| import { parse } from "../src/${name}";\n      5|   expect(parse("1+1")).toBe(2);\n       |                        ^\n\n Test Files  1 failed (1)\n      Tests  1 failed (1)\n   Duration  412ms`, "2.3");
const step = (detector: TurnLoopDetector, c: ToolCall, r: ToolResult) => detector.recordStep([{ call: c, result: r }], "");

describe("TurnLoopDetector stays quiet on normal work", () => {
  it("a TDD loop: edit → npm test failing on a different test each time", () => {
    const detector = new TurnLoopDetector();
    const hits = ["parser", "lexer", "printer", "cli", "e2e", "api", "db", "ui"].flatMap((name, i) => [
      step(detector, call(`e${i}`, "edit_file", { path: `src/${name}.ts`, old_string: `a${i}`, new_string: `b${i}` }), edited(`src/${name}.ts`)),
      step(detector, call(`t${i}`, "run_command", { command: "npm test" }), testRun(["lexer", "printer", "cli", "e2e", "api", "db", "ui", "x"][i] ?? "x")),
    ]);
    expect(hits.filter(Boolean)).toEqual([]);
  });

  it("TDD on one test: the same FAIL line with a different assertion after each edit stays quiet", () => {
    const detector = new TurnLoopDetector();
    const assertions = ["expected undefined to be 2", "expected 1 to be 2", "expected 3 to be 2", "expected 2.5 to be 2", "expected NaN to be 2"];
    const hits = assertions.flatMap((assertion, i) => [
      step(detector, call(`e${i}`, "edit_file", { path: "src/parser.ts", old_string: `v${i}`, new_string: `v${i + 1}` }), edited("src/parser.ts", 1, 1, `v${i + 1}`)),
      step(detector, call(`t${i}`, "run_command", { command: "npm test" }), testFailure("parser", assertion)),
    ]);
    expect(hits.filter(Boolean)).toEqual([]);
    expect(detector.triggerCount).toBe(0);
  });

  it("a jest failure whose received value changes after each edit stays quiet", () => {
    const detector = new TurnLoopDetector();
    const jest = (received: string): ToolResult =>
      ran(1, `FAIL tests/parser.test.js\n  ● parser › works\n\n    expect(received).toBe(expected) // Object.is equality\n\n    Expected: 2\n    Received: ${received}\n\n      at Object.<anonymous> (tests/parser.test.js:5:20)`);
    const hits = ["undefined", "1", "3", "2.5"].flatMap((received, i) => [
      step(detector, call(`e${i}`, "edit_file", { path: "src/parser.js", old_string: `v${i}`, new_string: `v${i + 1}` }), edited("src/parser.js", 1, 1, `v${i + 1}`)),
      step(detector, call(`t${i}`, "run_command", { command: "npx jest" }), jest(received)),
    ]);
    expect(hits.filter(Boolean)).toEqual([]);
  });

  it("a render pipeline where every command succeeds", () => {
    const detector = new TurnLoopDetector();
    const commands = ["npm install", "npx remotion --version", "ls out", "ffmpeg -version", "npx remotion render src/index.ts Main out/video.mp4", "ls -la out", "ffprobe out/video.mp4", "du -h out/video.mp4", "open out", "ls"];
    const hits = commands.map((command, i) => step(detector, call(`c${i}`, "run_command", { command }), ran(0, `output ${i}`)));
    expect(hits.filter(Boolean)).toEqual([]);
  });

  it("reading 10 distinct files", () => {
    const detector = new TurnLoopDetector();
    const hits = Array.from({ length: 10 }, (_, i) => step(detector, call(`r${i}`, "read_file", { path: `src/file${i}.ts` }), ok(`export const v${i} = ${i};`)));
    expect(hits.filter(Boolean)).toEqual([]);
  });

  it("the same warning before different errors is not the same error", () => {
    const detector = new TurnLoopDetector();
    const warning = "The CJS build of Vite's Node API is deprecated. See https://vite.dev/guide/troubleshooting.html for more details.";
    const hits = ["Cannot find module 'react'", "Unexpected token '<'", "Missing export 'App'"].map((error, i) =>
      step(detector, call(`b${i}`, "run_command", { command: `npx vite build --mode m${i}` }), ran(1, `${warning}\nerror during build:\nError: ${error}`)));
    expect(hits.filter(Boolean)).toEqual([]);
  });
});

describe("TurnLoopDetector catches real loops", () => {
  it("the same compiler diagnostic through different commands and locations is a compiler-error loop", () => {
    const detector = new TurnLoopDetector();
    const build = (i: number, command: string) =>
      step(detector, call(`b${i}`, "run_command", { command }), ran(1, `[vite:esbuild] Transform failed with 1 error:\n/project/src/scene-${i}.tsx:5:0: ERROR: Decorators are not valid here`));
    expect(build(1, "npm run build")).toBeUndefined();
    expect(build(2, "npx vite build")).toBeUndefined();
    const hit = build(3, "npm exec vite build");
    expect(hit?.kind).toBe("compiler-error");
    expect(hit?.summary).toContain("Decorators are not valid here");
    expect(hit?.suggestion).toContain("Change the approach");
  });

  it("session 094026: vite.config rewritten 3 times while the build fails again with an earlier error is cycling", () => {
    const detector = new TurnLoopDetector();
    const warning = "The CJS build of Vite's Node API is deprecated. See https://vite.dev/guide/troubleshooting.html for more details.";
    const decorators = ran(1, `${warning}\nvite v5.4.0 building for production...\n✘ [ERROR] Decorators are not valid here\n\n    src/Scene.tsx:12:2:`);
    const specifier = ran(1, `${warning}\n✘ [ERROR] Missing "./vite" specifier in "unplugin-swc" package`);
    const build = (id: string, r: ToolResult) => step(detector, call(id, "run_command", { command: "cd freevibe-video && npx vite build 2>&1" }), r);
    const install = (id: string, packages: string, r: ToolResult) => step(detector, call(id, "run_command", { command: `cd freevibe-video && npm install ${packages} 2>&1` }), r);
    const rewrite = (id: string, from: string, to: string) =>
      step(detector, call(id, "edit_file", { path: "freevibe-video/vite.config.ts", old_string: from, new_string: to }), edited("freevibe-video/vite.config.ts", 5, 6, to));
    const before = [
      build("1", decorators),
      install("2", "@vitejs/plugin-react-swc", ran(0, "up to date")),
      rewrite("3", "react()", "react({ plugins: [] })"),
      build("4", decorators),
      install("5", "vite-plugin-swc @swc/core", ran(1, "npm error code ERESOLVE")),
      install("6", "@swc/core unplugin-swc", ran(0, "added 13 packages")),
      rewrite("7", "react({ plugins: [] })", "swc.vite()"),
      build("8", specifier),
      rewrite("9", "swc.vite()", "react({ tsDecorators: true })"),
    ];
    expect(before.filter(Boolean)).toEqual([]);
    const hit = build("10", decorators);
    expect(hit?.kind).toBe("cycling");
    expect(hit?.summary).toContain("vite.config.ts");
    expect(hit?.suggestion).toContain("swc.vite()");
    expect(hit?.suggestion).toContain("Decorators are not valid here");
    expect(hit?.suggestion).toContain("Missing \"./vite\" specifier");
  });

  it("TDD on one test that fails with the identical assertion after every rewrite is still a loop", () => {
    const detector = new TurnLoopDetector();
    const hits = [0, 1, 2, 3].flatMap((i) => [
      step(detector, call(`e${i}`, "edit_file", { path: "src/parser.ts", old_string: `v${i}`, new_string: `v${i + 1}` }), edited("src/parser.ts", 1, 1, `v${i + 1}`)),
      step(detector, call(`t${i}`, "run_command", { command: "npm test" }), testFailure("parser", "expected 1 to be 2")),
    ]).filter(Boolean);
    expect(hits[0]?.kind).toBe("cycling");
    expect(hits[0]?.suggestion).toContain("expected 1 to be 2");
  });

  it("steps that bring nothing new fire no-progress", () => {
    const detector = new TurnLoopDetector();
    const commands = ["npm test", "npm run lint", "npm run typecheck", "npm run e2e"];
    const hits = Array.from({ length: 12 }, (_, i) => {
      const command = commands[i % 4] ?? "npm test";
      return step(detector, call(`c${i}`, "run_command", { command }), ran(1, `${command} failed: problem ${i % 4}`));
    });
    expect(hits.slice(0, 11).filter(Boolean)).toEqual([]);
    expect(hits[11]?.kind).toBe("no-progress");
  });

  it("keeps its counts across a continuation and seeds them from a reopened session's history", () => {
    const failure = ran(1, "/project/src/scene.tsx:5:0: ERROR: Decorators are not valid here");
    const history: HistoryEntry[] = [
      { role: "user", text: "Render the video" },
      ...["npm run build", "npx vite build"].flatMap((command, i): HistoryEntry[] => [
        { role: "assistant", text: "", toolCalls: [{ id: `c${i}`, name: "run_command", args: JSON.stringify({ command }) }], origin: { provider: "alpha", model: "m" } },
        { role: "tool", callId: `c${i}`, name: "run_command", content: failure.content },
      ]),
      { role: "user", text: "[Loop Detector: no-progress] Synthesize what you already know." },
    ];
    expect(TurnLoopDetector.forTurn("Try a new component", history).recordStep([{ call: call("n", "run_command", { command: "npm exec vite build" }), result: failure }], "")).toBeUndefined();
    const seeded = TurnLoopDetector.forTurn("Continúa.", history);
    expect(seeded.recordStep([{ call: call("n", "run_command", { command: "npm exec vite build" }), result: failure }], "")?.kind).toBe("compiler-error");
    const kept = TurnLoopDetector.forTurn("sigue", history, seeded);
    expect(kept).toBe(seeded);
    expect(kept.triggerCount).toBe(0);
  });
});
