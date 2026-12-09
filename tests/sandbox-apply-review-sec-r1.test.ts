/**
 * Security close-out fix round 1, card layer:
 *  - J29: while a hook source is unreadable or unmodelled (`runs.unreadable` non-empty), code starts out of
 *    the main option: "Aplicar n archivos" writes media only, code needs its own explicit option, and the
 *    review detail says so (`codeHeld`) and carries the card's run lines for the web (SEC-R1-01, -02);
 *  - the run lines reveal their paths the way the wire redacts them (J28, SEC-R1-04).
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { reviewSandbox, type ApplyReviewEntry, type ProjectRuns } from "../src/agent/sandbox/review/apply-review.js";
import type { QuietSandboxCopy } from "../src/agent/sandbox/manager.js";
import { revealForWire } from "../src/agent/service/detail-reveal.js";
import { applyCounts, sandboxApplyReviewCard } from "../src/agent/service/cards-sandbox.js";
import { createPromptBroker } from "../src/agent/service/prompt-broker.js";
import { chosenEntries, createSandboxApply } from "../src/agent/service/sandbox-apply.js";
import { applySandboxCopy } from "../src/agent/service/sandbox-control.js";
import { PNG, both, dropEnv, husky, modified, probeEnv, put, type ProbeEnv } from "./helpers/review-j0-probes.js";

let saved: string | undefined;
beforeEach(() => {
  saved = process.env.HOME;
});
afterEach(() => {
  if (saved === undefined) delete process.env.HOME;
  else process.env.HOME = saved;
});

async function reviewIn(setup: (env: ProbeEnv) => Promise<void>): Promise<Awaited<ReturnType<typeof reviewSandbox>>> {
  const env = await probeEnv();
  try {
    process.env.HOME = env.base;
    await setup(env);
    return await reviewSandbox(env.root, env.copy);
  } finally {
    await dropEnv(env);
  }
}

const entryAt = (entries: readonly ApplyReviewEntry[], rel: string): ApplyReviewEntry => {
  const found = entries.find((entry) => entry.path === rel);
  if (found === undefined) throw new Error(`no entry ${rel}: ${entries.map((entry) => `${entry.path} ${entry.group}`).join("; ")}`);
  return found;
};

/** The finding's fixture: husky runs lint-staged with a quoted option (unmodelled), whose config runs lib/check.js. */
async function unmodelledHook(env: ProbeEnv): Promise<void> {
  await husky(env, 'npx lint-staged "--quiet" --config ls.json');
  await both(env, "ls.json", '{"*.js":"node lib/check.js"}\n');
  await modified(env, "lib/check.js");
  await modified(env, "src/app.ts", "export const a = 1;\n", "export const a = 2;\n");
}

const HELD: ProjectRuns = { unreadable: [".husky/pre-commit"], git: ".husky", install: undefined };
const OPEN: ProjectRuns = { unreadable: [], git: undefined, install: undefined };
const entry = (index: number, group: ApplyReviewEntry["group"]): ApplyReviewEntry => ({ index, path: `f${index}`, kind: "added", bytes: 1, sha256: "a".repeat(64), group, flags: [], riskyLines: [] });

describe("J29: an unreadable hook source holds code out of the main option (SEC-R1-01)", () => {
  it("the finding's fixture: lib/check.js and src/app.ts are code and the main option leaves them out", async () => {
    const { entries, runs } = await reviewIn(unmodelledHook);
    expect(runs.unreadable).toEqual([".husky/pre-commit"]);
    expect(entryAt(entries, "lib/check.js").group).toBe("code");
    expect(entryAt(entries, "src/app.ts").group).toBe("code");
    expect(chosenEntries(entries, { value: "apply-normal" }, runs).map((chosen) => chosen.path)).toEqual([]);
    expect(chosenEntries(entries, { value: "apply-code" }, runs).map((chosen) => chosen.path).sort()).toEqual(["lib/check.js", "src/app.ts"]);
    const card = sandboxApplyReviewCard(applyCounts(entries), runs);
    expect(card.options.map((option) => [option.value, option.label.es, option.tone ?? "-"])).toEqual([
      ["cancel", "Cancelar", "-"],
      ["apply-code", "Aplicar también 2 archivos de código", "danger"],
    ]);
    expect(card.defaultValue).toBe("cancel");
  });

  it("with media, the main option counts and writes the media only; the code option adds the code", () => {
    const entries = [entry(0, "code"), entry(1, "media"), entry(2, "media"), entry(3, "flagged")];
    const card = sandboxApplyReviewCard(applyCounts(entries), HELD);
    expect(card.options.map((option) => [option.value, option.label.es, option.tone ?? "-"])).toEqual([
      ["cancel", "Cancelar", "-"],
      ["apply-normal", "Aplicar 2 archivos", "-"],
      ["apply-code", "Aplicar también 1 archivo de código", "danger"],
      ["apply-flagged", "Aplicar también 1 señalado y el código", "danger"],
    ]);
    expect(card.options.map((option) => option.label.en)).toEqual(["Cancel", "Apply 2 files", "Also apply 1 code file", "Also apply 1 flagged file and the code"]);
    const paths = (value: string): string[] => chosenEntries(entries, { value }, HELD).map((chosen) => chosen.path);
    expect(paths("apply-normal")).toEqual(["f1", "f2"]);
    expect(paths("apply-code")).toEqual(["f0", "f1", "f2"]);
    expect(paths("apply-flagged")).toEqual(["f0", "f1", "f2", "f3"]);
  });

  it("with every source read, nothing changes: the main option writes code and media, no code option", () => {
    const entries = [entry(0, "code"), entry(1, "media")];
    const card = sandboxApplyReviewCard(applyCounts(entries), OPEN);
    expect(card.options.map((option) => option.value)).toEqual(["cancel", "apply-normal"]);
    expect(chosenEntries(entries, { value: "apply-normal" }, OPEN).map((chosen) => chosen.path)).toEqual(["f0", "f1"]);
    expect(chosenEntries(entries, { value: "apply-code" }, OPEN)).toEqual([]);
  });
});

