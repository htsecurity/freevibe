/**
 * The parity gate (web spec §4, §11 S9). It fails when:
 *  (a) a HELP_COMMANDS id has no WEB_PARITY entry, or a terminal-only entry has no reason;
 *  (b) a Notice kind, SandboxFailure kind or PromptKind has no web renderer (typed records, so `tsc` fails
 *      on a new kind, plus the runtime lists the client uses);
 *  (c) dispatchSlash cannot route an id;
 *  (d) a P-row's API path is not in the plane's route table;
 *  and the parity report finds an `=`/`≈` row with no Playwright test tagged `@Pnn` for it (S9a-R2-05: a
 *  vitest file never proves a web row; prose never counts;
 *  with `--results`, only a tagged test that ran and passed counts: S9a-R1-02).
 * Rows whose slice has not joined this branch, or whose part of a slice is not built (scripts/parity-rows.json
 * `pendingJoin`), are skipped by (d) and the report until they are, and stay pending even when a test names
 * them. S9's own gate (`pnpm parity:s9`: the Playwright suite with JSON results, then `--slice S9 --strict`)
 * stays red until S9b lands (S9a-R1-01).
 * Case (e), the type-ahead mirror, is tests/e2e/typeahead.spec.ts' own.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { SandboxFailure } from "../src/agent/sandbox/types.js";
import { SANDBOX_COPY, sandboxFailureText } from "../src/agent/service/copy-sandbox.js";
import { HELP_COMMAND_IDS, WEB_PARITY } from "../src/agent/service/parity.js";
import type { PromptKind } from "../src/agent/service/prompt-broker.js";
import { dispatchSlash } from "../src/agent/service/slash-dispatch.js";
import type { Notice } from "../src/agent/types.js";
import { PLANE_ROUTES } from "../src/web/plane.js";
import { AGENT_NOTICE_KINDS, noticeTone } from "../web/project/notice-tone.js";
import { FAILURE_KINDS, failureActions } from "../web/project/sandbox-model.js";
// @ts-expect-error -- a plain ESM script without types; its shape is checked below.
import { parityReport } from "../scripts/parity-report.mjs";

interface Row {
  readonly id: string;
  readonly status: string;
  readonly slice: string;
  readonly api: readonly { readonly method: string; readonly path: string; readonly joinsWith?: string }[];
}
interface RowsFile {
  readonly rows: readonly Row[];
  readonly pendingJoin: Readonly<Record<string, string | readonly string[]>>;
}
interface ReportRow extends Row {
  readonly files: readonly string[];
  readonly covered: boolean;
  readonly pending: boolean;
}
interface Report {
  readonly rows: readonly ReportRow[];
  readonly missing: readonly Row[];
  readonly checkedResults: boolean;
  readonly sliceGate?: { readonly slice: string; readonly open: readonly ReportRow[]; readonly items: readonly string[] };
}
interface ReportOptions {
  readonly results?: readonly string[];
  readonly files?: readonly string[];
  readonly slice?: string;
  readonly data?: RowsFile;
}
const report = (options: ReportOptions = {}): Report => parityReport(options) as Report;

const data = JSON.parse(readFileSync(join(import.meta.dirname, "..", "scripts", "parity-rows.json"), "utf8")) as RowsFile;
/** The S9 rows the S9b part of the slice built (the S9 split of fix round 1). */
const S9B_ROWS = ["P50", "P56", "P59", "P61", "P62", "P63", "P64", "P66", "P67", "P87"] as const;

function pendingIds(): ReadonlySet<string> {
  return new Set(Object.entries(data.pendingJoin).flatMap(([slice, value]) => (Array.isArray(value) ? value : data.rows.filter((row) => row.slice === slice).map((row) => row.id))));
}

/** Every Notice kind (tsc fails here when one is added). */
const NOTICE_KINDS: Readonly<Record<Notice["kind"], true>> = {
  "no-tools-used": true, "suggest-model-switch": true, pruned: true, "length-cut": true, "silent-truncation": true, "loop-detected": true,
  retrying: true, landing: true, escalated: true, "provider-switch": true, "near-quota": true, "context-full": true, "premium-window": true,
  waiting: true, "advisor-unavailable": true, "sandbox-lost": true, "chat-only": true, "fork-tool-call": true,
};

