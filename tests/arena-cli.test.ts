import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { readAppState, type AppState } from "../src/app/app-state.js";
import { loadRun } from "../src/arena/index.js";
import type { ArenaEvent } from "../src/arena/types.js";
import { parseArgs } from "../src/cli.js";
import { confirmDecision, parseArenaArgs, type ArenaInvocation, type RaceOptions } from "../src/commands/arena-args.js";
import { runArenaCommand } from "../src/commands/arena.js";
import type { ArenaIo, ArenaStream } from "../src/commands/arena-io.js";
import { useBoard } from "../src/commands/arena-run.js";
import { getLang, setLang } from "../src/lib/lang.js";
import { ALPHA, arenaRig, BETA, LIVE, scripted, type ArenaRig } from "./helpers/arena-fixtures.js";
import { createHeadlessScreen, stripSgr } from "./helpers/fake-tty.js";

/**
 * `freevibe arena` (design "Terminal"): words and flags, the paid-model confirmation, the folder gate and
 * whole offline races through the command with plain lines and --json (two mock upstreams: alpha is free,
 * beta costs $0.01 per answer), then history, vote and open on the saved run.
 */

const lang = getLang();
afterAll(() => setLang(lang));
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

const RUN_ID = "20261210-153000-a1b2c3";

function race(invocation: ArenaInvocation): RaceOptions {
  if (invocation.kind !== "race") throw new Error(`expected a race, got ${JSON.stringify(invocation)}`);
  return invocation.options;
}

function errorText(invocation: ArenaInvocation): string {
  if (invocation.kind !== "error") throw new Error(`expected an error, got ${invocation.kind}`);
  return invocation.message.en;
}

describe("arguments", () => {
  it("reads the task and every flag", () => {
    const parsed = parseArgs(["arena", "build a page", "--models", " a/x , b/y ", "--max-cost", "$0,50", "--max-requests", "12", "--minutes", "3", "--check", "npm test", "--allow", "npm install", "--allow=npm run build", "--yes", "--json", "--plain", "--trust"]);
    expect(parsed.command).toBe("arena");
    expect(parsed.allow).toEqual(["npm install", "npm run build"]);
    const options = race(parseArenaArgs(parsed.args, parsed.flags, parsed.allow));
    expect(options).toEqual({
      task: "build a page", models: ["a/x", "b/y"], maxCostUsd: 0.5, maxRequests: 12, minutes: 3, check: "npm test",
      allow: ["npm install", "npm run build"], yes: true, json: true, plain: true, trust: true,
    });
  });

  it("leaves models and caps to the defaults when they are not given", () => {
    const options = race(parseArenaArgs(["make a snake game"], {}));
    expect(options.models).toBeUndefined();
    expect(options.maxCostUsd).toBeUndefined();
    expect(options).toMatchObject({ allow: [], yes: false, json: false, plain: false, trust: false });
  });

  it.each([
    [[], {}, "Give the task in quotes"],
    [["histroy"], {}, "Did you mean: freevibe arena history?"],
    [["make", "a", "game"], {}, 'Put the task in quotes: freevibe arena "make a game"'],
    [["refactor"], {}, '"refactor" is one word: describe the task in a few words'],
    [["a task"], { model: "a/b" }, "Use --models (plural)"],
    [["a task"], { models: true }, "--models needs a value"],
    [["a task"], { models: " , " }, "--models needs at least one model"],
    [["a task"], { models: "a/b,a/b" }, "the same model twice"],
    [["a task"], { models: "a/1,a/2,a/3,a/4,a/5,a/6,a/7" }, "at most 6 models"],
    [["a task"], { "max-cost": "lots" }, "--max-cost is the most the whole arena may spend"],
    [["a task"], { "max-cost": true }, "--max-cost needs a value"],
    [["a task"], { "max-cost": "-1" }, "--max-cost is"],
    [["a task"], { "max-requests": "1.5" }, "--max-requests is a whole number"],
    [["a task"], { minutes: "0" }, "--minutes is the time"],
    [["a task"], { check: true }, "--check needs a value"],
    [["a task"], { allow: true }, "--allow needs a command"],
    [["open"], {}, "Which run?"],
    [["open", "nope"], {}, "The run id looks like"],
    [["open", RUN_ID, "9"], {}, "The lane is a number from 1 to 6"],
    [["vote", RUN_ID], {}, "Which lane wins?"],
    [["history", "extra"], {}, "takes no other words"],
  ] as const)("refuses %j %j", (args, flags, message) => {
    expect(errorText(parseArenaArgs(args, flags))).toContain(message);
  });

  it("reads the subcommands", () => {
    expect(parseArenaArgs(["history"], { json: true })).toEqual({ kind: "history", json: true });
    expect(parseArenaArgs(["open", RUN_ID], {})).toEqual({ kind: "open", runId: RUN_ID });
    expect(parseArenaArgs(["open", RUN_ID, "2"], {})).toEqual({ kind: "open", runId: RUN_ID, lane: 2 });
    expect(parseArenaArgs(["vote", RUN_ID, "3"], {})).toEqual({ kind: "vote", runId: RUN_ID, lane: 3 });
  });

  it("explains every option in both languages (freevibe arena --help)", async () => {
    const written: string[] = [];
    const spy = vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
      written.push(String(chunk));
      return true;
    });
    try {
      const { main } = await import("../src/cli.js");
      expect(await main(["arena", "--help", "--lang", "en"])).toBe(0);
      const en = stripSgr(written.splice(0).join(""));
      for (const flag of ["--models", "--max-cost", "--max-requests", "--minutes", "--check", "--allow", "--yes", "--trust", "--plain", "--json", "history", "open <run> [lane]", "vote <run> <lane>"]) expect(en).toContain(flag);
      expect(en).toContain('freevibe arena "build a landing page for a bakery"');
      expect(await main(["help", "arena", "--lang", "es"])).toBe(0);
      const es = stripSgr(written.splice(0).join(""));
      expect(es).toContain('freevibe arena "tarea"');
      expect(es).toContain("Lo máximo que puede gastar toda la arena");
      expect(await main(["--help", "--lang", "en"])).toBe(0);
      expect(stripSgr(written.splice(0).join(""))).toMatch(/arena\s+Race several AI models/u);
    } finally {
      spy.mockRestore();
    }
  });
});