describe("the service: the held code and the run lines reach the review detail (SEC-R1-01, -02)", () => {
  let env: ProbeEnv;
  beforeEach(async () => {
    env = await probeEnv();
  });
  afterEach(async () => {
    await dropEnv(env);
  });

  function rig() {
    const broker = createPromptBroker();
    const copy = { root: env.copy, whileQuiescent: async (work: () => Promise<unknown>) => ({ ok: true, value: await work() }) } as unknown as QuietSandboxCopy;
    const changes = { note: () => undefined, settled: async () => undefined };
    const apply = createSandboxApply({
      root: env.root, scope: { kind: "project", pid: "p1" }, copy: () => copy, busy: () => false, closed: () => false,
      open: (request) => {
        const opened = broker.open(request);
        return { id: opened.prompt.id, resolution: opened.result };
      },
      apply: (target, review) => applySandboxCopy({ root: env.root, copy: target, expected: review.expected, onlyPaths: review.onlyPaths, changes, busy: () => false }),
      info: () => undefined,
    });
    return { broker, apply };
  }

  it("apply-normal writes the media only; apply-code writes the code too", async () => {
    await unmodelledHook(env);
    await put(env.copy, "public/logo.png", PNG);
    const r = rig();
    const outcome = await r.apply.review();
    if (outcome.status !== "awaiting-consent") throw new Error(outcome.status);
    const prompt = r.broker.pending().find((pending) => pending.id === outcome.promptId);
    const detail = prompt?.detail?.applyReview;
    expect(detail?.codeHeld).toBe(true);
    expect(detail?.runLines.map((line) => line.es)).toEqual([
      "freevibe no pudo leer .husky/pre-commit: no sabe qué ejecuta tu proyecto por su cuenta.",
      "Tu proyecto ejecuta código por su cuenta al usar git (.husky): puede ejecutar estos archivos sin que se lo pidas.",
    ]);
    expect(r.broker.answer(outcome.promptId, { value: "apply-normal" }, { id: "tab", kind: "web" })).toEqual({ ok: true });
    await outcome.done;
    expect(await readFile(path.join(env.root, "public/logo.png")).then(() => true, () => false)).toBe(true);
    expect(await readFile(path.join(env.root, "lib/check.js"), "utf8")).not.toContain("child_process");
    expect(await readFile(path.join(env.root, "src/app.ts"), "utf8")).toBe("export const a = 1;\n");
  });

  it("a project with every source read: codeHeld is false and the run line is the mechanism", async () => {
    await husky(env, "npm test");
    await modified(env, "src/app.ts", "export const a = 1;\n", "export const a = 2;\n");
    const r = rig();
    const outcome = await r.apply.review();
    if (outcome.status !== "awaiting-consent") throw new Error(outcome.status);
    const detail = r.broker.pending().find((pending) => pending.id === outcome.promptId)?.detail?.applyReview;
    expect(detail?.codeHeld).toBe(false);
    expect(detail?.runLines.map((line) => line.es)).toEqual(["Tu proyecto ejecuta código por su cuenta al usar git (.husky): puede ejecutar estos archivos sin que se lo pidas."]);
  });
});

describe("the run lines reveal their paths as the wire redacts them (J28, SEC-R1-04)", () => {
  const SECRET = "fv-secret-0123456789abcdef";
  const redactor = { redact: (text: string): string => text.replace(/fv-secret-[0-9a-f]{16}/gu, "[oculto]") };
  const split = `tools/${SECRET.slice(0, 9)}\u200B${SECRET.slice(9)}.sh`;
  const bare = (text: string): string => text.replace(/⟨U\+[0-9A-F]{4,6}⟩/gu, "").replace(/[\p{Cf}\p{Cc}]/gu, "");

  it("a key split by a zero-width character in an unreadable source or a mechanism leaves redacted", () => {
    const runs: ProjectRuns = { unreadable: [split], git: split, install: split };
    const card = sandboxApplyReviewCard(applyCounts([entry(0, "code")]), runs, (text) => revealForWire(text, redactor));
    for (const line of card.body) {
      for (const text of [line.es, line.en]) {
        expect(bare(text)).not.toContain(SECRET);
        expect(text).not.toContain(SECRET.slice(9));
      }
    }
  });

  it("without a wire reveal the paths are still spelled out (revealInvisible)", () => {
    const card = sandboxApplyReviewCard(applyCounts([entry(0, "code")]), { unreadable: ["a\u202Eb.sh"], git: undefined, install: undefined });
    expect(card.body[1]?.es).toContain("a⟨U+202E⟩b.sh");
  });
});