/** One sample of every SandboxFailure kind (tsc fails here when one is added). */
const FAILURES: Readonly<Record<SandboxFailure["kind"], SandboxFailure>> = {
  "no-engine": { kind: "no-engine" },
  "engine-stopped": { kind: "engine-stopped", engine: "colima-freevibe" },
  "remote-engine": { kind: "remote-engine" },
  "image-missing": { kind: "image-missing" },
  "image-mismatch": { kind: "image-mismatch" },
  "unsupported-arch": { kind: "unsupported-arch", arch: "x64" },
  probe: { kind: "probe", item: "P7" },
  "unattended-unavailable": { kind: "unattended-unavailable", why: "tier" },
  lost: { kind: "lost", reason: "vm-stopped" },
  folder: { kind: "folder", reason: "home" },
  "copy-too-large": { kind: "copy-too-large", files: 10, bytes: 1024 },
  "copy-changed": { kind: "copy-changed" },
  "disk-space": { kind: "disk-space", freeBytes: 1024 },
  busy: { kind: "busy", runId: "r1" },
  "vm-busy": { kind: "vm-busy", runId: "r1" },
};

/** Every prompt kind (tsc fails here when one is added); the web draws each from its CardSpec. */
const PROMPT_KINDS: Readonly<Record<PromptKind, true>> = {
  "permission/file": true, "permission/command": true, "permission/web": true, "permission/mcp": true,
  "question/repeating": true, "question/markup-leak": true, "question/quota": true, "question/spend-checkpoint": true, "question/model-failed": true,
  "consent/full-mode": true, "consent/accept-all": true, "consent/paid-model": true, "consent/unknown-price": true, "consent/trust-folder": true, "consent/home-folder": true, "consent/refused-folder": true,
  "confirm/undo": true, "confirm/undo-overwrite": true, "confirm/sandbox-resume": true, "confirm/sandbox-apply": true, "confirm/sandbox-reset": true, "confirm/vm-stop": true,
  "confirm/provider-test": true, "confirm/local-setup": true, "confirm/catalog-update": true, "confirm/configure-apply": true, "confirm/ide-apply": true,
  "confirm/plan-apply": true, "confirm/key-remove": true, "confirm/shutdown": true, "confirm/token-rotate": true,
};

describe("the parity rows", () => {
  it("are the 113 rows of §4, each in exactly one slice, with the spec's tally", () => {
    const ids = data.rows.map((row) => row.id);
    expect(ids).toHaveLength(113);
    expect(new Set(ids).size).toBe(113);
    for (const row of data.rows) expect(["S1", "S4", "S5", "S6", "S7", "S8", "S9"]).toContain(row.slice);
    const count = (status: string): number => data.rows.filter((row) => row.status === status).length;
    expect({ same: count("="), gesture: count("≈"), partial: count("partial"), terminal: count("terminal-only"), pages: count("page"), webOnly: count("web-only") })
      .toEqual({ same: 86, gesture: 14, partial: 2, terminal: 4, pages: 6, webOnly: 1 });
  });

  it("every = and ≈ row of a joined slice has a test tagged for it (scripts/parity-report.mjs)", () => {
    const made = report();
    expect(made.missing.map((row) => row.id)).toEqual([]);
    for (const row of made.rows.filter((candidate) => candidate.covered)) expect(row.files.length).toBeGreaterThan(0);
    // The S9a rows and, since S9b joined, the S9b rows are covered by tagged tests; none is left pending.
    for (const id of ["P52", "P53", "P54", "P57", "P58", "P60", "P65", "P110", ...S9B_ROWS]) expect({ id, covered: made.rows.find((row) => row.id === id)?.covered }).toEqual({ id, covered: true });
    expect([...pendingIds()].filter((id) => data.rows.find((row) => row.id === id)?.slice === "S9")).toEqual([]);
  });

  it("S6, S7 and S8 have joined: no slice is pending, so every = and ≈ row is gated (PAR-GATE)", () => {
    expect(data.pendingJoin).toEqual({});
    expect([...pendingIds()]).toEqual([]);
  });

  it("S9b has joined: no row of it is pending, and each one is proven by a browser test (S9a-R2-05)", () => {
    expect(data.pendingJoin.S9b).toBeUndefined();
    const made = report();
    for (const id of S9B_ROWS) expect({ id, e2e: made.rows.find((row) => row.id === id)?.files.some((file) => file.includes("e2e/")) }).toEqual({ id, e2e: true });
  });

  it("S9's own gate stays red until its open items are done: no row is open since S9b, the items are listed (S9a-R1-01)", () => {
    const gate = report({ slice: "S9" }).sliceGate;
    expect(gate?.open.map((row) => row.id)).toEqual([]);
    expect(gate?.items.length).toBeGreaterThan(0);
  });

  it("S9's open items name every final-acceptance step of §11 that has not been run (S9a-R2-01)", () => {
    const items = report({ slice: "S9" }).sliceGate?.items ?? [];
    const steps = ["`freevibe web` opens the browser signed in", "native folder dialog", "one approved file edit and one approved command", "reload while a card is open",
      "`npm test` inside, diff, apply, off", "también está abierto", "two-user manual test"];
    for (const step of steps) expect({ step, listed: items.some((item) => item.startsWith("Final acceptance") && item.includes(step)) }).toEqual({ step, listed: true });
    expect(items.some((item) => item.includes("only TUI change"))).toBe(true);
  });
});

