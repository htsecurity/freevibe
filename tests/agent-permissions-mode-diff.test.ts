/**
 * Ask and Auto against base 474366b (slice C rebuild, 2026-12-07): for every row of the Full corpus,
 * the base's decisions and labels are a fixture (tests/fixtures/full-mode-base-decisions.json, made
 * from a 474366b build; review round 3 added the rounds 2 and 3 rows, and the test checks it covers
 * the whole corpus). Nothing that asked at base may run now in Ask or Auto, and no red or network
 * label may be lost, no level may drop, and no command may become grantable (offer "don't ask again"),
 * except the rows listed with their reason.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { classifyCommand } from "../src/agent/permissions/classify.js";
import { createGrantStore } from "../src/agent/permissions/grants.js";
import { commandDecision } from "../src/agent/permissions/policy.js";
import type { HostExecutor } from "../src/agent/sandbox/types.js";
import type { HostToolContext, PermissionMode, Redactor } from "../src/agent/types.js";

const ROOT = "/fake-project-root";
const PACKAGES = new Set(["vitest", "typescript", "eslint", "prettier", "tsup"]);
const passthrough: Redactor = { redact: (text) => text, redactCommandOutput: (text) => text, longestSecret: 0 };
const executor: HostExecutor = { kind: "host", root: ROOT, shellLabel: "bash", run: () => Promise.reject(new Error("never runs")) };
const context = (mode: PermissionMode): HostToolContext => ({ root: ROOT, signal: new AbortController().signal, mode, outBudgetChars: 8_000, redactor: passthrough, executor });

const rowSchema = z.tuple([z.string(), z.string(), z.string(), z.number(), z.number(), z.number(), z.number(), z.number()]);
const BASE = z.object({ note: z.string(), rows: z.record(z.string(), rowSchema) })
  .parse(JSON.parse(readFileSync(new URL("./fixtures/full-mode-base-decisions.json", import.meta.url), "utf8"))).rows;

/**
 * Hidden at base only because 474366b treated an interpreter named in any later segment (after `&&` or
 * `;`) as code fed on a pipe; slice C reads only real pipes and stdin. They still ask everywhere; the
 * two `&&` chains can now be granted for the session (a choice the user makes on the card).
 */
const HIDDEN_DROPPED = new Set(["export -n FOO; node x.js", "cd src && node a.js", "cd ~ && bash x.sh"]);
/**
 * No longer project tasks (slice C review M1: `@file` arguments, flags off pytest's and cargo's safe
 * lists, a path outside the project), so Auto after a write asks with the ordinary card instead of the
 * dirty card. They asked at base and ask now.
 */
const DIRTY_CARD_DROPPED = new Set([
  "python3 -m pytest @args.txt", "pytest --import-mode=importlib", "pytest @/tmp/a", "pytest --pyargs os", "pytest @/tmp/args.txt",
  "pytest @args.txt", "python3 -m pytest @/tmp/a", "npm test -- @/tmp/a", "cargo test -Zunstable-options",
  "pytest --cov-report xml:/abs/cov.xml", "pytest @/abs/args.txt",
  // The audit rows of tests/agent-permissions-task-args.test.ts (added in review round 1): they RAN in
  // Auto at base (the audit's holes) and ask now, so after a write they get the ordinary card.
  "npm test -- --reporter-options output=/abs/x.xml", "go test ./... -args out=/abs/x", "cargo test -- out=/abs",
  "pytest --pdbcls=mod:attr", "pytest --import-mode=importlib --deselect x", "go test -ldflags=-extldflags=-static ./...",
  // Review round 2 (C-BYP-8, URL-shaped passed-through words) and round 3 (`@` words, value pieces outside
  // the project, a `file:line` filter's look-alikes; bun test takes no `file:line`): Auto ran them at base.
  "npm test -- http:evil.example/x.ts", "npm test -- jsr:evil/mod", "npm test -- npm:evil-pkg", "pnpm test -- github:evil/repo",
  "bun test jsr:evil/mod", "pytest -k @args.txt", "pytest -m @x", "npm test -- src/a=/abs", "npm test -- src/a.ts:/etc/x",
  "npm test -- src/a,/abs", "pnpm test -- src/x=/tmp/y", "yarn test -- src/a.ts,/abs/b.ts", "bun test src/a=/abs", "pytest tests/a.py:/abs",
  "npm test -- jsr:42", "npm test -- localhost:3000", "npm test -- http:42", "npm test -- a.test.ts:", "npm test -- a.test.ts:42:1",
  "npm test -- node:fs", "bun test a.test.ts:42", "npm test -- --x.y:1", "npm test -- -x.y:1",
]);

/** run < ask < refuse: how much a decision lets through. */
const openness = (decision: string): number => (decision.startsWith("run") ? 0 : decision.startsWith("refuse") ? 2 : 1);

const LEVELS = ["auto", "other", "amber", "red"];

function now(command: string): readonly [string, string, string, number, number, number, number, number] {
  const classification = classifyCommand(command, { shell: "bash", root: ROOT, projectPackages: PACKAGES });
  const decide = (mode: PermissionMode, projectChanged: boolean): string => {
    const decision = commandDecision({ context: context(mode), command, classification, grants: createGrantStore(), projectChanged });
    return decision.kind === "ask" && decision.afterChanges === true ? "ask+afterChanges" : decision.kind;
  };
  return [
    decide("ask", false), decide("auto", false), decide("auto", true),
    classification.level === "red" ? 1 : 0, classification.network ? 1 : 0, classification.runsHiddenCommand ? 1 : 0,
    classification.grantable ? 1 : 0, LEVELS.indexOf(classification.level),
  ];
}

describe("Ask and Auto against base 474366b over the Full corpus", () => {
  const rows = Object.entries(BASE);

  it("covers the whole corpus", () => {
    expect(rows.length).toBeGreaterThan(1_500);
    const corpus = z.array(z.object({ command: z.string() }))
      .parse(JSON.parse(readFileSync(new URL("./fixtures/full-mode-corpus.json", import.meta.url), "utf8")));
    expect(corpus.filter((row) => !Object.hasOwn(BASE, row.command)).map((row) => row.command)).toEqual([]);
  });

  it.each(rows)("%j: nothing runs that asked, no label lost, nothing newly grantable", (command, base) => {
    const [ask, autoClean, autoDirty, red, network, hidden, grantable, level] = now(command);
    expect(openness(ask)).toBeGreaterThanOrEqual(openness(base[0]));
    expect(openness(autoClean)).toBeGreaterThanOrEqual(openness(base[1]));
    expect(openness(autoDirty)).toBeGreaterThanOrEqual(openness(base[2]));
    expect(red).toBeGreaterThanOrEqual(base[3]);
    expect(network).toBeGreaterThanOrEqual(base[4]);
    expect(level).toBeGreaterThanOrEqual(base[7]);
    if (!HIDDEN_DROPPED.has(command)) expect(hidden).toBeGreaterThanOrEqual(base[5]);
    if (!HIDDEN_DROPPED.has(command)) expect(grantable).toBeLessThanOrEqual(base[6]);
    if (!DIRTY_CARD_DROPPED.has(command) && base[2] === "ask+afterChanges") expect(autoDirty).toBe("ask+afterChanges");
  });
});