describe("the paid-model confirmation", () => {
  it.each([
    [false, false, false, "start"],
    [false, true, true, "start"],
    [true, true, false, "start"],
    [true, false, true, "ask"],
    [true, false, false, "refuse"],
  ] as const)("needsConfirmation=%s yes=%s interactive=%s -> %s", (needsConfirmation, yes, interactive, expected) => {
    expect(confirmDecision({ needsConfirmation }, { yes, interactive })).toBe(expected);
  });
});

describe("board or lines", () => {
  const tty: ArenaStream = { write: () => true, isTTY: true };
  it("draws the board only on a terminal without --plain, --json or a chosen line mode", () => {
    const base = { plain: false, json: false };
    expect(useBoard(base, { stdout: tty, env: {} }, { ui: "auto" })).toBe(true);
    expect(useBoard({ ...base, plain: true }, { stdout: tty, env: {} }, { ui: "auto" })).toBe(false);
    expect(useBoard({ ...base, json: true }, { stdout: tty, env: {} }, { ui: "auto" })).toBe(false);
    expect(useBoard(base, { stdout: { write: () => true, isTTY: false }, env: {} }, { ui: "auto" })).toBe(false);
    expect(useBoard(base, { stdout: tty, env: { FREEVIBE_TUI: "plain" } }, { ui: "auto" })).toBe(false);
    expect(useBoard(base, { stdout: tty, env: {} }, { ui: "plain" })).toBe(false);
  });
});

/* ───────────────────────── Whole runs through the command, offline ───────────────────────── */

interface Harness {
  readonly io: ArenaIo;
  readonly out: string[];
  readonly err: string[];
  readonly calls: { gateway: number; trust: number; confirm: string[]; opened: string[] };
}

async function rig(): Promise<ArenaRig> {
  const made = await arenaRig({ "readme.md": "# demo\n" });
  cleanup.push(made.close);
  return made;
}

