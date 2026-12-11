import { chmod } from "node:fs/promises";
import type { ServerResponse } from "node:http";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { readAppState, type AppState } from "../src/app/app-state.js";
import { loadRun, type JudgeVerdict, type RunRecord } from "../src/arena/index.js";
import { runMetaDir } from "../src/arena/paths.js";
import { writeRunRecord } from "../src/arena/store.js";
import { parseArgs } from "../src/cli.js";
import { JUDGE_AUTO, parseArenaArgs, type ArenaInvocation } from "../src/commands/arena-args.js";
import { runArenaCommand } from "../src/commands/arena.js";
import type { ArenaIo } from "../src/commands/arena-io.js";
import { getLang, setLang } from "../src/lib/lang.js";
import type { ConfirmOutcome } from "../src/lib/term.js";
import { replyJson, type MockRequest } from "./helpers/fixtures.js";
import { ALPHA, arenaRig, BETA, entryLetters, finishedRace, judgeAnswerFor, judging, LIVE, scripted, writeStep, type ArenaRig, type Step } from "./helpers/arena-fixtures.js";
import { stripSgr } from "./helpers/fake-tty.js";

/**
 * The AI judge from the terminal (design "Terminal"): `freevibe arena judge <run> [model]` and
 * `--judge` on a race, through the command against the offline rig (alpha is free, beta costs $0.01 per
 * answer and its worst case as a judge is tens of dollars, so a paid judge needs a high cap).
 */

const lang = getLang();
afterAll(() => setLang(lang));
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

const RUN_ID = "20261210-153000-a1b2c3";
const ALPHA_WORK: readonly Step[] = [writeStep("index.html", "<h1>One</h1>\n")];
const BETA_WORK: readonly Step[] = [writeStep("index.html", "<h1>Two</h1>\n")];

function judgeOptions(invocation: ArenaInvocation): Extract<ArenaInvocation, { kind: "judge" }>["options"] {
  if (invocation.kind !== "judge") throw new Error(`expected judge, got ${JSON.stringify(invocation)}`);
  return invocation.options;
}

function errorText(invocation: ArenaInvocation): string {
  if (invocation.kind !== "error") throw new Error(`expected an error, got ${invocation.kind}`);
  return invocation.message.en;
}

describe("arguments", () => {
  it("reads the judge subcommand with its own cap", () => {
    const parsed = parseArgs(["arena", "judge", RUN_ID, BETA, "--max-cost", "$0,50", "--yes", "--json", "--plain"]);
    expect(judgeOptions(parseArenaArgs(parsed.args, parsed.flags))).toEqual({ runId: RUN_ID, model: BETA, maxCostUsd: 0.5, yes: true, json: true, plain: true });
    expect(judgeOptions(parseArenaArgs(["judge", RUN_ID], {})).model).toBe(JUDGE_AUTO);
    expect(errorText(parseArenaArgs(["judge"], {}))).toContain("freevibe arena judge <run> [model]");
    expect(errorText(parseArenaArgs(["judge", RUN_ID, "a/b", "c/d"], {}))).toContain("Too many words");
    expect(errorText(parseArenaArgs(["judge", RUN_ID, "best one"], {}))).toContain("takes a model");
    expect(errorText(parseArenaArgs(["judge", RUN_ID], { "max-cost": "lots" }))).toContain("--max-cost is the most the AI judge may spend");
  });

  it("reads --judge and --judge-max-cost on a race", () => {
    const parsed = parseArgs(["arena", "build a page", "--judge", BETA, "--judge-max-cost", "0.5"]);
    expect(parseArenaArgs(parsed.args, parsed.flags)).toMatchObject({ kind: "race", options: { judge: BETA, judgeMaxCostUsd: 0.5 } });
    const bare = parseArgs(["arena", "build a page", "--judge", "--yes"]);
    expect(parseArenaArgs(bare.args, bare.flags)).toMatchObject({ kind: "race", options: { judge: JUDGE_AUTO, yes: true } });
    expect(errorText(parseArenaArgs(["build a page"], { "judge-max-cost": "1" }))).toContain("--judge-max-cost needs --judge");
    // `--judge "task"`: the task was swallowed as the judge's model.
    expect(errorText(parseArenaArgs([], { judge: "build a page" }))).toContain("--judge takes a model");
    expect(errorText(parseArenaArgs(["build a page"], { judge: "auto", "judge-max-cost": "-1" }))).toContain("--judge-max-cost is the most");
  });
});

