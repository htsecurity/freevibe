/**
 * The parity report (web spec §4 gate, §11 S9): every `=` and `≈` row of scripts/parity-rows.json and the
 * tests that cover it. A test covers a row only through an `@Pnn` tag in the title of an `it`, `test` or
 * `describe` call, or in a Playwright `{ tag }` option; a bare `P07` in prose, a tag in a comment or in a
 * string elsewhere, and a todo, skip or fixme test never count, so a sentence saying a row is not covered
 * cannot cover it (S9a-R1-02). Only the Playwright suite counts (tests/e2e/*.spec.ts): §4's gate is "one
 * Playwright test per P-row marked = or ≈", so an HTTP-only, service, controller or TUI vitest file (and a
 * vitest file under tests/e2e) never proves that the browser draws a row (S9a-R2-05).
 *
 * With `--results <file>` (a `vitest --reporter=json` or Playwright `--reporter=json` output, repeatable)
 * a row counts only when a test carrying its tag ran and passed: a tagged test that is todo, skipped or
 * failed proves nothing. Rows listed in `pendingJoin` (a slice that has not joined, or the explicit list
 * of a slice part not built yet) are pending even when a test names them: the row's screen does not
 * exist yet. `--strict` exits 1 when a row that is not pending has no (passing) test.
 *
 * `--slice S9` reports one slice's own gate: every one of its rows must be covered and none pending; it
 * prints the slice's open items (`openItems` in parity-rows.json) and, with `--strict`, exits 1 while
 * any is left. S9 is red by design until S9b lands (S9a-R1-01).
 *
 *   node scripts/parity-report.mjs [--results vitest.json] [--results e2e.json] [--slice S9] [--strict]
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const ROW_TAG = /(?<![A-Za-z0-9])@(P\d{2,3})(?![0-9])/g;
const CHECKED = new Set(["=", "≈"]);
/** The Playwright suite: the only proof that the browser draws a row (§4 gate). */
const CLIENT_SUITE = /^tests\/e2e\/.+\.spec\.ts$/;
/** Playwright test statuses that mean it ran and passed (a flaky test passed on a retry). */
const PLAYWRIGHT_PASSED = new Set(["expected", "flaky"]);
/** The calls that declare a test or a group of tests, and the modifiers that mean it does not run. */
const TEST_CALLS = new Set(["it", "test", "describe"]);
const NOT_RUN = new Set(["todo", "skip", "fixme"]);

const relativeFile = (file) => relative(root, file).split(sep).join("/");
const tagsIn = (text) => [...text.matchAll(ROW_TAG)].map((match) => match[1]);
const isClientSuite = (file) => CLIENT_SUITE.test(file);

function testFiles(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "fixtures" ? [] : testFiles(path);
    return /\.(test|spec)\.ts$/.test(name) && isClientSuite(relativeFile(path)) ? [path] : [];
  });
}

/** The callee's names, `test.describe.skip` → ["test", "describe", "skip"]; undefined for any other call. */
function calleeNames(node) {
  if (ts.isIdentifier(node)) return [node.text];
  if (ts.isPropertyAccessExpression(node)) {
    const head = calleeNames(node.expression);
    return head === undefined ? undefined : [...head, node.name.text];
  }
  return undefined;
}

/** The literal text of a title: a string, or a template's fixed parts. */
function titleText(node) {
  if (node === undefined) return "";
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (ts.isTemplateExpression(node)) return [node.head.text, ...node.templateSpans.map((span) => span.literal.text)].join(" ");
  return "";
}

/** Playwright's `{ tag: "@P01" }` or `{ tag: ["@P01", …] }` option. */
function tagOption(node) {
  if (node === undefined || !ts.isObjectLiteralExpression(node)) return "";
  const tag = node.properties.find((property) => ts.isPropertyAssignment(property) && property.name.getText() === "tag");
  if (tag === undefined) return "";
  const value = tag.initializer;
  return ts.isArrayLiteralExpression(value) ? value.elements.map(titleText).join(" ") : titleText(value);
}

/**
 * The tags of one test file's tests and describes that run: the title of an `it`/`test`/`describe` call
 * and its tag option. A comment, a string elsewhere, or a todo, skip or fixme test or describe never counts.
 */
function fileTags(file) {
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
  const found = [];
  const visit = (node, skipped) => {
    let inside = skipped;
    if (ts.isCallExpression(node)) {
      const names = calleeNames(node.expression);
      if (names !== undefined && TEST_CALLS.has(names[0])) {
        inside = skipped || names.some((name) => NOT_RUN.has(name));
        if (!inside) found.push(...tagsIn(`${titleText(node.arguments[0])} ${tagOption(node.arguments[1])}`));
      }
    }
    ts.forEachChild(node, (child) => visit(child, inside));
  };
  visit(source, false);
  return found;
}

/** Row id → the test files with a test that runs tagged for it. */
function tagged(files) {
  const byRow = new Map();
  for (const file of files) {
    for (const id of fileTags(file)) byRow.set(id, new Set([...(byRow.get(id) ?? []), relativeFile(file)]));
  }
  return byRow;
}

/** One passing test: its file and its full title. */
const passed = (file, title) => ({ file: relativeFile(isAbsolute(file) ? file : join(root, file)), title });

/** vitest: testResults[] (one per file) with assertionResults[] carrying a full title and a status. */
function vitestPassing(report) {
  return (report.testResults ?? []).flatMap((result) => (result.assertionResults ?? [])
    .filter((test) => test.status === "passed")
    .map((test) => passed(result.name, test.fullName ?? test.title ?? "")));
}