async function harness(made: ArenaRig, over: Partial<ArenaIo> & { readonly trusted?: boolean; readonly answer?: boolean; readonly preview?: (url: string) => Promise<void> } = {}): Promise<Harness> {
  const out: string[] = [];
  const err: string[] = [];
  const calls = { gateway: 0, trust: 0, confirm: [] as string[], opened: [] as string[] };
  const base = await readAppState();
  const state: AppState = over.trusted === false ? { ...base, privacyAck: false, trustedFolders: {} } : { ...base, privacyAck: true, trustedFolders: { [made.project.root]: true } };
  const { startArena } = await import("../src/arena/index.js");
  const io: ArenaIo = {
    stdout: { write: (text: string) => out.push(text), isTTY: false, columns: 100 },
    stderr: { write: (text: string) => err.push(text) },
    env: {},
    // These tests read the printed words and marks; win32 line mode swaps the marks for ASCII on purpose
    // (useAsciiGlyphs, covered in tui-engine-theme), so the harness reports one platform everywhere.
    platform: "linux",
    cwd: () => made.project.root,
    interactive: () => false,
    confirm: async (question) => {
      calls.confirm.push(question);
      return over.answer ?? false;
    },
    now: Date.now,
    folder: async (cwd) => ({ root: cwd, kind: "normal", subfolder: false }),
    appState: async () => state,
    trust: async (root) => {
      calls.trust += 1;
      return { ...state, privacyAck: true, trustedFolders: { [root]: true } };
    },
    gateway: async () => {
      calls.gateway += 1;
      return { gateway: made.gateway, close: async () => undefined };
    },
    liveModels: async () => LIVE,
    startArena,
    openUrl: async (url) => {
      calls.opened.push(url);
      await over.preview?.(url);
      return true;
    },
    onInterrupt: () => () => undefined,
    waitForInterrupt: async () => undefined,
    exit: () => undefined,
    ...over,
  };
  return { io, out, err, calls };
}

const text = (chunks: readonly string[]): string => stripSgr(chunks.join(""));