describe("the parity report counts tags, never prose (S9a-R1-02)", () => {
  const dir = mkdtempSync(join(tmpdir(), "fv-parity-"));
  const root = join(import.meta.dirname, "..");
  const write = (name: string, text: string): string => {
    const file = join(dir, name);
    writeFileSync(file, text);
    return file;
  };
  const row = (made: Report, id: string): ReportRow | undefined => made.rows.find((candidate) => candidate.id === id);

  it("a sentence naming a row does not cover it; an @ tag does", () => {
    const prose = write("prose.test.ts", 'it("P57 is not covered here, nor P110", () => {});\n');
    expect(row(report({ files: [prose] }), "P57")?.covered).toBe(false);
    const tagged = write("tagged.test.ts", 'it("@P57 the switch", () => {});\n');
    expect(row(report({ files: [tagged] }), "P57")?.covered).toBe(true);
  });

  it("a tag counts only in a test or describe title, or a Playwright tag option, of a test that runs", () => {
    const notRun = write("not-run.test.ts", [
      "// @P57 a comment",
      "/* @P58 a block comment */",
      'it.todo("@P60 later");',
      'test.skip("@P65 skipped", () => {});',
      'test.fixme("@P110 broken", () => {});',
      'describe.skip("@P54 skipped suite", () => { it("runs", () => {}); });',
      'const note = "@P52 in a string";',
    ].join("\n"));
    const none = report({ files: [notRun] });
    expect(["P57", "P58", "P60", "P65", "P110", "P54", "P52"].filter((id) => row(none, id)?.covered)).toEqual([]);
    const run = write("run.test.ts", [
      'describe("@P57 suite", () => { it("runs", () => {}); });',
      'test("option", { tag: ["@P58", "@P60"] }, async () => {});',
      'test.describe("in describe", { tag: "@P65" }, () => {});',
      "it(`template @P110 ${1}`, () => {});",
    ].join("\n"));
    const some = report({ files: [run] });
    expect(["P57", "P58", "P60", "P65", "P110"].filter((id) => row(some, id)?.covered)).toEqual(["P57", "P58", "P60", "P65", "P110"]);
  });

  it("a pending row stays pending even when a test is tagged for it", () => {
    // A synthetic copy of the rows where S6 has not joined yet (pending as a whole); every slice has joined for real.
    const synthetic: RowsFile = { ...data, pendingJoin: { S6: "parallel slice: joins at integration" } };
    const tagged = write("pending.test.ts", 'it("@P03 the panel", () => {});\n');
    expect(row(report({ files: [tagged], data: synthetic }), "P03")).toMatchObject({ covered: false, pending: true });
    expect(row(report({ files: [tagged] }), "P03")).toMatchObject({ covered: true, pending: false });
  });

  it("with results, a tagged test that is todo, skipped or failed proves nothing; a passing one does", () => {
    const playwright = write("e2e-status.json", JSON.stringify({ config: { rootDir: join(root, "tests", "e2e") }, suites: [{ file: "fake.spec.ts", title: "fake.spec.ts", specs: [
      { title: "@P57 todo", ok: true, tests: [{ status: "skipped" }] }, { title: "@P58 skipped", ok: true, tests: [{ status: "skipped" }] },
      { title: "@P60 failed", ok: false, tests: [{ status: "unexpected" }] }, { title: "suite @P65 passes", ok: true, tests: [{ status: "expected" }] },
    ] }] }));
    const made = report({ results: [playwright] });
    expect(made.checkedResults).toBe(true);
    expect(["P57", "P58", "P60", "P65"].map((id) => [id, row(made, id)?.covered])).toEqual([["P57", false], ["P58", false], ["P60", false], ["P65", true]]);
  });

  it("only a Playwright spec proves a web row: an HTTP-only, service or TUI vitest file never does (§4 gate, S9a-R2-05)", () => {
    const vitest = write("vitest.json", JSON.stringify({ testResults: ["web-api-fake", "service-fake", "controller-fake", "app-fake", "tui-fake"].map((name, index) => ({
      name: join(root, "tests", `${name}.test.ts`), assertionResults: [{ fullName: `@P${["57", "58", "60", "65", "110"][index]} passes`, status: "passed" }],
    })).concat([{ name: join(root, "tests", "e2e", "live-agent.test.ts"), assertionResults: [{ fullName: "@P54 a vitest file under e2e", status: "passed" }] }]) }));
    const made = report({ results: [vitest] });
    expect(["P57", "P58", "P60", "P65", "P110", "P54"].filter((id) => row(made, id)?.covered)).toEqual([]);
    // The static scan reads the same suite: a vitest file's tag is never listed for a row.
    for (const candidate of report().rows) expect({ id: candidate.id, files: candidate.files.filter((file) => !/^tests\/e2e\/.+\.spec\.ts$/u.test(file)) }).toEqual({ id: candidate.id, files: [] });
  });

  it("Playwright results count a test that passed (or passed on a retry), never one that failed or was skipped", () => {
    const playwright = write("e2e.json", JSON.stringify({ config: { rootDir: join(root, "tests", "e2e") }, suites: [{ file: "fake.spec.ts", title: "fake.spec.ts", specs: [], suites: [{ title: "@P110 suite", specs: [
      { title: "passes", ok: true, tests: [{ status: "expected" }] },
    ] }, { title: "other", specs: [
      { title: "@P57 flaky", ok: true, tests: [{ status: "flaky" }] },
      { title: "@P58 fails", ok: false, tests: [{ status: "unexpected" }] },
      { title: "@P60 skipped", ok: true, tests: [{ status: "skipped" }] },
    ] }] }] }));
    const made = report({ results: [playwright] });
    expect(["P110", "P57", "P58", "P60"].map((id) => [id, row(made, id)?.covered])).toEqual([["P110", true], ["P57", true], ["P58", false], ["P60", false]]);
  });

  it("Playwright results read a tag given as an option (the JSON reporter lists it in spec.tags, without its @)", () => {
    const playwright = write("e2e-tags.json", JSON.stringify({ config: { rootDir: join(root, "tests", "e2e") }, suites: [{ file: "fake.spec.ts", title: "fake.spec.ts", specs: [
      { title: "the core loop", tags: ["P01", "P11"], ok: true, tests: [{ status: "expected" }] },
      { title: "fails", tags: ["P02"], ok: false, tests: [{ status: "unexpected" }] },
    ] }] }));
    const made = report({ results: [playwright] });
    expect(["P01", "P11", "P02"].map((id) => [id, row(made, id)?.covered])).toEqual([["P01", true], ["P11", true], ["P02", false]]);
  });

  it("removes its scratch files", () => {
    rmSync(dir, { recursive: true, force: true });
  });
});