describe("help", () => {
  it("explains the judge subcommand and both race flags in both languages", async () => {
    const written: string[] = [];
    const spy = vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
      written.push(String(chunk));
      return true;
    });
    try {
      const { main } = await import("../src/cli.js");
      expect(await main(["arena", "--help", "--lang", "en"])).toBe(0);
      const en = stripSgr(written.splice(0).join(""));
      for (const entry of ["judge <run> [model]", "--judge <model|auto>", "--judge-max-cost 0.25", "| judge <run> [model]", "freevibe arena judge 20261210-153000-a1b2c3"]) expect(en).toContain(entry);
      expect(await main(["help", "arena", "--lang", "es"])).toBe(0);
      const es = stripSgr(written.splice(0).join(""));
      expect(es).toContain("Pregunta a una IA qué resultado es mejor");
      expect(es).toContain("| judge <carrera> [modelo]");
    } finally {
      spy.mockRestore();
    }
  });
});

/* ───────────────────────── Through the command, offline ───────────────────────── */

interface Harness {
  readonly io: ArenaIo;
  readonly out: string[];
  readonly err: string[];
  readonly confirm: string[];
}

async function rig(): Promise<ArenaRig> {
  const made = await arenaRig({ "readme.md": "# demo\n" });
  cleanup.push(made.close);
  return made;
}

async function harness(made: ArenaRig, over: Partial<ArenaIo> & { readonly answer?: boolean | ConfirmOutcome } = {}): Promise<Harness> {
  const out: string[] = [];
  const err: string[] = [];
  const confirm: string[] = [];
  const base = await readAppState();
  const state: AppState = { ...base, privacyAck: true, trustedFolders: { [made.project.root]: true } };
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
      confirm.push(question);
      return typeof over.answer === "string" ? over.answer : over.answer === true ? "yes" : "no";
    },
    now: () => 42,
    folder: async (cwd) => ({ root: cwd, kind: "normal", subfolder: false }),
    appState: async () => state,
    trust: async () => state,
    gateway: async () => ({ gateway: made.gateway, close: async () => undefined }),
    liveModels: async () => LIVE,
    startArena,
    openUrl: async () => true,
    onInterrupt: () => () => undefined,
    waitForInterrupt: async () => undefined,
    exit: () => undefined,
    ...over,
  };
  return { io, out, err, confirm };
}

const text = (chunks: readonly string[]): string => stripSgr(chunks.join(""));

/** A contestant that is also the judge: judge requests (they carry `<entry id>` tags) get a verdict, the rest the race's steps. */
function raceAndJudge(steps: readonly Step[], pick: (letters: readonly string[]) => string | undefined = (letters) => letters[0]): (req: MockRequest, res: ServerResponse) => Promise<void> {
  const race = scripted([...steps, { text: "Done." }]);
  const judge = judging([(letters) => judgeAnswerFor(letters, pick(letters) ?? null)]);
  return async (req, res) => {
    if (entryLetters(req.body).length > 0) judge(req, res);
    else await race(req, res);
  };
}

async function judged(runId: string): Promise<JudgeVerdict> {
  const verdict = (await loadRun(runId))?.judge;
  if (verdict === undefined) throw new Error("no verdict saved");
  return verdict;
}