describe("a whole race", () => {
  it("runs free models without asking and prints one plain line per change, then the results", async () => {
    setLang("en");
    const made = await rig();
    made.alpha.setHandler(scripted([{ tool: "write_file", args: { path: "index.html", content: "<h1>hi</h1>\n" } }, { text: "Done." }]));
    const h = await harness(made);
    const code = await runArenaCommand({ args: ["build a page"], flags: { models: ALPHA } }, h.io);
    const shown = text(h.out);
    expect(code).toBe(0);
    expect(h.calls.confirm).toEqual([]);
    expect(shown).toContain("Every model here is free: nothing will be charged.");
    expect(shown).toMatch(/\[\d+:\d\d\] ● 1 alpha\/alpha-coder · \S+ running/u);
    expect(shown).toMatch(/● 1 alpha\/alpha-coder · \+? ?✓ finished · \$0\.0000 · 2 req/u);
    expect(shown).toContain("arena done: $0.0000 in total");
    expect(shown).toContain("1st lane 1 alpha/alpha-coder");
    expect(shown).toMatch(/freevibe arena open \d{8}-\d{6}-[0-9a-f]{6} 1/u);
    // Not a terminal: no colour, no cursor moves.
    expect(h.out.join("")).not.toContain("\u001b");
    // Never the same lane state twice in a row.
    const laneLines = shown.split("\n").filter((line) => line.includes("● 1 alpha/alpha-coder · "));
    const states = laneLines.map((line) => line.replace(/^\[\d+:\d\d\] /u, ""));
    expect(states.every((line, index) => line !== states[index - 1])).toBe(true);
  });

  it("draws the live board in place on a terminal, leaves the last frame and the results on screen, and restores the cursor", async () => {
    setLang("en");
    const made = await rig();
    made.alpha.setHandler(scripted([{ tool: "write_file", args: { path: "index.html", content: "<h1>hi</h1>\n" } }, { text: "Done." }], 150));
    const h = await harness(made, { stdout: { write: (chunk: string) => h.out.push(chunk), isTTY: true, columns: 120, rows: 40 } });
    expect(await runArenaCommand({ args: ["build a page"], flags: { models: ALPHA } }, h.io)).toBe(0);
    const raw = h.out.join("");
    expect(raw).toContain("\u001b[?25l");
    expect(raw.lastIndexOf("\u001b[?25h")).toBeGreaterThan(raw.lastIndexOf("\u001b[?2026l"));
    // Redrawn in place: several synchronized frames, each erasing only the board's own rows.
    expect(raw.split("\u001b[?2026h").length - 1).toBeGreaterThan(1);
    const screen = createHeadlessScreen(120, 40, 2_000);
    // The terminal driver turns a bare newline into CR LF.
    screen.write(raw.replace(/(?<!\r)\n/gu, "\r\n"));
    await screen.flush();
    const lines = screen.allLines().join("\n");
    screen.dispose();
    expect(lines.match(/▍freevibe arena/gu)).toHaveLength(1);
    expect(lines).toContain("Every lane is done.");
    expect(lines).toContain("★ 1st ★");
  });

  it("stops every lane on Ctrl+C, still prints the results and restores the cursor; a second Ctrl+C leaves at once", async () => {
    setLang("en");
    const made = await rig();
    made.alpha.setHandler(scripted([{ tool: "write_file", args: { path: "a.txt", content: "a\n" } }, { tool: "write_file", args: { path: "b.txt", content: "b\n" } }, { text: "Done." }], 200));
    let interrupt: () => void = () => undefined;
    const exits: number[] = [];
    const h = await harness(made, {
      stdout: { write: (chunk: string) => h.out.push(chunk), isTTY: true, columns: 100, rows: 30 },
      onInterrupt: (handler) => {
        interrupt = handler;
        // Ctrl+C twice, 100 ms after the race starts listening (a timer from the start fired before that on
        // Windows CI, where copying the folder is slower, so nothing was stopped).
        setTimeout(() => {
          interrupt();
          interrupt();
        }, 100);
        return () => undefined;
      },
      exit: (code) => { exits.push(code); },
    });
    const code = await runArenaCommand({ args: ["write two files"], flags: { models: ALPHA } }, h.io);
    expect(code).toBe(130);
    expect(exits).toEqual([130]);
    const raw = h.out.join("");
    expect(raw).toContain("\u001b[?25h");
    expect(stripSgr(raw)).toContain("You stopped the run; the results so far are saved.");
    expect(made.alpha.requests.length).toBeLessThan(3);
  });

  it("picks the default models when --models is missing, and a paid one among them still needs --yes", async () => {
    setLang("en");
    const made = await rig();
    const h = await harness(made);
    expect(await runArenaCommand({ args: ["build a page"], flags: {} }, h.io)).toBe(2);
    expect(text(h.out)).toContain(ALPHA);
    expect(text(h.out)).toContain(BETA);
    expect(text(h.err)).toContain("Add --yes to start anyway.");
    expect(made.alpha.requests).toHaveLength(0);
  });

  it("refuses paid models without a terminal unless --yes is given, and spends nothing", async () => {
    setLang("en");
    const made = await rig();
    const h = await harness(made);
    const code = await runArenaCommand({ args: ["build a page"], flags: { models: `${ALPHA},${BETA}` } }, h.io);
    expect(code).toBe(2);
    expect(text(h.err)).toContain("Add --yes to start anyway.");
    expect(made.alpha.requests).toHaveLength(0);
    expect(made.beta.requests).toHaveLength(0);
  });

  it("asks in a terminal before paid models start, and a no starts nothing", async () => {
    setLang("en");
    const made = await rig();
    const h = await harness(made, { interactive: () => true, answer: false });
    const code = await runArenaCommand({ args: ["build a page"], flags: { models: `${ALPHA},${BETA}`, "max-cost": "0.2" } }, h.io);
    expect(code).toBe(1);
    expect(h.calls.confirm).toEqual(["Start? New requests stop at $0.10 (one already running is paid in full)."]);
    expect(text(h.out)).toContain("New requests stop at $0.10.");
    // A cap is checked between requests: one request of a model that thinks a lot can cost more than its lane's cap.
    expect(text(h.out)).toContain("a single request can cost more than its lane's cap");
    expect(text(h.out)).not.toContain("Worst case");
    expect(made.beta.requests).toHaveLength(0);
  });

  it("with --json prints only arena events, one JSON object per line, with live cost", async () => {
    const made = await rig();
    made.beta.setHandler(scripted([{ tool: "write_file", args: { path: "a.txt", content: "a\n" } }, { text: "Done." }]));
    const h = await harness(made);
    const code = await runArenaCommand({ args: ["write a file"], flags: { models: `${ALPHA},${BETA}`, yes: true, json: true } }, h.io);
    expect(code).toBe(0);
    const events = h.out.join("").trim().split("\n").map((line) => JSON.parse(line) as ArenaEvent);
    expect(events.at(-1)?.type).toBe("arena-done");
    expect(events.some((event) => event.type === "lane-update" && event.lane.lane === 2 && event.lane.costUsd > 0)).toBe(true);
    const done = events.at(-1);
    expect(done?.type === "arena-done" ? done.result.totalCostUsd : 0).toBeCloseTo(0.02, 6);
  });

  it("needs a trusted folder like -p: refused without --trust before any gateway starts, trusted with it", async () => {
    setLang("en");
    const made = await rig();
    const refused = await harness(made, { trusted: false });
    expect(await runArenaCommand({ args: ["build a page"], flags: { models: ALPHA } }, refused.io)).toBe(2);
    expect(text(refused.err)).toContain("add --trust to this command");
    expect(refused.calls.gateway).toBe(0);
    const trusted = await harness(made, { trusted: false });
    expect(await runArenaCommand({ args: ["build a page"], flags: { models: ALPHA, trust: true } }, trusted.io)).toBe(0);
    expect(trusted.calls.trust).toBe(1);
    expect(text(trusted.err)).toContain("Trusted this folder from now on (--trust)");
  });

  it("refuses the home folder and freevibe's own folders", async () => {
    setLang("en");
    const made = await rig();
    const h = await harness(made, { folder: async (cwd) => ({ root: cwd, kind: "home", subfolder: false }) });
    expect(await runArenaCommand({ args: ["build a page"], flags: { models: ALPHA } }, h.io)).toBe(2);
    expect(text(h.err)).toContain("Go to your project folder first");
    expect(h.calls.gateway).toBe(0);
  });

  it("says which model is not available, and exits 2", async () => {
    setLang("en");
    const made = await rig();
    const h = await harness(made);
    expect(await runArenaCommand({ args: ["build a page"], flags: { models: "nobody/nothing" } }, h.io)).toBe(2);
    expect(text(h.err)).toContain("nobody/nothing");
  });

  it("saves a vote, shows it in the history and opens the winner's preview", async () => {
    setLang("en");
    const made = await rig();
    made.alpha.setHandler(scripted([{ tool: "write_file", args: { path: "index.html", content: "<h1>alpha wins</h1>\n" } }, { text: "Done." }]));
    const h = await harness(made);
    await runArenaCommand({ args: ["build a page"], flags: { models: ALPHA, json: true } }, h.io);
    const runId = (JSON.parse(h.out.join("").trim().split("\n").at(-1) ?? "{}") as { runId: string }).runId;
    expect((await loadRun(runId))?.result).toBeDefined();

    const vote = await harness(made);
    expect(await runArenaCommand({ args: ["vote", runId, "1"], flags: {} }, vote.io)).toBe(0);
    expect(text(vote.out)).toContain(`Saved: lane 1 (alpha/alpha-coder) wins run ${runId}.`);
    expect((await loadRun(runId))?.vote?.lane).toBe(1);
    expect(await runArenaCommand({ args: ["vote", runId, "2"], flags: {} }, vote.io)).toBe(2);

    const history = await harness(made);
    expect(await runArenaCommand({ args: ["history"], flags: {} }, history.io)).toBe(0);
    expect(text(history.out)).toMatch(/alpha\/alpha-coder +1 +1 +100%/u);
    expect(text(history.out)).toContain(runId);

    let page = "";
    const open = await harness(made, { preview: async (url) => { page = await (await fetch(url)).text(); } });
    expect(await runArenaCommand({ args: ["open", runId], flags: {} }, open.io)).toBe(0);
    expect(open.calls.opened).toHaveLength(1);
    expect(open.calls.opened[0]).toMatch(/^http:\/\/127\.0\.0\.1:\d+\//u);
    expect(page).toContain("alpha wins");
    expect(text(open.out)).toContain("Preview (read-only, this computer only)");
  });

  it("explains a run that does not exist", async () => {
    setLang("en");
    const made = await rig();
    const h = await harness(made);
    expect(await runArenaCommand({ args: ["open", RUN_ID], flags: {} }, h.io)).toBe(1);
    expect(text(h.err)).toContain(`No saved arena run ${RUN_ID}`);
    expect(await runArenaCommand({ args: ["vote", RUN_ID, "1"], flags: {} }, h.io)).toBe(1);
  });
});