describe("(a) WEB_PARITY", () => {
  it("has an entry for every HELP_COMMANDS id, and a reason for every terminal-only one", () => {
    expect(Object.keys(WEB_PARITY).sort()).toEqual([...HELP_COMMAND_IDS].sort());
    for (const id of HELP_COMMAND_IDS) if (WEB_PARITY[id].web === "terminal-only") expect(WEB_PARITY[id].reason?.es.trim()).toBeTruthy();
  });
});

describe("(b) every kind has a web renderer", () => {
  it("every agent Notice kind has the client's tone", () => {
    for (const kind of Object.keys(NOTICE_KINDS)) {
      expect(AGENT_NOTICE_KINDS).toContain(kind);
      expect(["info", "warn", "error"]).toContain(noticeTone({ kind }));
    }
  });

  it("every SandboxFailure kind has its sentence in both languages and its card on the switch", () => {
    expect([...FAILURE_KINDS].sort()).toEqual(Object.keys(FAILURES).sort());
    for (const [kind, failure] of Object.entries(FAILURES)) {
      expect(failure.kind).toBe(kind);
      const text = sandboxFailureText(failure);
      expect(text.es.trim()).toBeTruthy();
      expect(text.en.trim()).toBeTruthy();
      expect(failureActions({ status: "failed", kind: failure.kind, text })).toBeDefined();
    }
    expect(SANDBOX_COPY.offline.es).toBeTruthy();
  });

  it("every PromptKind is a broker kind the client receives as a card", () => {
    // The client draws any card from its CardSpec; the kinds with structured detail have their own views.
    expect(Object.keys(PROMPT_KINDS)).toHaveLength(31);
    for (const kind of ["permission/file", "permission/command", "permission/web", "permission/mcp", "confirm/sandbox-apply", "confirm/sandbox-reset"]) expect(Object.keys(PROMPT_KINDS)).toContain(kind);
    const cardDetail = readFileSync(join(import.meta.dirname, "..", "web", "project", "card-detail.ts"), "utf8");
    for (const kind of ["permission/command", "permission/file", "permission/mcp", "confirm/sandbox-apply", "confirm/sandbox-reset"]) expect(cardDetail).toContain(`"${kind}"`);
  });
});