function modelOf(record: RunRecord, lane: number | undefined): string {
  return record.result?.lanes.find((item) => item.lane === lane)?.model ?? "?";
}

describe("freevibe arena judge", () => {
  it("judges a saved run, prints and saves the verdict with its cost", async () => {
    setLang("en");
    const made = await rig();
    const record = await finishedRace(made, ALPHA_WORK, BETA_WORK);
    made.alpha.setHandler(judging([(letters) => judgeAnswerFor(letters, letters[1] ?? null)]));
    const before = made.alpha.requests.length;
    const h = await harness(made);
    expect(await runArenaCommand({ args: ["judge", record.runId, ALPHA], flags: {} }, h.io)).toBe(0);
    expect(made.alpha.requests.length).toBe(before + 1);
    const verdict = await judged(record.runId);
    const shown = text(h.out);
    expect(shown).toMatch(/AI judge: alpha\/alpha-coder · reads 2 results, about [\d,]+ tokens · free/u);
    expect(text(h.err)).toContain("Judging…");
    expect(shown).toContain("AI judge · alpha/alpha-coder");
    expect(shown).toMatch(new RegExp(`★ Best: ● ${verdict.winner} ${modelOf(record, verdict.winner).replace(/[/.]/gu, "\\$&")} \\([AB]\\) · 9/10`, "u"));
    expect(shown).toContain("Judge cost: $0.0000");
    expect(shown).toContain(`You pick the winner: freevibe arena vote ${record.runId} <lane>`);
    expect(h.confirm).toEqual([]);
  });

  it("picks the judge itself with no model (and says which), and --json prints the saved verdict as one line", async () => {
    const made = await rig();
    const record = await finishedRace(made, ALPHA_WORK, BETA_WORK);
    made.alpha.setHandler(judging([(letters) => judgeAnswerFor(letters)]));
    const h = await harness(made);
    expect(await runArenaCommand({ args: ["judge", record.runId], flags: { json: true } }, h.io)).toBe(0);
    const lines = h.out.join("").trim().split("\n");
    expect(lines).toHaveLength(1);
    const verdict = JSON.parse(lines[0] ?? "{}") as JudgeVerdict;
    expect(verdict).toEqual(await judged(record.runId));
    expect(verdict.model).toBe(ALPHA);
    expect(text(h.err)).toContain(`AI judge (auto): ${ALPHA}`);
  });

  it("asks before a paid judge, refuses without a terminal unless --yes, and bills the real cost", async () => {
    setLang("en");
    const made = await rig();
    const record = await finishedRace(made, ALPHA_WORK, BETA_WORK);
    made.beta.setHandler(judging([(letters) => judgeAnswerFor(letters)]));
    const raced = made.beta.requests.length;
    const flags = { "max-cost": "1000" };

    const refused = await harness(made);
    expect(await runArenaCommand({ args: ["judge", record.runId, BETA], flags }, refused.io)).toBe(2);
    expect(text(refused.err)).toMatch(/The AI judge costs money \(up to \$\d+\.\d+\) and there is no terminal to ask in\. Add --yes to judge anyway\./u);
    expect(text(refused.out)).toMatch(/AI judge: beta\/beta-coder · reads 2 results, about [\d,]+ tokens · up to \$\d+\.\d+ \(cap \$1000\.00\)/u);

    const declined = await harness(made, { interactive: () => true, answer: false });
    expect(await runArenaCommand({ args: ["judge", record.runId, BETA], flags }, declined.io)).toBe(1);
    expect(declined.confirm).toHaveLength(1);
    expect(declined.confirm[0]).toMatch(/^Judge it\? It can cost up to \$\d+\.\d+\.$/u);
    expect(text(declined.err)).toContain("Nothing sent, nothing spent.");
    expect(made.beta.requests.length).toBe(raced);
    expect((await loadRun(record.runId))?.judge).toBeUndefined();

    // Ctrl+C at the question stops with 130 and sends nothing.
    const stopped = await harness(made, { interactive: () => true, answer: "interrupted" });
    expect(await runArenaCommand({ args: ["judge", record.runId, BETA], flags }, stopped.io)).toBe(130);
    expect(text(stopped.err)).toContain("Cancelled: nothing sent, nothing spent.");
    expect(made.beta.requests.length).toBe(raced);
    expect((await loadRun(record.runId))?.judge).toBeUndefined();

    const yes = await harness(made);
    expect(await runArenaCommand({ args: ["judge", record.runId, BETA], flags: { ...flags, yes: true } }, yes.io)).toBe(0);
    expect(made.beta.requests.length).toBe(raced + 1);
    expect((await judged(record.runId)).costUsd).toBeCloseTo(0.01, 6);
    expect(text(yes.out)).toContain("Judge cost: $0.0100");
  });

  it("refuses a judge whose worst case is over its cap, naming the flag, before sending anything", async () => {
    setLang("en");
    const made = await rig();
    const record = await finishedRace(made, ALPHA_WORK, BETA_WORK);
    const raced = made.beta.requests.length;
    const h = await harness(made);
    expect(await runArenaCommand({ args: ["judge", record.runId, BETA], flags: { yes: true } }, h.io)).toBe(2);
    expect(text(h.err)).toMatch(/The judge could cost up to \$\d+\.\d+, over its cap of \$0\.2500.*The cap is set with --max-cost\./u);
    expect(made.beta.requests.length).toBe(raced);
  });

  it("refuses an unknown model, a run still going, a run with nothing to judge and a run that does not exist", async () => {
    setLang("en");
    const made = await rig();
    const record = await finishedRace(made, ALPHA_WORK, BETA_WORK);
    const unknown = await harness(made);
    expect(await runArenaCommand({ args: ["judge", record.runId, "nobody/nothing"], flags: {} }, unknown.io)).toBe(2);
    expect(text(unknown.err)).toContain('Not available as a judge: nobody/nothing: no connected provider is called "nobody" (freevibe setup connects one).');

    const missing = await harness(made);
    expect(await runArenaCommand({ args: ["judge", RUN_ID], flags: {} }, missing.io)).toBe(1);
    expect(text(missing.err)).toContain(`No saved arena run ${RUN_ID}.`);

    await writeRunRecord({ ...record, result: undefined });
    const running = await harness(made);
    expect(await runArenaCommand({ args: ["judge", record.runId, ALPHA], flags: {} }, running.io)).toBe(1);
    expect(text(running.err)).toContain(`Run ${record.runId} has not finished`);

    const idle = await finishedRace(made, [], []);
    const nothing = await harness(made);
    expect(await runArenaCommand({ args: ["judge", idle.runId, ALPHA], flags: {} }, nothing.io)).toBe(1);
    expect(text(nothing.err)).toContain("No model changed a text file in this run: there is nothing to judge.");
  });

  it("says what a broken answer cost and exits 1", async () => {
    setLang("en");
    const made = await rig();
    const record = await finishedRace(made, ALPHA_WORK, BETA_WORK);
    made.beta.setHandler(judging([() => "not json at all"]));
    const h = await harness(made);
    expect(await runArenaCommand({ args: ["judge", record.runId, BETA], flags: { "max-cost": "1000", yes: true } }, h.io)).toBe(1);
    expect(text(h.err)).toMatch(/The judge did not answer in the expected format, even after a second try: .+ It cost \$0\.0200\./u);
    expect((await loadRun(record.runId))?.judge).toBeUndefined();
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("prints a paid verdict the disk refused to save, with what it cost, and exits 1", async () => {
    setLang("en");
    const made = await rig();
    const record = await finishedRace(made, ALPHA_WORK, BETA_WORK);
    made.beta.setHandler(judging([(letters) => judgeAnswerFor(letters)]));
    const meta = runMetaDir(record.runId);
    await chmod(meta, 0o555);
    cleanup.push(() => chmod(meta, 0o755));
    const h = await harness(made);
    const code = await runArenaCommand({ args: ["judge", record.runId, BETA], flags: { "max-cost": "1000", yes: true } }, h.io);
    await chmod(meta, 0o755);
    expect(code).toBe(1);
    expect(text(h.err)).toContain("The judge answered (it cost $0.0100) but its verdict was not saved: the disk refused to write it (full, or no permission). It is shown below.");
    expect(text(h.out)).toContain("AI judge · beta/beta-coder");
    expect(text(h.out)).toMatch(/★ Best: ● \d/u);
    expect((await loadRun(record.runId))?.judge).toBeUndefined();
  });

  it("warns that a new verdict replaces the one the run has", async () => {
    setLang("en");
    const made = await rig();
    const record = await finishedRace(made, ALPHA_WORK, BETA_WORK);
    made.alpha.setHandler(judging([(letters) => judgeAnswerFor(letters)]));
    expect(await runArenaCommand({ args: ["judge", record.runId, ALPHA], flags: {} }, (await harness(made)).io)).toBe(0);
    made.alpha.setHandler(judging([(letters) => judgeAnswerFor(letters)]));
    const again = await harness(made);
    expect(await runArenaCommand({ args: ["judge", record.runId, ALPHA], flags: {} }, again.io)).toBe(0);
    expect(text(again.out)).toContain("This run already has a verdict from alpha/alpha-coder: the new one replaces it.");
  });
});

describe("a race with --judge", () => {
  it("judges after the results, says so in the plan and keeps the race's exit code", async () => {
    setLang("en");
    const made = await rig();
    made.alpha.setHandler(raceAndJudge(ALPHA_WORK));
    const h = await harness(made);
    expect(await runArenaCommand({ args: ["build a page"], flags: { models: ALPHA, judge: ALPHA } }, h.io)).toBe(0);
    const shown = text(h.out);
    expect(shown).toContain("AI judge after the race: alpha/alpha-coder · free");
    expect(shown).toContain("Every model here is free: nothing will be charged.");
    expect(shown.indexOf("Arena results")).toBeLessThan(shown.indexOf("AI judge · alpha/alpha-coder"));
    expect(shown).toContain("★ Best: ● 1 alpha/alpha-coder (A) · 9/10");
    // A judge ran: the results do not offer one.
    expect(shown).not.toContain("freevibe arena judge");
    const runId = /Arena results · (\S+)/u.exec(shown)?.[1] ?? "";
    expect((await judged(runId)).winner).toBe(1);
  });

  it("offers the judge in the next steps when none ran", async () => {
    setLang("en");
    const made = await rig();
    made.alpha.setHandler(scripted([...ALPHA_WORK, { text: "Done." }]));
    const h = await harness(made);
    expect(await runArenaCommand({ args: ["build a page"], flags: { models: ALPHA } }, h.io)).toBe(0);
    expect(text(h.out)).toMatch(/freevibe arena judge \d{8}-\d{6}-[0-9a-f]{6} +ask an AI which is best and why/u);
  });

  it("ends --json with one judge-done line", async () => {
    const made = await rig();
    made.alpha.setHandler(raceAndJudge(ALPHA_WORK));
    const h = await harness(made);
    expect(await runArenaCommand({ args: ["build a page"], flags: { models: ALPHA, judge: JUDGE_AUTO, json: true } }, h.io)).toBe(0);
    const events = h.out.join("").trim().split("\n").map((line) => JSON.parse(line) as { type: string; runId: string; verdict?: JudgeVerdict });
    expect(events.at(-2)?.type).toBe("arena-done");
    expect(text(h.err)).toContain(`AI judge (auto): ${ALPHA}`);
    const last = events.at(-1);
    expect(last).toMatchObject({ type: "judge-done", verdict: { model: ALPHA, winner: 1 } });
    expect(last?.verdict).toEqual(await judged(last?.runId ?? ""));
  });

  it("refuses an unknown judge model before any lane starts, and a paid judge without --yes", async () => {
    setLang("en");
    const made = await rig();
    const unknown = await harness(made);
    expect(await runArenaCommand({ args: ["build a page"], flags: { models: ALPHA, judge: "nobody/nothing" } }, unknown.io)).toBe(2);
    expect(text(unknown.err)).toContain("Not available as a judge");
    expect(made.alpha.requests).toHaveLength(0);

    const overCap = await harness(made);
    expect(await runArenaCommand({ args: ["build a page"], flags: { models: ALPHA, judge: BETA } }, overCap.io)).toBe(2);
    expect(text(overCap.err)).toContain("The cap is set with --judge-max-cost.");

    const paid = await harness(made);
    expect(await runArenaCommand({ args: ["build a page"], flags: { models: ALPHA, judge: BETA, "judge-max-cost": "1000" } }, paid.io)).toBe(2);
    expect(text(paid.out)).toContain("Every racing model is free: the race itself charges nothing.");
    expect(text(paid.out)).toMatch(/AI judge after the race: beta\/beta-coder · up to \$\d+\.\d+ \(cap \$1000\.00\)/u);
    expect(text(paid.err)).toMatch(/The AI judge after the race costs money \(up to \$\d+\.\d+\) and there is no terminal to ask in\. Add --yes to start anyway\./u);

    const asked = await harness(made, { interactive: () => true, answer: false });
    expect(await runArenaCommand({ args: ["build a page"], flags: { models: ALPHA, judge: BETA, "judge-max-cost": "1000" } }, asked.io)).toBe(1);
    expect(asked.confirm[0]).toMatch(/^Start\? The models are free; the AI judge after the race can cost up to \$\d+\.\d+\.$/u);
    expect(made.alpha.requests).toHaveLength(0);
    expect(made.beta.requests).toHaveLength(0);
  });

  it("a judge that fails after the race says why and gives the command to judge it now", async () => {
    setLang("en");
    const made = await rig();
    const race = scripted([...ALPHA_WORK, { text: "Done." }]);
    made.alpha.setHandler(async (req, res) => {
      if (entryLetters(req.body).length > 0) replyJson(res, 400, { error: { message: "context too long", type: "invalid_request_error" } });
      else await race(req, res);
    });
    const h = await harness(made);
    expect(await runArenaCommand({ args: ["build a page"], flags: { models: ALPHA, judge: ALPHA } }, h.io)).toBe(0);
    const shown = `${text(h.out)}\n${text(h.err)}`;
    const runId = /Arena results · (\S+)/u.exec(shown)?.[1] ?? "";
    expect(runId).not.toBe("");
    expect(shown).toContain("The judge's provider returned an error");
    expect(shown).toContain(`Judge it now: freevibe arena judge ${runId}`);
  });

  it("skips the judge with a line when no model changed a file, and in --json says why", async () => {
    setLang("en");
    const made = await rig();
    made.alpha.setHandler(raceAndJudge([]));
    const h = await harness(made);
    expect(await runArenaCommand({ args: ["build a page"], flags: { models: ALPHA, judge: ALPHA } }, h.io)).toBe(0);
    expect(text(h.out)).toContain("No model changed a text file, so the AI judge did not run.");
    const json = await harness(made);
    expect(await runArenaCommand({ args: ["build a page"], flags: { models: ALPHA, judge: ALPHA, json: true } }, json.io)).toBe(0);
    expect(JSON.parse(json.out.join("").trim().split("\n").at(-1) ?? "{}")).toMatchObject({ type: "judge-failed", reason: "nothing-to-judge" });
    expect(made.alpha.requests.every(({ body }) => entryLetters(body).length === 0)).toBe(true);
  });
});