/**
 * Playwright: suites (a file, then describes) whose specs carry tests with a status. A tag given as
 * `{ tag: "@P57" }` is not in the title: the JSON reporter lists it in `spec.tags` without its `@`.
 */
function playwrightPassing(report) {
  const out = [];
  const walk = (suite, file, titles) => {
    const here = suite.file ?? file;
    const path = [...titles, ...(suite.title && suite.title !== here ? [suite.title] : [])];
    for (const spec of suite.specs ?? []) {
      if (spec.ok === true && (spec.tests ?? []).some((test) => PLAYWRIGHT_PASSED.has(test.status))) {
        const tags = (spec.tags ?? []).map((tag) => `@${tag.replace(/^@/, "")}`);
        out.push(passed(join(report.config?.rootDir ?? root, here), [...path, spec.title, ...tags].join(" ")));
      }
    }
    for (const child of suite.suites ?? []) walk(child, here, path);
  };
  for (const suite of report.suites ?? []) walk(suite, suite.file, []);
  return out;
}

/** Row id → the client test files with a passing test tagged for it; undefined without results. */
function passingTags(resultFiles) {
  if (resultFiles.length === 0) return undefined;
  const byRow = new Map();
  for (const resultFile of resultFiles) {
    const report = JSON.parse(readFileSync(resultFile, "utf8"));
    for (const test of [...vitestPassing(report), ...playwrightPassing(report)]) {
      if (!isClientSuite(test.file)) continue;
      for (const id of tagsIn(test.title)) byRow.set(id, new Set([...(byRow.get(id) ?? []), test.file]));
    }
  }
  return byRow;
}

function parseArgs(argv) {
  const results = [];
  let strict = false;
  let slice;
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === "--strict") strict = true;
    else if (argv[index] === "--results" && argv[index + 1] !== undefined) results.push(argv[(index += 1)]);
    else if (argv[index] === "--slice" && argv[index + 1] !== undefined) slice = argv[(index += 1)];
    else throw new Error(`Unknown argument: ${argv[index]}`);
  }
  return { results, strict, slice };
}

/** Rows whose slice has not joined, or whose part of a slice is not built (a slice name, or a list of ids). */
function pendingRows(data) {
  const pending = new Set();
  for (const [slice, value] of Object.entries(data.pendingJoin ?? {})) {
    if (Array.isArray(value)) value.forEach((id) => pending.add(id));
    else data.rows.filter((row) => row.slice === slice).forEach((row) => pending.add(row.id));
  }
  return pending;
}

const readRows = () => JSON.parse(readFileSync(join(root, "scripts", "parity-rows.json"), "utf8"));

/** `data` defaults to scripts/parity-rows.json; a test may pass a synthetic one (a slice that has not joined). */
export function parityReport({ results = [], files = testFiles(join(root, "tests")), slice, data = readRows() } = {}) {
  const named = tagged(files);
  const proven = passingTags(results);
  const pending = pendingRows(data);
  const rows = data.rows.filter((row) => CHECKED.has(row.status)).map((row) => {
    const names = [...(named.get(row.id) ?? [])].sort();
    const passing = proven === undefined ? names : [...(proven.get(row.id) ?? [])].sort();
    // A pending row stays pending even when a test names it: its screen is not built yet.
    return { ...row, files: names, covered: passing.length > 0 && !pending.has(row.id), pending: pending.has(row.id) };
  });
  const missing = rows.filter((row) => !row.covered && !row.pending);
  const sliceRows = slice === undefined ? [] : rows.filter((row) => row.slice === slice);
  const sliceGate = slice === undefined ? undefined : {
    slice,
    open: sliceRows.filter((row) => !row.covered),
    items: data.openItems?.[slice] ?? [],
  };
  return { rows, missing, pending: rows.filter((row) => row.pending), checkedResults: proven !== undefined, ...(sliceGate ? { sliceGate } : {}) };
}

function sliceLines(gate) {
  if (gate === undefined) return [];
  const done = gate.open.length === 0 && gate.items.length === 0;
  return [
    `Slice ${gate.slice}: ${done ? "complete" : "NOT complete"}`,
    ...gate.open.map((row) => `  ${row.id} ${row.status} ${row.pending ? "pending (not built)" : "no passing test"}`),
    ...gate.items.map((item) => `  open: ${item}`),
  ];
}

function main() {
  const { results, strict, slice } = parseArgs(process.argv.slice(2));
  const report = parityReport({ results, slice });
  const covered = report.rows.filter((row) => row.covered);
  const lines = [
    `Parity rows marked = or ≈: ${report.rows.length}; with a ${report.checkedResults ? "passing" : "tagged"} test: ${covered.length}`,
    `Pending (slice not joined or part not built): ${report.pending.length}${report.pending.length > 0 ? ` (${report.pending.map((row) => row.id).join(", ")})` : ""}`,
    `Missing: ${report.missing.length}`,
    ...report.missing.map((row) => `  ${row.id} [${row.slice}] ${row.status}${row.files.length > 0 ? ` (tagged in ${row.files.join(", ")}, not passing)` : ""}`),
    ...sliceLines(report.sliceGate),
  ];
  process.stdout.write(`${lines.join("\n")}\n`);
  const sliceOpen = report.sliceGate !== undefined && (report.sliceGate.open.length > 0 || report.sliceGate.items.length > 0);
  if (strict && (report.missing.length > 0 || sliceOpen)) process.exitCode = 1;
}

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]) main();