describe("(c) dispatchSlash", () => {
  it("routes every id", () => {
    for (const id of HELP_COMMAND_IDS) {
      const outcome = dispatchSlash(id, "");
      expect(outcome.id).toBe(id);
      expect(["action", "panel", "card", "terminal-only", "refused"]).toContain(outcome.kind);
    }
  });
});

describe("(d) every P-row's API path is in the plane's route table", () => {
  const SAMPLE_PID = "0123456789abcdef";
  /** A 22-character id, the shape of queue items and prompt ids. */
  const SAMPLE_ID = "AbCdEfGhIjKlMnOpQrSt_-";
  /** A provider id (the plane's [a-z0-9][a-z0-9-]{0,63}): lowercase, no `_`. */
  const SAMPLE_PROVIDER = "groq";
  const concrete = (path: string): string =>
    path.replace(/:pid\b/gu, SAMPLE_PID).replace(/(\/providers\/):id\b/gu, `$1${SAMPLE_PROVIDER}`).replace(/:[A-Za-z]+\b/gu, SAMPLE_ID);
  const served = (method: string, path: string): boolean => {
    const candidates = [`/app/api${concrete(path)}`, `/app/api/projects/${SAMPLE_PID}${concrete(path)}`];
    return PLANE_ROUTES.some((route) => route.method === method && candidates.some((candidate) => (typeof route.path === "string" ? route.path === candidate : route.path.test(candidate))));
  };

  it("for the rows of the joined slices", () => {
    const pending = pendingIds();
    const missing = data.rows
      .filter((row) => !pending.has(row.id) && (row.status === "=" || row.status === "≈"))
      .flatMap((row) => row.api
        // A call served by a slice that has not joined yet (P82's shutdown is S8's) waits for it.
        .filter((call) => !(call.joinsWith !== undefined && call.joinsWith in data.pendingJoin) && !call.path.includes("*") && !served(call.method, call.path))
        .map((call) => `${row.id} ${call.method} ${call.path}`));
    expect(missing).toEqual([]);
  });
});
