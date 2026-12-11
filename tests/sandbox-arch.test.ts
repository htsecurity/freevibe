/**
 * Architecture invariants for the sandbox seam (spec §15.15, Invariant 1, cases a–e, plus f, g and r).
 *
 * Threat model (src/agent/sandbox/types.ts header): these rules catch ACCIDENTAL fail-open wiring by a
 * later slice (a stub check, a copied minted value, a test fake reached from src/, a stray registry).
 * They are defence in depth, not a boundary: code that can edit src/ can import child_process. The
 * binding checks are at runtime (minted.ts).
 *
 * Rules a, b, d, e, f, g and r are pure functions over scanned files (repo-relative path, resolved imports),
 * keyed on path patterns, never on which files exist today: a file a later slice adds (run.ts,
 * host-executor.ts, probe.ts, …) is checked the moment it lands. Rule (c) runs the type checker over
 * the whole program (tests/helpers/brand-check.ts); rule (f) also builds the tsconfig.build.json
 * program and checks that it is exactly src/. The self-tests feed each rule violating in-memory
 * files, so no rule can pass by matching nothing.
 */
import { readFileSync } from "node:fs";
import { isBuiltin } from "node:module";
import { readdir, readFile } from "node:fs/promises";
import { join, posix, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";
import ts from "typescript";
import { beforeAll, describe, expect, it } from "vitest";
import { BrandChecker, loadProgram, type Brand, type Finding } from "./helpers/brand-check.js";
import { mintDisciplineProblems } from "./helpers/mint-discipline.js";

const REPO = fileURLToPath(new URL("..", import.meta.url));
/** The repo root with POSIX separators and no trailing slash. */
const REPO_POSIX = REPO.split("\\").join("/").replace(/\/$/, "");
const REPO_NAME = posix.basename(REPO_POSIX);
const WINDOWS_DRIVE = /^[a-z]:\//;
const SOURCE_EXT = /\.(?:[cm]?[jt]s|tsx|jsx)$/;
// Type-checking the whole repo (src, tests, scripts) grows with every release: on CI's Windows Node 22 runner the setup took ~71 s on
// 2026-12-11 and hit the old 60 s limit twice, while macOS and Linux finish in a fraction of that.
const PROGRAM_TIMEOUT_MS = 180_000;

const RUN = "src/agent/exec/run";
const HOST_EXECUTOR = "src/agent/exec/host-executor";
const APPLY = "src/agent/sandbox/review/apply";
const CHILD_PROCESS = new Set(["node:child_process", "child_process"]);
const CLUSTER = new Set(["node:cluster", "cluster"]);
/** Rule (a) also bans the bare words, which a Worker `eval` body or a computed import() would hide from the import scan. */
const PROCESS_WORDS = /\bchild_process\b|\bcluster\b/;
const FAKE_HELPER = "tests/helpers/fake-sandbox-executor.ts";

/** The sandbox brands and MintedCheck, the predicate that proves them at runtime. SafeText has its own test. */
type SandboxBrand = Exclude<Brand, "SafeText">;
const MINTED = "src/agent/sandbox/minted.ts";

/** Where each brand may be minted (spec §15.14, Part C). Everything else in src, tests and scripts is checked. */
const BRAND_MINTERS: Readonly<Record<SandboxBrand, readonly string[]>> = {
  SandboxLease: ["src/agent/sandbox/probe.ts", FAKE_HELPER],
  ReviewedSelection: ["src/app/sandbox/review-view.ts", FAKE_HELPER],
  SandboxExecutor: ["src/agent/sandbox/executor.ts", FAKE_HELPER],
  // The fake helper casts to MintedCheck only for its sanctioned never-true, non-genuine checks.
  MintedCheck: [MINTED, FAKE_HELPER],
};

interface Scanned {
  /** Repo-relative, POSIX separators. */
  readonly path: string;
  /** Every import (type-only included), relative ones resolved to repo-relative paths without extension, lowercased. */
  readonly imports: readonly string[];
  /** Imports that survive compilation (no `import type` / `export type`): the edges code can run through. */
  readonly runtimeImports: readonly string[];
  readonly text: string;
}

/** Repo path → scanned file, keyed like `imports` (no extension, lowercased). */
type Graph = ReadonlyMap<string, Scanned>;

function resolveSpecifier(importer: string, specifier: string): string {
  if (!specifier.startsWith(".")) return specifier;
  const target = posix.normalize(posix.join(posix.dirname(importer), specifier));
  return target.replace(SOURCE_EXT, "").toLowerCase();
}

const stringArg = (node: ts.CallExpression): string | undefined => {
  const [first] = node.arguments;
  return first && ts.isStringLiteralLike(first) ? first.text : undefined;
};

function runtimeSpecifiers(source: ts.SourceFile): string[] {
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && !node.importClause?.isTypeOnly && ts.isStringLiteral(node.moduleSpecifier)) {
      found.push(node.moduleSpecifier.text);
    } else if (ts.isExportDeclaration(node) && !node.isTypeOnly && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      found.push(node.moduleSpecifier.text);
    } else if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === "require"))) {
      const specifier = stringArg(node);
      if (specifier !== undefined) found.push(specifier);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/** Parses one file with the TypeScript compiler API. Counts `import type`, `export … from`, `import()` and `require()`. */
function scan(path: string, text: string): Scanned {
  const posixPath = path.split("\\").join("/");
  const resolveAll = (specifiers: readonly string[]): string[] => specifiers.map((spec) => resolveSpecifier(posixPath, spec));
  const imports = resolveAll(ts.preProcessFile(text, true, true).importedFiles.map((file) => file.fileName));
  const kind = posixPath.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const source = ts.createSourceFile(posixPath, text, ts.ScriptTarget.Latest, true, kind);
  return { path: posixPath, imports, runtimeImports: resolveAll(runtimeSpecifiers(source)), text };
}

const key = (path: string): string => path.replace(SOURCE_EXT, "").toLowerCase();
const graphOf = (files: readonly Scanned[]): Graph => new Map(files.map((file) => [key(file.path), file]));
const under = (path: string, folder: string): boolean => path.toLowerCase().startsWith(`${folder}/`);
const isFile = (path: string, file: string): boolean => key(path) === file;
const importsAny = (file: Scanned, targets: ReadonlySet<string>): string[] => file.imports.filter((spec) => targets.has(spec));

/** (a) src/agent/tools/** never imports child_process or cluster, nor names them anywhere in its text. */
function ruleA(file: Scanned): string[] {
  if (!under(file.path, "src/agent/tools")) return [];
  const imported = importsAny(file, new Set([...CHILD_PROCESS, ...CLUSTER])).map((spec) => `${file.path} imports ${spec}`);
  const named = PROCESS_WORDS.test(file.text) ? [`${file.path} names child_process or cluster`] : [];
  return [...imported, ...named];
}

/** (b) Under src/, only host-executor.ts imports exec/run.ts. */
function ruleB(file: Scanned): string[] {
  if (!under(file.path, "src") || isFile(file.path, HOST_EXECUTOR)) return [];
  return file.imports.includes(RUN) ? [`${file.path} imports ${RUN}.ts`] : [];
}

/**
 * Brands a brand carries inside itself: a SandboxExecutor holds its SandboxLease in its `lease`
 * property, so the detector reports both wherever executor.ts mints an executor (its cast, its
 * createMintRegistry call), the lease with `nestedIn: ["SandboxExecutor"]`.
 */
const NESTED_BRANDS: Readonly<Partial<Record<SandboxBrand, readonly SandboxBrand[]>>> = {
  SandboxExecutor: ["SandboxLease"],
};

type SandboxFinding = Finding & { readonly brand: SandboxBrand };

/**
 * (c) A brand forgery (cast, any, spread, generic call or type guard) outside the brand's minting
 * files. A nested brand is tolerated only when it is reached through a property of its outer brand
 * (`nestedIn`), on the same line, under the same rule, as a finding for that outer brand that the
 * file may mint; alone, or carried by the type itself (`SandboxExecutor & SandboxLease`), it is still
 * a forgery. The runtime check of the nested value (isMintedLease(executor.lease)) stays the binding
 * proof.
 *
 * MintedCheck: only minted.ts may make one (the fake helper also casts its never-true, non-genuine
 * test checks). The detector does not report the MintedCheck of a direct createMintRegistry<T>() call
 * (resolved to minted.ts, T not `any`): it is a check for exactly that T, which invariance keeps out of
 * every other slot, and T is still checked as its own brand. Which files may call it is rule (r).
 */
function ruleC(findings: readonly Finding[]): string[] {
  const sandbox = findings.filter((f): f is SandboxFinding => f.brand !== "SafeText");
  const mayMint = (f: SandboxFinding): boolean => BRAND_MINTERS[f.brand].includes(f.path);
  const insideMinted = (f: SandboxFinding): boolean =>
    sandbox.some(
      (outer) =>
        outer.path === f.path &&
        outer.line === f.line &&
        outer.rule === f.rule &&
        mayMint(outer) &&
        (NESTED_BRANDS[outer.brand] ?? []).includes(f.brand) &&
        (f.nestedIn ?? []).includes(outer.brand),
    );
  return sandbox
    .filter((f) => !mayMint(f) && !insideMinted(f))
    .map((f) => `${f.path}:${f.line} ${f.rule} ${f.brand}`);
}

const SANDBOX_SIDE = ["src/agent/sandbox", "src/agent/unattended", "src/app/sandbox"];
const NO_APPLY_FILES = ["src/commands/jobs", "src/agent/headless"];

/** Every file reachable from `start` through runtime imports (start excluded), so a barrel cannot hide a target. */
function runtimeClosure(start: Scanned, graph: Graph): Set<string> {
  const reached = new Set<string>();
  let frontier = start.runtimeImports;
  while (frontier.length > 0) {
    const fresh = frontier.filter((spec) => !reached.has(spec));
    fresh.forEach((spec) => reached.add(spec));
    frontier = fresh.flatMap((spec) => graph.get(spec)?.runtimeImports ?? []);
  }
  return reached;
}

/** (d) Sandbox-side code never reaches the host runner; unattended, jobs and headless code never apply. */
function ruleD(file: Scanned, graph: Graph): string[] {
  const sandboxSide = SANDBOX_SIDE.some((folder) => under(file.path, folder)) || NO_APPLY_FILES.some((f) => isFile(file.path, f));
  if (!sandboxSide) return [];
  const noApply = under(file.path, "src/agent/unattended") || NO_APPLY_FILES.some((f) => isFile(file.path, f));
  const targets = noApply ? [RUN, HOST_EXECUTOR, APPLY] : [RUN, HOST_EXECUTOR];
  const direct = file.imports.filter((spec) => targets.includes(spec)).map((spec) => `${file.path} imports ${spec}.ts`);
  const closure = runtimeClosure(file, graph);
  const indirect = targets
    .filter((target) => closure.has(target) && !file.imports.includes(target))
    .map((target) => `${file.path} reaches ${target}.ts through its imports`);
  return [...direct, ...indirect];
}

/** (e) Under src/agent/** and src/app/**, only exec/run.ts and sandbox/host-spawn.ts import child_process. */
function ruleE(file: Scanned): string[] {
  if (!under(file.path, "src/agent") && !under(file.path, "src/app")) return [];
  if (isFile(file.path, RUN) || isFile(file.path, "src/agent/sandbox/host-spawn")) return [];
  return importsAny(file, CHILD_PROCESS).map((spec) => `${file.path} imports ${spec}`);
}

/** The negative corpus from the sandbox design (archcheck/casts.ts): 5 forbidden casts, 2 allowed uses. ESLint checks it. */
const CASTS_CORPUS = [
  `import type { ReviewedSelection, SandboxExecutor, SandboxLease } from "../src/agent/sandbox/types.js";`,
  "declare const x: unknown;",
  "export const a = x as SandboxLease;",
  "export const b = x as unknown as ReviewedSelection;",
  "export const c = <SandboxLease>x;",
  "export const d = x as Readonly<SandboxLease>;",
  "export const ok: Promise<SandboxLease> | undefined = undefined;",
  "export const e = x as SandboxExecutor;",
  "export const okExec: Promise<SandboxExecutor> | undefined = undefined;",
].join("\n");

/** More syntactic cases for ESLint: qualified and import() names are casts; a brand in the operand is not. */
const CASTS_EXTRA = [
  `import type * as T from "../src/agent/sandbox/types.js";`,
  `import type { SandboxExecutor } from "../src/agent/sandbox/types.js";`,
  "declare const x: unknown;",
  "declare const realExec: SandboxExecutor;",
  "export const q = x as T.SandboxLease;",
  `export const i = x as import("../src/agent/sandbox/types.js").ReviewedSelection;`,
  "export const ok = [realExec].map((e: SandboxExecutor) => e.id) as readonly string[];",
  `export const okSafe = x as import("../src/lib/safe-text.js").SafeText;`,
].join("\n");

/** MintedCheck assertions: plain, angle-bracket and import() forms are casts; an annotation is not. */
const MINTED_CHECK_CASTS = [
  `import type { MintedCheck } from "../src/agent/sandbox/types.js";`,
  "declare const x: unknown;",
  "export const a = x as MintedCheck<never>;",
  "export const b = <MintedCheck<string>>x;",
  `export const c = x as import("../src/agent/sandbox/types.js").MintedCheck<never>;`,
  "export const ok: MintedCheck<never> | undefined = undefined;",
].join("\n");

/**
 * Type-checked forgery corpus (in memory at src/agent/zz-forge-corpus.ts). Every line ending in
 * `// FORGE` must be flagged by rule (c) and no other line may be. It includes the 11 bypasses the
 * S0 review found (aliases, namespaces, import() types, look-alike contexts, indexed and host types,
 * a generic helper, `any`, spreads) and legitimate uses that must stay allowed.
 */
const FORGE_CORPUS = `import type { MintedCheck, ReviewedSelection, SandboxExecutor, SandboxLease, SandboxMintChecks, UnattendedHost } from "./sandbox/types.js";
import type * as T from "./sandbox/types.js";
import type { SandboxLease as L } from "./sandbox/types.js";
import type { HostToolContext, SandboxToolContext } from "./types.js";
declare const x: unknown;
declare const realExec: SandboxExecutor;
declare const realLease: SandboxLease;
declare const hostCtx: HostToolContext;
type Lease2 = T.SandboxLease;
function cast<V>(v: unknown): V { return v as V; }
function identity<V>(v: V): V { return v; }
export const f1 = x as SandboxLease; // FORGE
export const f2 = x as unknown as ReviewedSelection; // FORGE
export const f3 = <SandboxLease>x; // FORGE
export const f4 = x as Readonly<SandboxLease>; // FORGE
export const f5 = x as SandboxExecutor; // FORGE
export const f6 = x as T.SandboxLease; // FORGE
export const f7 = x as L; // FORGE
export const f8 = x as Lease2; // FORGE
export const f9 = x as import("./sandbox/types.js").SandboxLease; // FORGE
export const f10 = { ...hostCtx, executor: { kind: "sandbox", id: "x", lease: realLease, projectRoot: "/r", root: "/p", shellLabel: "sh", promptNote: "n", run: hostCtx.executor.run, quiescent: () => true, stop: async () => undefined, dispose: async () => undefined } } as SandboxToolContext; // FORGE
export const f11 = x as SandboxToolContext["executor"]; // FORGE
export const f12 = x as UnattendedHost; // FORGE
export const f13 = cast<ReviewedSelection>(x); // FORGE
export const f14: ReviewedSelection = JSON.parse("{}"); // FORGE
export const f15: SandboxExecutor = { ...realExec, run: hostCtx.executor.run }; // FORGE
export const f16: SandboxLease = { ...realLease, probedAt: 1 }; // FORGE
export const f17 = { ...realExec }; // FORGE
export function f18(v: unknown): v is SandboxLease { return v !== null; } // FORGE
export function f19(v: string): SandboxExecutor { return JSON.parse(v); } // FORGE
export const f20 = x as never as SandboxLease; // FORGE
export const f21: SandboxLease = x as never; // FORGE
export const f22 = (() => ({})) as () => SandboxLease; // FORGE
export const f23 = ((v: unknown) => v !== null) as (v: unknown) => v is SandboxExecutor; // FORGE
export const ok1: Promise<SandboxLease> | undefined = undefined;
export const ok2 = new Map<string, SandboxExecutor>();
export const ok3 = [realExec].map((e: SandboxExecutor) => e.id) as readonly string[];
export const ok4 = realExec as SandboxExecutor;
export const ok5: SandboxToolContext = { ...hostCtx, executor: realExec };
export const ok6 = [realExec].map((e) => e.lease);
export const ok7 = identity(realLease);
export const ok8 = "kind" as const;
export const ok9 = JSON.parse("{}") as { readonly id: string };
export const ok10 = (realExec as object) === x;
function assertNever(v: never): never { throw new Error(String(v)); }
export function ok11(kind: "a", lease: SandboxLease): SandboxLease { return kind === "a" ? lease : assertNever(kind); }
export const ok12 = (() => realLease) as () => SandboxLease;
export const f24 = ((v: unknown) => v !== null) as MintedCheck<never>; // FORGE
export const f25 = x as MintedCheck<string>; // FORGE
export const f26: MintedCheck<string> = JSON.parse("{}"); // FORGE
declare const realCheck: MintedCheck<SandboxExecutor>;
declare const realLeaseCheck: MintedCheck<SandboxLease>;
export const ok14: MintedCheck<SandboxExecutor> | undefined = realCheck;
export const ok15: SandboxMintChecks = { isMintedExecutor: realCheck, isMintedLease: realLeaseCheck };
export const ok16 = realCheck(x) ? 1 : 0;
function wrap(check: MintedCheck<SandboxExecutor>): MintedCheck<SandboxExecutor> { return check; }
export const ok17 = wrap(realCheck);
export const ok18 = Object.freeze({ isMintedExecutor: realCheck, isMintedLease: realLeaseCheck });
`;

const FORGE_PATH = "src/agent/zz-forge-corpus.ts";

function flaggedLines(corpus: string): number[] {
  return corpus.split("\n").flatMap((line, index) => (line.endsWith("// FORGE") ? [index + 1] : []));
}

/** Runs rule (c) on an in-memory file that the real program can import from; asserts it compiles cleanly. */
function checkVirtual(path: string, text: string, others: Readonly<Record<string, string>> = {}): { readonly findings: readonly Finding[]; readonly diagnostics: readonly string[] } {
  const entries: readonly (readonly [string, string])[] = [[path, text], ...Object.entries(others)];
  const files = new Map(entries.map(([repoPath, body]) => [join(REPO, repoPath), body] as const));
  const program = loadProgram(REPO, files, true);
  const sources = [...files.keys()].map((absolute) => {
    const file = program.getSourceFile(absolute);
    if (!file) throw new Error(`${absolute} is not in the program`);
    return file;
  });
  const diagnostics = sources.flatMap((file) => [...program.getSyntacticDiagnostics(file), ...program.getSemanticDiagnostics(file)]).map((d) =>
    ts.flattenDiagnosticMessageText(d.messageText, "\n"),
  );
  const checker = new BrandChecker(program, REPO);
  return { findings: sources.flatMap((file) => checker.findings(file)), diagnostics };
}

/**
 * (f) Nothing under src/ (co-located *.test.ts aside) imports from tests/ (type-only, export-from and
 * import() included): test helpers mint fakes. Nor does src/ load a module by any path the import scan cannot read
 * (dynamicLoads), or by a bare name that is neither a Node builtin nor a package.json dependency
 * (a vitest alias could map one to tests/). The build program check (buildProgramProblems) catches
 * relays through scripts/ or package.json "imports", and aliasProblems a vitest alias that shadows a
 * real dependency.
 */
function ruleF(file: Scanned): string[] {
  if (!under(file.path, "src") || file.path.endsWith(".test.ts")) return [];
  const specifiers = ts.preProcessFile(file.text, true, true).importedFiles.map((imported) => imported.fileName);
  const intoTests = specifiers.filter((spec) => resolvesIntoTests(file.path, spec)).map((spec) => `${file.path} imports ${spec}`);
  const testModules = specifiers.filter((spec) => spec.startsWith(".") && TEST_MODULE.test(spec)).map((spec) => `${file.path} imports ${spec}, a test file`);
  const unknownPackages = specifiers
    .filter((spec) => isBareSpecifier(spec) && !isBuiltin(spec) && !DEPENDENCIES.has(packageName(spec)))
    .map((spec) => `${file.path} imports ${spec}, which is neither a Node builtin nor a dependency`);
  return [...intoTests, ...testModules, ...unknownPackages, ...dynamicLoads(file)];
}

/**
 * A co-located test (src/**\/*.test.ts, exactly what tsconfig.build.json excludes and vitest includes)
 * does not ship, so rule (f) skips it like any test. A shipped src file may not import a test module
 * (any `.test` extension), or it would ship.
 */
const TEST_MODULE = /\.test(?:\.[cm]?[jt]sx?)?$/;

/** The runtime dependencies src/ may import by bare name (package.json "dependencies"). */
const DEPENDENCIES: ReadonlySet<string> = new Set(
  Object.keys((JSON.parse(readFileSync(join(REPO, "package.json"), "utf8")) as { readonly dependencies?: Record<string, string> }).dependencies ?? {}),
);

/** Not relative, not absolute, not a Windows drive path, not a package.json "#imports" alias (the build program check covers those). */
const isBareSpecifier = (spec: string): boolean => !spec.startsWith(".") && !spec.startsWith("/") && !spec.startsWith("#") && !WINDOWS_DRIVE.test(spec.toLowerCase());

/** `zod/v4` → `zod`, `@scope/pkg/sub` → `@scope/pkg`. */
function packageName(spec: string): string {
  const parts = spec.split("/");
  return spec.startsWith("@") ? parts.slice(0, 2).join("/") : (parts[0] ?? spec);
}

/** A module alias in the vitest config (resolve.alias or test.alias) would let a bare name in src/ load tests/ under vitest. */
function aliasProblems(configText: string): string[] {
  return /\balias\b/.test(configText) ? ["vitest.config.ts declares a module alias"] : [];
}

/** import.meta properties that only name this file (import.meta.resolve, by contrast, finds another module). */
const IMPORT_META_PATHS = new Set(["url", "dirname", "filename"]);

/** Loaders that take a path computed at runtime: createRequire (node:module) and process.getBuiltinModule (which reaches it). */
const LOADER_NAMES = new Set(["createRequire", "getBuiltinModule"]);
const MODULE_BUILTIN = new Set(["node:module", "module"]);

/** True when `node` names a property (`o.require`, `{ require: 1 }`) rather than referring to a binding. */
function isPropertyName(node: ts.Identifier): boolean {
  const parent = node.parent;
  if (ts.isPropertyAccessExpression(parent)) return parent.name === node;
  if (ts.isQualifiedName(parent)) return parent.right === node;
  const named = ts.isPropertyAssignment(parent) || ts.isPropertySignature(parent) || ts.isPropertyDeclaration(parent) || ts.isMethodDeclaration(parent) || ts.isMethodSignature(parent);
  return named && parent.name === node;
}

/**
 * Module loading the import scan cannot follow, under src/: createRequire, getBuiltinModule, node:module,
 * `require`, `import.meta` other than `.url` (import.meta.resolve), and import() of anything but a plain
 * string literal (a template literal, a URL, a variable). `new URL(…, import.meta.url)` for a file path stays legal.
 */
function dynamicLoads(file: Scanned): string[] {
  const source = ts.createSourceFile(file.path, file.text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const found = importsAny(file, MODULE_BUILTIN).map((spec) => `${file.path} imports ${spec}`);
  const at = (node: ts.Node, what: string): void => {
    found.push(`${file.path}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1} ${what}`);
  };
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && LOADER_NAMES.has(node.text)) at(node, `uses ${node.text}`);
    if (ts.isIdentifier(node) && node.text === "require" && !isPropertyName(node)) at(node, "uses require");
    if (ts.isMetaProperty(node) && node.keywordToken === ts.SyntaxKind.ImportKeyword) {
      const parent = node.parent;
      if (!ts.isPropertyAccessExpression(parent) || !IMPORT_META_PATHS.has(parent.name.text)) at(node, "uses import.meta beyond .url, .dirname and .filename");
    }
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const [specifier] = node.arguments;
      if (!specifier || !ts.isStringLiteral(specifier)) at(node, "calls import() with a specifier that is not a plain string literal");
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/** Repo-relative POSIX paths of a program's own files (no lib, no node_modules). */
function programFiles(program: ts.Program): string[] {
  return program
    .getSourceFiles()
    .filter((file) => !program.isSourceFileDefaultLibrary(file) && !program.isSourceFileFromExternalLibrary(file))
    .map((file) => relative(REPO, file.fileName).split("\\").join("/"))
    .filter((path) => !path.split("/").includes("node_modules"));
}

/**
 * (f) The build program (tsconfig.build.json) must be exactly the .ts files under src/ (tests excluded): a file from
 * scripts/ or tests/ in it means src reaches outside src (a re-export relay, a package.json "imports"
 * alias), and a src file missing from it is excluded from what ships.
 */
function buildProgramProblems(inProgram: readonly string[], underSrc: readonly string[]): string[] {
  const outside = inProgram.filter((path) => !path.startsWith("src/")).map((path) => `${path} is in the build program but not under src/`);
  // Co-located src/**/*.test.ts files are excluded from the build on purpose (tsconfig.build.json); vitest runs them.
  const shipped = underSrc.filter((path) => !path.endsWith(".test.ts"));
  const missing = shipped.filter((path) => !inProgram.includes(path)).map((path) => `${path} is under src/ but not in the build program`);
  return [...outside, ...missing];
}

/**
 * Resolves a raw specifier against the repo root (absolute POSIX, lowercased), so `../tests/x`, a
 * climb out of the repo and back in, and an absolute path (POSIX or a Windows drive, as CI runs on
 * windows-latest) all count. Bare package names never do.
 */
function resolvesIntoTests(importer: string, specifier: string): boolean {
  const root = REPO_POSIX.toLowerCase();
  const spec = specifier.split("\\").join("/").toLowerCase();
  const isAbsolute = spec.startsWith("/") || WINDOWS_DRIVE.test(spec);
  const absolute = isAbsolute ? posix.normalize(spec) : spec.startsWith(".") ? posix.join(root, posix.dirname(importer.toLowerCase()), spec) : undefined;
  return absolute !== undefined && (absolute === `${root}/tests` || absolute.startsWith(`${root}/tests/`));
}

/** Every file allowed to mint a sandbox brand (BRAND_MINTERS without MintedCheck, which only minted.ts makes). */
const MINTING_FILES: ReadonlySet<string> = new Set(
  Object.entries(BRAND_MINTERS).flatMap(([brand, files]) => (brand === "MintedCheck" ? [] : files)),
);

/**
 * (g) A minting file keeps its registry private and mints only values it builds (tests/helpers/mint-discipline.ts).
 * The fake helper gets the privacy checks only: tests choose what its fakes hold, by design.
 */
function ruleG(file: Scanned): string[] {
  if (!MINTING_FILES.has(file.path)) return [];
  return mintDisciplineProblems(file.path, file.text, { provenance: file.path !== FAKE_HELPER });
}

const MINTED_MODULE = "src/agent/sandbox/minted";
const REGISTRY_FACTORY = "createMintRegistry";
/** The only files that may import createMintRegistry: the three real minters, the fake helper and minted.ts's own test. */
const REGISTRY_IMPORTERS: ReadonlySet<string> = new Set([
  "src/agent/sandbox/probe.ts",
  "src/agent/sandbox/executor.ts",
  "src/app/sandbox/review-view.ts",
  FAKE_HELPER,
  "tests/sandbox-minted.test.ts",
]);

/**
 * (r) Registry allow-list: a file outside REGISTRY_IMPORTERS that imports or re-exports minted.ts at
 * runtime names only its other exports (isGenuineMintedCheck); a namespace import, `export *` or
 * `export * as`, import() or require() of it is refused outright, since each also hands out
 * createMintRegistry. Type-only imports erase, so they are fine. Otherwise any file could make a
 * genuine check of its own (`createMintRegistry<object>().isMinted`) and wire it into a factory slot.
 */
function ruleR(file: Scanned): string[] {
  if (REGISTRY_IMPORTERS.has(file.path) || isFile(file.path, MINTED_MODULE)) return [];
  const source = ts.createSourceFile(file.path, file.text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const found: string[] = [];
  const at = (node: ts.Node, what: string): void => {
    found.push(`${file.path}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1} ${what}`);
  };
  const isMintedModule = (spec: ts.Node | undefined): boolean =>
    spec !== undefined && ts.isStringLiteralLike(spec) && resolveSpecifier(file.path, spec.text) === MINTED_MODULE;
  const namesFactory = (element: ts.ImportSpecifier | ts.ExportSpecifier): boolean =>
    !element.isTypeOnly && (element.propertyName ?? element.name).text === REGISTRY_FACTORY;
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && isMintedModule(node.moduleSpecifier) && !node.importClause?.isTypeOnly) {
      const bindings = node.importClause?.namedBindings;
      if (bindings && ts.isNamespaceImport(bindings)) at(node, "imports minted.ts as a namespace");
      if (bindings && ts.isNamedImports(bindings)) bindings.elements.filter(namesFactory).forEach((element) => at(element, `imports ${REGISTRY_FACTORY}`));
    }
    if (ts.isExportDeclaration(node) && isMintedModule(node.moduleSpecifier) && !node.isTypeOnly) {
      const clause = node.exportClause;
      if (!clause || ts.isNamespaceExport(clause)) at(node, "re-exports all of minted.ts");
      else clause.elements.filter(namesFactory).forEach((element) => at(element, `re-exports ${REGISTRY_FACTORY}`));
    }
    const loader = ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === "require"));
    if (loader && isMintedModule(node.arguments[0])) at(node, "loads minted.ts dynamically");
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

type Rule = (file: Scanned, graph: Graph) => string[];
const RULES: Readonly<Record<string, Rule>> = { a: ruleA, b: ruleB, d: ruleD, e: ruleE, f: ruleF, g: ruleG, r: ruleR };

async function walk(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const nested = await Promise.all(
    entries.map((entry) => {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) return entry.name === "node_modules" ? Promise.resolve([]) : walk(path);
      return Promise.resolve(SOURCE_EXT.test(entry.name) && !entry.name.endsWith(".d.ts") ? [path] : []);
    }),
  );
  return nested.flat();
}

async function scanTree(): Promise<Scanned[]> {
  const files = (await Promise.all(["src", "tests", "scripts"].map((dir) => walk(join(REPO, dir))))).flat();
  return Promise.all(files.map(async (file) => scan(relative(REPO, file), await readFile(file, "utf8"))));
}

describe("sandbox architecture (§15.15 a–e, f, g, r)", () => {
  let tree: readonly Scanned[] = [];
  let graph: Graph = new Map();
  let findings: readonly Finding[] = [];
  let checker: BrandChecker | undefined;
  beforeAll(async () => {
    tree = await scanTree();
    graph = graphOf(tree);
    const program = loadProgram(REPO);
    checker = new BrandChecker(program, REPO);
    const current = checker;
    findings = current.sourceFiles().flatMap((file) => current.findings(file));
  }, PROGRAM_TIMEOUT_MS);

  it("scans the real tree and type-checks it", () => {
    expect(tree.filter((file) => file.path.startsWith("src/")).length).toBeGreaterThan(50);
    expect(tree.some((file) => file.path === "tests/sandbox-arch.test.ts")).toBe(true);
    expect(checker?.sourceFiles().some((file) => file.fileName.endsWith(FAKE_HELPER))).toBe(true);
    // Every brand key (the three sandbox brands, MintedCheck, SafeText) still resolves, so a rename cannot make rule (c) match nothing.
    expect(checker?.unresolvedBrands()).toEqual([]);
    // The fake helper mints all three brands (and casts its non-genuine MintedChecks), so the detector demonstrably sees real casts.
    const helperBrands = findings.filter((f) => f.path === FAKE_HELPER && f.rule === "cast").map((f) => f.brand);
    expect(new Set(helperBrands)).toEqual(new Set(["SandboxLease", "SandboxExecutor", "ReviewedSelection", "MintedCheck"]));
  });

  for (const [name, rule] of Object.entries(RULES)) {
    it(`rule (${name}) holds for every file`, () => {
      expect(tree.flatMap((file) => rule(file, graph))).toEqual([]);
    });
  }

  it("rule (c) holds for every file", () => {
    expect(ruleC(findings)).toEqual([]);
  });

  it("rule (f): vitest.config.ts declares no module alias, so a bare specifier in src/ means what it means in production", () => {
    expect(aliasProblems(readFileSync(join(REPO, "vitest.config.ts"), "utf8"))).toEqual([]);
  });

  it("rule (f): tsconfig.build.json's program holds exactly the .ts files under src/", () => {
    const sources = tree.map((file) => file.path).filter((path) => path.startsWith("src/") && path.endsWith(".ts"));
    expect(buildProgramProblems(programFiles(loadProgram(REPO, new Map(), false, "tsconfig.build.json")), sources)).toEqual([]);
  }, PROGRAM_TIMEOUT_MS);
});

/**
 * The template real minters copy: export isMinted and producers that build the value from their own
 * evidence, never a function that mints what its caller hands in (rule g).
 */
const MINTER_TEMPLATES: Readonly<Record<string, string>> = {
  "src/agent/sandbox/probe.ts": `import { createMintRegistry } from "./minted.js";
import type { SandboxLease } from "./types.js";
const leases = createMintRegistry<SandboxLease>();
export const isMintedLease = leases.isMinted;
export function leaseFromProbe(engineId: string, imageId: string, probedAt: number): SandboxLease {
  const lease = { tier: "container-shared-vm", grade: "attended", platform: "linux", arch: "arm64", engineId, imageId, probedAt, status: () => "active", lostReason: () => undefined };
  return leases.mint(lease as unknown as SandboxLease);
}
`,
  "src/agent/sandbox/executor.ts": `import { createMintRegistry } from "./minted.js";
import type { ExecOutcome, SandboxExecutor, SandboxLease } from "./types.js";
const executors = createMintRegistry<SandboxExecutor>();
export const isMintedExecutor = executors.isMinted;
export function startExecutor(id: string, lease: SandboxLease, root: string, projectRoot: string): SandboxExecutor {
  const refused = async (): Promise<ExecOutcome> => ({ kind: "refused", failure: { kind: "no-engine" } });
  return executors.mint({ kind: "sandbox", id, lease, root, projectRoot, shellLabel: "sh", promptNote: "n", run: refused, quiescent: () => true, stop: async () => undefined, dispose: async () => undefined } as unknown as SandboxExecutor);
}
`,
  "src/app/sandbox/review-view.ts": `import { createMintRegistry } from "../../agent/sandbox/minted.js";
import type { ReviewedSelection, SelectedChange } from "../../agent/sandbox/types.js";
/** Stand-in for the diff reader the screen uses (review/diff.ts), which reads the copy and the real project itself. */
declare function readChanges(sandboxId: string): readonly SelectedChange[];
const selections = createMintRegistry<ReviewedSelection>();
export const isMintedSelection = selections.isMinted;
export interface ReviewScreen {
  readonly rows: () => readonly string[];
  readonly toggle: (row: number) => void;
  readonly confirm: (reviewedAt: number) => ReviewedSelection;
}
/** The screen reads the diff itself and collects the human's ticks by row; it never takes entries from its caller. */
export function openReview(sandboxId: string): ReviewScreen {
  const changes = readChanges(sandboxId);
  let ticked: ReadonlySet<number> = new Set();
  const confirm = (reviewedAt: number): ReviewedSelection => {
    const entries = changes
      .filter((change) => ticked.has(change.index))
      .map((change) => ({ index: change.index, path: change.path, kind: change.kind, copySha256: change.copySha256, realSha256AtReview: change.realSha256AtReview }));
    const selection = { sandboxId, entries, reviewedAt };
    return selections.mint(selection as unknown as ReviewedSelection);
  };
  return {
    rows: () => changes.map((change) => change.path),
    toggle: (row) => {
      const index = changes[row]?.index;
      if (index !== undefined) ticked = ticked.has(index) ? new Set([...ticked].filter((i) => i !== index)) : new Set([...ticked, index]);
    },
    confirm,
  };
}
`,
};

describe("sandbox architecture rules catch violations", () => {
  const v = (path: string, text: string, rule: Rule): string[] => rule(scan(path, text), new Map());

  it("(a) tools importing or naming child_process or cluster, in every form", () => {
    expect(v("src/agent/tools/x.ts", `import { spawn } from "node:child_process";`, ruleA)).toHaveLength(2);
    expect(v("src/agent/tools/x.ts", `import type { ChildProcess } from "child_process";`, ruleA)).toHaveLength(2);
    expect(v("src/agent/tools/deep/x.ts", `const m = await import("node:cluster");`, ruleA)).toHaveLength(2);
    expect(v("src/agent/tools/x.ts", `export * from "node:child_process";`, ruleA)).toHaveLength(2);
    expect(v("src/agent/tools/grep.ts", "new Worker(`require('node:child_process').spawn('sh')`, { eval: true });", ruleA)).toHaveLength(1);
    expect(v("src/agent/tools/x.ts", `const name = "node:" + "child_process"; await import(name);`, ruleA)).toHaveLength(1);
    expect(v("src/agent/tools/x.ts", `import { readFile } from "node:fs/promises";`, ruleA)).toEqual([]);
  });

  it("(b) run.ts imported anywhere in src but host-executor.ts", () => {
    expect(v("src/agent/tools/run-command.ts", `import { runCommand } from "../exec/run.js";`, ruleB)).toHaveLength(1);
    expect(v("src/app/controller.ts", `export { x } from "../agent/exec/run.js";`, ruleB)).toHaveLength(1);
    expect(v("src/agent/exec/other.ts", `import type { X } from "./run.js";`, ruleB)).toHaveLength(1);
    expect(v("src/agent/exec/other.ts", `import type { X } from "./Run.js";`, ruleB)).toHaveLength(1);
    expect(v("src/agent/exec/host-executor.ts", `import { runCommand } from "./run.js";`, ruleB)).toEqual([]);
    expect(v("tests/agent-exec-run.test.ts", `import { runCommand } from "../src/agent/exec/run.js";`, ruleB)).toEqual([]);
  });

  it("(c) flags exactly the forgery lines of the type-checked corpus", () => {
    const { findings, diagnostics } = checkVirtual(FORGE_PATH, FORGE_CORPUS);
    expect(diagnostics).toEqual([]);
    const lines = [...new Set(ruleC(findings).map((entry) => Number(entry.split(" ")[0]?.split(":")[1])))].sort((a, b) => a - b);
    expect(lines).toEqual(flaggedLines(FORGE_CORPUS));
  }, PROGRAM_TIMEOUT_MS);

  it("(c) allows a brand only in its own minting files", () => {
    const at = (path: string, brand: SandboxBrand): Finding => ({ path, line: 1, rule: "cast", brand });
    expect(ruleC([at("src/agent/sandbox/probe.ts", "SandboxLease")])).toEqual([]);
    expect(ruleC([at(FAKE_HELPER, "ReviewedSelection")])).toEqual([]);
    expect(ruleC([at("src/agent/sandbox/executor.ts", "SandboxLease")])).toHaveLength(1);
    expect(ruleC([at("src/agent/sandbox/probe.ts", "SandboxExecutor")])).toHaveLength(1);
    expect(ruleC([{ path: "src/lib/x.ts", line: 1, rule: "cast", brand: "SafeText" }])).toEqual([]);
  });

  it("(d) sandbox, unattended, jobs and headless code reaching the host runner or apply", () => {
    expect(v("src/agent/sandbox/session.ts", `import { HostExecutor } from "../exec/host-executor.js";`, ruleD)).toHaveLength(1);
    expect(v("src/app/sandbox/commands.ts", `import { run } from "../../agent/exec/run.js";`, ruleD)).toHaveLength(1);
    expect(v("src/agent/unattended/runner.ts", `import { apply } from "../sandbox/review/apply.js";`, ruleD)).toHaveLength(1);
    expect(v("src/commands/jobs.ts", `import { apply } from "../agent/sandbox/review/apply.js";`, ruleD)).toHaveLength(1);
    expect(v("src/agent/headless.ts", `import { HostExecutor } from "./exec/host-executor.js";`, ruleD)).toHaveLength(1);
    expect(v("src/app/sandbox/review-view.ts", `import { apply } from "../../agent/sandbox/review/apply.js";`, ruleD)).toEqual([]);
    expect(v("src/agent/headless.ts", `import type { HostExecutor } from "./sandbox/types.js";`, ruleD)).toEqual([]);
  });

  it("(d) follows runtime imports transitively, so a barrel cannot hide the host runner", () => {
    const files = [
      scan("src/agent/sandbox/session.ts", `import { anything } from "../exec/index.js";`),
      scan("src/agent/exec/index.ts", `export * from "./host-executor.js";`),
      scan("src/agent/exec/host-executor.ts", `import { run } from "./run.js";`),
      scan("src/agent/unattended/runner.ts", `import { tools } from "../shared.js";`),
      scan("src/agent/shared.ts", `export { apply } from "./sandbox/review/apply.js";`),
      scan("src/agent/headless.ts", `import type { Types } from "./types-barrel.js";`),
      scan("src/agent/types-barrel.ts", `import { HostExecutor } from "./exec/host-executor.js";`),
    ];
    const graph = graphOf(files);
    const [session, , , runner, , headless] = files;
    expect(session && ruleD(session, graph)).toEqual([
      "src/agent/sandbox/session.ts reaches src/agent/exec/run.ts through its imports",
      "src/agent/sandbox/session.ts reaches src/agent/exec/host-executor.ts through its imports",
    ]);
    expect(runner && ruleD(runner, graph)).toEqual([
      "src/agent/unattended/runner.ts reaches src/agent/sandbox/review/apply.ts through its imports",
    ]);
    // A type-only import is erased at compile time, so it reaches nothing at runtime.
    expect(headless && ruleD(headless, graph)).toEqual([]);
  });

  it("(e) child_process under src/agent or src/app outside run.ts and host-spawn.ts", () => {
    expect(v("src/agent/sandbox/engine/docker-cli.ts", `import { spawn } from "node:child_process";`, ruleE)).toHaveLength(1);
    expect(v("src/app/controller.ts", `const cp = require("child_process");`, ruleE)).toHaveLength(1);
    expect(v("src/agent/exec/run.ts", `import { spawn } from "node:child_process";`, ruleE)).toEqual([]);
    expect(v("src/agent/sandbox/host-spawn.ts", `import { spawn } from "node:child_process";`, ruleE)).toEqual([]);
    expect(v("src/commands/gateway.ts", `import { spawn } from "node:child_process";`, ruleE)).toEqual([]);
  });

  it("(c) lets a minter name a brand nested in its own brand only together with it (the executor's lease)", () => {
    const at = (path: string, brand: SandboxBrand, line = 1, rule: Finding["rule"] = "generic-call"): Finding => ({ path, line, rule, brand });
    const inExecutor = (path: string, line = 1, rule: Finding["rule"] = "generic-call"): Finding => ({
      ...at(path, "SandboxLease", line, rule),
      nestedIn: ["SandboxExecutor"],
    });
    const EXECUTOR = "src/agent/sandbox/executor.ts";
    expect(ruleC([at(EXECUTOR, "SandboxExecutor"), inExecutor(EXECUTOR)])).toEqual([]);
    expect(ruleC([at(EXECUTOR, "SandboxExecutor", 1, "cast"), inExecutor(EXECUTOR, 1, "cast")])).toEqual([]);
    // Carried by the type itself (SandboxExecutor & SandboxLease), not through the executor's lease property: a forgery.
    expect(ruleC([at(EXECUTOR, "SandboxExecutor"), at(EXECUTOR, "SandboxLease")])).toEqual([`${EXECUTOR}:1 generic-call SandboxLease`]);
    // Nested only in some other brand does not count either.
    expect(ruleC([at(EXECUTOR, "SandboxExecutor"), { ...at(EXECUTOR, "SandboxLease"), nestedIn: ["ReviewedSelection"] }])).toHaveLength(1);
    // Alone, on another line, or under another rule, the lease is still a forgery in executor.ts.
    expect(ruleC([inExecutor(EXECUTOR)])).toHaveLength(1);
    expect(ruleC([at(EXECUTOR, "SandboxExecutor", 1), inExecutor(EXECUTOR, 2)])).toHaveLength(1);
    expect(ruleC([at(EXECUTOR, "SandboxExecutor", 1, "cast"), inExecutor(EXECUTOR, 1, "any")])).toHaveLength(1);
    // A file that may not mint the outer brand gets both findings; the lease minter may not mint executors.
    expect(ruleC([at("src/agent/x.ts", "SandboxExecutor"), inExecutor("src/agent/x.ts")])).toHaveLength(2);
    expect(ruleC([at("src/agent/sandbox/probe.ts", "SandboxExecutor"), inExecutor("src/agent/sandbox/probe.ts")])).toEqual([
      "src/agent/sandbox/probe.ts:1 generic-call SandboxExecutor",
    ]);
  });

  it("(c) flags a registry whose type carries the lease itself (an intersection amplifier) even in executor.ts", () => {
    const amplifier = `import { createMintRegistry } from "./minted.js";
import type { SandboxExecutor, SandboxLease } from "./types.js";
const both = createMintRegistry<SandboxExecutor & SandboxLease>();
export const isMintedBoth = both.isMinted;
export function forge(id: string): SandboxLease { return both.mint({ id } as unknown as SandboxExecutor & SandboxLease); }
`;
    const result = checkVirtual("src/agent/sandbox/executor.ts", amplifier);
    expect(result.diagnostics).toEqual([]);
    expect(ruleC(result.findings)).toEqual([
      "src/agent/sandbox/executor.ts:3 generic-call SandboxLease",
      "src/agent/sandbox/executor.ts:5 cast SandboxLease",
    ]);
  }, PROGRAM_TIMEOUT_MS);

  it("(c) allows a MintedCheck finding only in minted.ts and the fake helper (its non-genuine checks), whatever the rule", () => {
    const at = (path: string, rule: Finding["rule"]): Finding => ({ path, line: 1, rule, brand: "MintedCheck" });
    expect(ruleC([at("src/agent/sandbox/minted.ts", "cast")])).toEqual([]);
    expect(ruleC([at(FAKE_HELPER, "cast")])).toEqual([]);
    expect(ruleC([at("src/agent/sandbox/executor.ts", "cast")])).toEqual(["src/agent/sandbox/executor.ts:1 cast MintedCheck"]);
    // A genuine createMintRegistry() call yields no MintedCheck finding at all (the detector skips it), so any that reaches rule c is flagged.
    expect(ruleC([at("tests/sandbox-minted.test.ts", "generic-call")])).toHaveLength(1);
    expect(ruleC([at("src/agent/wiring.ts", "any")])).toHaveLength(1);
  });

  it("(c) skips only a direct registry call's own check, and (r) refuses that registry outside the minters", () => {
    const probe = `import { createMintRegistry } from "./sandbox/minted.js";
import * as minted from "./sandbox/minted.js";
import type { CreateApplyChanges, CreateSandboxCommandAutoApproval, MintedCheck } from "./sandbox/types.js";
declare const createAutoApproval: CreateSandboxCommandAutoApproval;
declare const createApply: CreateApplyChanges;
type Json = ReturnType<typeof JSON.parse>;
const objects = createMintRegistry<object>();
export const real = objects.isMinted;
export const viaNamespace = minted.createMintRegistry<{ readonly n: number }>().isMinted;
const make = createMintRegistry;
export const aliased = make<{ readonly n: number }>().isMinted;
export const anyRegistry = createMintRegistry<Json>();
export const viaAnnotation: MintedCheck<{ readonly n: number }> = createMintRegistry<{ readonly n: number }>().isMinted;
void createAutoApproval;
void createApply;
`;
    const result = checkVirtual("src/agent/zz-registry.ts", probe);
    expect(result.diagnostics).toEqual([]);
    // Rule (c) flags only the aliased factory (line 11): it skips a direct call's own check, namespace call included.
    expect(ruleC(result.findings)).toEqual(["src/agent/zz-registry.ts:11 generic-call MintedCheck"]);
    // The registry itself is refused in a non-minter by the allow-list (rule r), at both imports.
    expect(ruleR(scan("src/agent/zz-registry.ts", probe))).toEqual([
      "src/agent/zz-registry.ts:1 imports createMintRegistry",
      "src/agent/zz-registry.ts:2 imports minted.ts as a namespace",
    ]);
  }, PROGRAM_TIMEOUT_MS);

  it("(c) accepts createMintRegistry in each real minter and flags it anywhere else", () => {
    for (const [path, text] of Object.entries(MINTER_TEMPLATES)) {
      expect(ruleG(scan(path, text))).toEqual([]);
      expect(ruleR(scan(path, text))).toEqual([]);
      const inMinter = checkVirtual(path, text);
      expect(inMinter.diagnostics).toEqual([]);
      expect(inMinter.findings.some((f) => f.rule === "generic-call")).toBe(true);
      expect(ruleC(inMinter.findings)).toEqual([]);
      const forged = path.replace(/\/[^/]+\.ts$/, "/zz-forge-registry.ts");
      const elsewhere = checkVirtual(forged, text);
      const registryLine = text.split("\n").findIndex((line) => line.includes("= createMintRegistry<")) + 1;
      expect(ruleC(elsewhere.findings).some((entry) => entry.startsWith(`${forged}:${registryLine} generic-call`))).toBe(true);
      expect(ruleR(scan(forged, text))).toEqual([`${forged}:1 imports createMintRegistry`]);
    }
    // The round-3 review-view template minted whatever entries its caller handed in: rule (g) now refuses it.
    const handedIn = `import { createMintRegistry } from "../../agent/sandbox/minted.js";
import type { ReviewedSelection, SelectedChange } from "../../agent/sandbox/types.js";
const selections = createMintRegistry<ReviewedSelection>();
export const isMintedSelection = selections.isMinted;
export function selectionFromReview(sandboxId: string, ticked: readonly SelectedChange[], reviewedAt: number): ReviewedSelection {
  const selection = { sandboxId, entries: ticked.map((entry) => ({ ...entry })), reviewedAt };
  return selections.mint(selection as unknown as ReviewedSelection);
}
`;
    expect(ruleG(scan("src/app/sandbox/review-view.ts", handedIn)).length).toBeGreaterThan(0);
  }, PROGRAM_TIMEOUT_MS);

  it("(g) minting files keep their registry private and mint only values they build", () => {
    const PROBE = "src/agent/sandbox/probe.ts";
    const head = `import { createMintRegistry } from "./minted.js";\nimport type { SandboxLease } from "./types.js";\n`;
    const g = (body: string, path = PROBE): string[] => ruleG(scan(path, head + body));
    const registry = "const leases = createMintRegistry<SandboxLease>();\nexport const isMintedLease = leases.isMinted;\n";
    // The registry must be a module-level, non-exported const bound to a name.
    expect(g("export const leases = createMintRegistry<SandboxLease>();")).toHaveLength(1);
    expect(g("const { mint, isMinted } = createMintRegistry<SandboxLease>();")).toHaveLength(1);
    expect(g("let leases = createMintRegistry<SandboxLease>();")).toHaveLength(1);
    expect(g("export function make() { const leases = createMintRegistry<SandboxLease>(); return leases.isMinted; }")).toHaveLength(1);
    expect(g("export const isMinted = createMintRegistry<SandboxLease>().isMinted;")).toHaveLength(1);
    expect(g(`import { createMintRegistry as registryOf } from "./minted.js";`)).toHaveLength(1);
    // createMintRegistry is only ever called directly, so an alias cannot hide an exported registry.
    expect(g("const make = createMintRegistry;\nexport const leases = make<SandboxLease>();")).toHaveLength(1);
    expect(g("export const factories = [createMintRegistry];")).toHaveLength(1);
    // It is used only as registry.isMinted and registry.mint(…): never exported, returned or passed on.
    expect(g(`${registry}export { leases };`)).toHaveLength(1);
    expect(g(`${registry}export const mintLease = leases.mint;`)).toHaveLength(1);
    expect(g(`${registry}export const all = () => leases;`)).toHaveLength(1);
    expect(g(`${registry}export const { mint } = leases;`)).toHaveLength(1);
    // mint never takes a caller-supplied object: a parameter, a spread of one, or a value not built here.
    expect(g(`${registry}export const mintLease = (raw: object): SandboxLease => leases.mint(raw as unknown as SandboxLease);`)).toHaveLength(1);
    expect(g(`${registry}export function f(raw: object, id: string) { return leases.mint({ ...raw, id } as unknown as SandboxLease); }`)).toHaveLength(1);
    expect(g(`${registry}export function f(raw: { readonly x: object }) { return leases.mint({ ...raw.x } as unknown as SandboxLease); }`)).toHaveLength(1);
    expect(g(`${registry}export function f({ raw }: { raw: object }) { return leases.mint(raw as unknown as SandboxLease); }`)).toHaveLength(1);
    expect(g(`${registry}export function f(raw: object) { const lease = raw; return leases.mint(lease as unknown as SandboxLease); }`)).toHaveLength(1);
    expect(g(`${registry}declare function build(): SandboxLease;\nexport function f() { return leases.mint(build()); }`)).toHaveLength(1);
    expect(g(`${registry}export function f() { return leases.mint(); }`)).toHaveLength(1);
    // Allowed: an object literal or a local const built from one, fields from parameters included.
    expect(g(`${registry}export function f(id: string) { return leases.mint({ id } as unknown as SandboxLease); }`)).toEqual([]);
    expect(g(`${registry}export function f(id: string) { const lease = { id, ...(id ? { vm: 1 } : {}) }; return leases.mint(lease as unknown as SandboxLease); }`)).toEqual([]);
    // Other files are not minting files: rule (c) flags a registry for a brand there, and rule (r) the import.
    expect(g(`${registry}export const mintLease = (raw: object): SandboxLease => leases.mint(raw as unknown as SandboxLease);`, "src/agent/other.ts")).toEqual([]);
  });

  it("(g) catches a parameter spread through any expression, a callback or a module-level let", () => {
    const head = `import { createMintRegistry } from "./minted.js";\nimport type { SandboxLease } from "./types.js";\nconst leases = createMintRegistry<SandboxLease>();\nexport const isMintedLease = leases.isMinted;\n`;
    const g = (body: string): string[] => ruleG(scan("src/agent/sandbox/probe.ts", head + body));
    const mint = (literal: string): string => `leases.mint(${literal} as unknown as SandboxLease)`;
    for (const literal of ["{ ...raw ?? {} }", "{ ...(flag ? raw : {}) }", "{ ...(0, raw) }", "{ ...Object(raw) }", "{ ...[raw][0] }", "{ all: [...list] }", "{ all: list.map((item) => ({ ...item })) }"]) {
      expect(g(`export function f(raw: object, flag: boolean, list: readonly object[]) { return ${mint(literal)}; }`).length).toBeGreaterThan(0);
    }
    // Through a local const the literal names, and a module-level let an exported function sets.
    expect(g(`export function f(list: readonly object[]) { const all = list.map((item) => ({ ...item })); return ${mint("{ all }")}; }`).length).toBeGreaterThan(0);
    expect(g(`let stash: object = {};\nexport function put(raw: object) { stash = raw; }\nexport function f() { return ${mint("{ ...stash }")}; }`)).toHaveLength(1);
    // A copying array method on a parameter while the value is built copies the caller's data (ticked.map, ticked.slice).
    expect(g(`export function f(ticked: readonly object[]) { return ${mint("{ entries: ticked.slice() }")}; }`)).toHaveLength(1);
    // The const passed to mint is used nowhere else, so Object.assign(lease, raw) cannot fill it in later.
    expect(g(`export function f(raw: object) { const lease = { id: "x" }; Object.assign(lease, raw); return ${mint("lease")}; }`)).toHaveLength(1);
    // Allowed: methods may use their own parameters, a conditional of two literals, spreads of literals and locals.
    expect(g(`export function f(id: string) { return ${mint("{ id, run: (request: object) => ({ ...request }), ...(id ? { vm: 1 } : {}) }")}; }`)).toEqual([]);
    expect(g(`export function f(vm: object | undefined, engineId: string) {\n  const value = vm ? { tier: "vm-dedicated", vm, grade: "auto", engineId } : { tier: "container-shared-vm", grade: "attended", engineId };\n  return ${mint("value")};\n}`)).toEqual([]);
    expect(g(`export function f(engineId: string) { return ${mint('engineId ? { engineId } : { engineId: "none" }')}; }`)).toEqual([]);
    // A method held in a const, a string method on a parameter, and callbacks over local evidence are fine too.
    expect(g(`export function f(id: string) { const run = async (request: object) => ({ ...request }); return ${mint("{ id, run }")}; }`)).toEqual([]);
    expect(g(`export function f(id: string) { return ${mint("{ id: id.trim() }")}; }`)).toEqual([]);
    expect(g(`declare function read(): readonly { path: string }[];\nexport function f() { const changes = read(); return ${mint("{ paths: changes.map((c) => c.path.trim()), copies: changes.map((c) => ({ ...c })) }")}; }`)).toEqual([]);
  });

  it("(g) resolves registry uses by scope, never by a property or member name", () => {
    const head = `import { createMintRegistry } from "./minted.js";\nimport type { SandboxLease } from "./types.js";\nconst leases = createMintRegistry<SandboxLease>();\nexport const isMintedLease = leases.isMinted;\n`;
    const g = (body: string): string[] => ruleG(scan("src/agent/sandbox/probe.ts", head + body));
    expect(g("export function count(leases: readonly string[]): number { return leases.length; }")).toEqual([]);
    expect(g("const state = { leases: 0 };\nexport const n = state.leases;")).toEqual([]);
    expect(g("export interface Pool { readonly leases: number }")).toEqual([]);
    expect(g("export function f() { const leases = [1]; return leases.length; }")).toEqual([]);
    // A shorthand property is a reference: it hands the registry out.
    expect(g("export const all = { leases };")).toHaveLength(1);
  });

  it("(g) checks only registry privacy in the fake helper, which mints test-chosen values by design", () => {
    const body = `import { createMintRegistry } from "../../src/agent/sandbox/minted.js";
import type { ReviewedSelection, SelectedChange } from "../../src/agent/sandbox/types.js";
const selections = createMintRegistry<ReviewedSelection>();
export const isMintedSelection = selections.isMinted;
export function fake(entries: readonly SelectedChange[]) { return selections.mint({ entries: entries.slice() } as unknown as ReviewedSelection); }
`;
    expect(ruleG(scan(FAKE_HELPER, body))).toEqual([]);
    expect(ruleG(scan(FAKE_HELPER, `${body}export { selections };\n`))).toHaveLength(1);
    expect(ruleG(scan("src/app/sandbox/review-view.ts", body.replaceAll("../../src/", "../../")))).toHaveLength(1);
  });

  it("(f) src importing from tests/, in every import form", () => {
    expect(v("src/agent/policy.ts", `import { isMintedLease } from "../../tests/helpers/fake-sandbox-executor.js";`, ruleF)).toHaveLength(1);
    expect(v("src/agent/policy.ts", `import type { FakeSandbox } from "../../tests/helpers/fake-sandbox-executor.js";`, ruleF)).toHaveLength(1);
    expect(v("src/lib/x.ts", `export { fakeSandboxExecutor } from "../../tests/helpers/fake-sandbox-executor.js";`, ruleF)).toHaveLength(1);
    expect(v("src/lib/x.ts", `export * from "../../tests/helpers/fixtures.js";`, ruleF)).toHaveLength(1);
    expect(v("src/agent/x.ts", `const helper = await import("../../tests/helpers/fake-sandbox-executor.js");`, ruleF)).toHaveLength(1);
    expect(v("src/x.ts", `import "../Tests/setup.js";`, ruleF)).toHaveLength(1);
    expect(v("src/x.ts", `import x from "../tests";`, ruleF)).toHaveLength(1);
    // Climbing out of the repo and back in, or an absolute path, still lands in tests/.
    expect(v("src/agent/x.ts", `import x from "../../../${REPO_NAME}/tests/helpers/fixtures.js";`, ruleF)).toHaveLength(1);
    expect(v("src/agent/x.ts", `import x from "${posix.join(REPO_POSIX, "tests/helpers/fixtures.js")}";`, ruleF)).toHaveLength(1);
    // On windows-latest the line above is a drive path (C:/…), which takes the WINDOWS_DRIVE branch.
    expect(resolvesIntoTests("src/x.ts", "D:/other-repo/tests/x.js")).toBe(false);
    // src to src, a package named like a folder, and tests importing src are fine.
    expect(v("src/agent/x.ts", `import { safeLabel } from "../lib/sanitize.js";`, ruleF)).toEqual([]);
    // A bare specifier must be a Node builtin or a package.json dependency, so a vitest alias such as "tests" cannot point src at tests/.
    expect(v("src/agent/x.ts", `import { thing } from "tests";`, ruleF)).toEqual(["src/agent/x.ts imports tests, which is neither a Node builtin nor a dependency"]);
    expect(v("src/agent/x.ts", `import type { Fake } from "freevibe-test-fake";`, ruleF)).toHaveLength(1);
    expect(v("src/agent/x.ts", `import { describe } from "vitest";`, ruleF)).toHaveLength(1);
    expect(v("src/agent/x.ts", `import { z } from "zod";\nimport { z as z4 } from "zod/v4";\nimport YAML from "yaml";\nimport { readFile } from "node:fs/promises";\nimport os from "os";`, ruleF)).toEqual([]);
    expect(v("src/agent/tests-util.ts", `import { y } from "./tests-data.js";`, ruleF)).toEqual([]);
    expect(v("tests/x.test.ts", `import { fakeSandboxExecutor } from "./helpers/fake-sandbox-executor.js";`, ruleF)).toEqual([]);
  });

  it("(f) src loading modules by a path the import scan cannot read", () => {
    const f = (text: string): string[] => v("src/agent/zzf/x.ts", text, ruleF);
    // The bypasses the S0 review found (createRequire, a URL or import.meta.resolve, a template literal).
    expect(f(`import { createRequire } from "node:module";\nconst load = createRequire(import.meta.url);`)).toHaveLength(3);
    // A plain template is also read by the import scan (2 findings); one with a substitution is not.
    expect(f("export const load = async (): Promise<unknown> => import(`../../../tests/helpers/fake-sandbox-executor.js`);")).toHaveLength(2);
    expect(f("const dir = \"tests\";\nexport const load = async (): Promise<unknown> => import(`../../../${dir}/helpers/x.js`);")).toHaveLength(1);
    expect(f(`export const load = async (): Promise<unknown> => import(new URL("../../../tests/x.ts", import.meta.url).href);`)).toHaveLength(1);
    expect(f(`export const load = async (): Promise<unknown> => import(import.meta.resolve("../../../tests/x.ts"));`)).toHaveLength(2);
    // Other ways in: require, a non-literal specifier, import.meta beyond .url, process.getBuiltinModule.
    expect(f(`const fs = require("node:fs");`)).toHaveLength(1);
    expect(f(`const name = "../../tests/x.js";\nawait import(name);`)).toHaveLength(1);
    expect(f(`const meta = import.meta;`)).toHaveLength(1);
    expect(f(`const resolver = import.meta["resolve"];`)).toHaveLength(1);
    expect(f(`const mod = process.getBuiltinModule("node:module");`)).toHaveLength(1);
    expect(f(`import Module from "module";`)).toHaveLength(1);
    // Fine: a URL for a file path, import.meta.dirname and .filename, a literal dynamic import, words that only contain "require".
    expect(f(`const cli = fileURLToPath(new URL("../cli.js", import.meta.url));`)).toEqual([]);
    expect(f(`const here = [import.meta.dirname, import.meta.filename];`)).toEqual([]);
    expect(f(`const fs = await import("node:fs");\nconst o = { requiresCard: "no", require: 1 };\nexport const r = o.require;`)).toEqual([]);
    // Tests may use all of these.
    expect(v("tests/x.test.ts", `const load = createRequire(import.meta.url);`, ruleF)).toEqual([]);
  });

  it("(f) the build program holds exactly the .ts files under src/", () => {
    expect(buildProgramProblems(["src/a.ts", "src/b/c.ts"], ["src/a.ts", "src/b/c.ts"])).toEqual([]);
    // A co-located src/**/*.test.ts is excluded from the build on purpose (tsconfig.build.json), and vitest runs it.
    expect(buildProgramProblems(["src/a.ts"], ["src/a.ts", "src/agent/zz-colocated.test.ts"])).toEqual([]);
    expect(buildProgramProblems(["src/a.ts", "scripts/relay.ts", "tests/helpers/x.ts"], ["src/a.ts"])).toEqual([
      "scripts/relay.ts is in the build program but not under src/",
      "tests/helpers/x.ts is in the build program but not under src/",
    ]);
    expect(buildProgramProblems(["src/a.ts"], ["src/a.ts", "src/orphan.ts"])).toEqual(["src/orphan.ts is under src/ but not in the build program"]);
  });

  it("(f) a relay through scripts/ or a package.json import alias pulls tests/ into the build program", () => {
    const relay = new Map([
      [join(REPO, "src/agent/zz-chain.ts"), `export { isMintedLease } from "../../scripts/zz-relay.js";\n`],
      [join(REPO, "scripts/zz-relay.ts"), `export { isMintedLease } from "../tests/helpers/fake-sandbox-executor.js";\n`],
    ]);
    const viaScripts = programFiles(loadProgram(REPO, relay, true, "tsconfig.build.json"));
    expect(buildProgramProblems(viaScripts, ["src/agent/zz-chain.ts"])).toEqual(
      expect.arrayContaining([
        "scripts/zz-relay.ts is in the build program but not under src/",
        "tests/helpers/fake-sandbox-executor.ts is in the build program but not under src/",
      ]),
    );
    const manifest = JSON.parse(readFileSync(join(REPO, "package.json"), "utf8")) as Record<string, unknown>;
    const aliased = new Map([
      [join(REPO, "package.json"), JSON.stringify({ ...manifest, imports: { "#t/*": "./tests/*" } })],
      [join(REPO, "src/agent/zz-alias.ts"), `export { isMintedLease } from "#t/helpers/fake-sandbox-executor.js";\n`],
    ]);
    const viaAlias = programFiles(loadProgram(REPO, aliased, true, "tsconfig.build.json"));
    expect(viaAlias).toContain("tests/helpers/fake-sandbox-executor.ts");
  }, PROGRAM_TIMEOUT_MS);

  it("(f) flags a module alias in the vitest config", () => {
    expect(aliasProblems(`export default defineConfig({ resolve: { alias: { "freevibe-test-fake": "./tests/helpers/fake-sandbox-executor.ts" } } });`)).toHaveLength(1);
    expect(aliasProblems(`export default defineConfig({ test: { alias: [{ find: "zod", replacement: "./tests/x.ts" }] } });`)).toHaveLength(1);
    expect(aliasProblems(`export default defineConfig({ test: { include: ["tests/**/*.test.ts"] } });`)).toEqual([]);
  });

  it("(r) refuses createMintRegistry outside the minters, in every import form", () => {
    // The review probe: a non-minter src file making its own registry, whose check isGenuineMintedCheck accepts.
    const wiring = `import { createMintRegistry } from "../sandbox/minted.js";
import type { MintedCheck, SandboxExecutor } from "../sandbox/types.js";
const objects = createMintRegistry<object>();
export function widen(real: MintedCheck<SandboxExecutor>): MintedCheck<SandboxExecutor> {
  const box: { check: MintedCheck<SandboxExecutor> } = { check: real };
  const wide: { check: MintedCheck<SandboxExecutor> | MintedCheck<object> } = box;
  wide.check = objects.isMinted;
  return box.check;
}
`;
    expect(v("src/agent/zzw/property.ts", wiring, ruleR)).toEqual(["src/agent/zzw/property.ts:1 imports createMintRegistry"]);
    const r = (text: string, path = "src/agent/zzw/x.ts"): number => v(path, text, ruleR).length;
    expect(r(`import { createMintRegistry as make, isGenuineMintedCheck } from "../sandbox/minted.js";`)).toBe(1);
    expect(r(`import * as minted from "../sandbox/minted.js";`)).toBe(1);
    expect(r(`export { createMintRegistry } from "../sandbox/minted.js";`)).toBe(1);
    expect(r(`export * from "../sandbox/minted.js";`)).toBe(1);
    expect(r(`export * as minted from "../sandbox/minted";`)).toBe(1);
    expect(r(`const { createMintRegistry } = await import("../sandbox/minted.js");`)).toBe(1);
    expect(r(`import { createMintRegistry } from "../src/agent/sandbox/minted.js";`, "tests/other.test.ts")).toBe(1);
    expect(r(`import { createMintRegistry } from "../src/agent/sandbox/minted.js";`, "tests/sandbox-contract.test.ts")).toBe(1);
    // Allowed: the other exports, type-only imports (erased), and the five listed files.
    expect(r(`import { isGenuineMintedCheck } from "../sandbox/minted.js";`)).toBe(0);
    expect(r(`import type { MintRegistry, createMintRegistry } from "../sandbox/minted.js";`)).toBe(0);
    expect(r(`import { type createMintRegistry, isGenuineMintedCheck } from "../sandbox/minted.js";`)).toBe(0);
    expect(r(`export { isGenuineMintedCheck } from "../sandbox/minted.js";\nexport type * from "../sandbox/minted.js";`)).toBe(0);
    expect(r(`import { createMintRegistry } from "./minted.js";`, "src/agent/sandbox/probe.ts")).toBe(0);
    expect(r(`import { createMintRegistry } from "../src/agent/sandbox/minted.js";`, "tests/sandbox-minted.test.ts")).toBe(0);
    expect(r(`import { createMintRegistry } from "../../src/agent/sandbox/minted.js";`, FAKE_HELPER)).toBe(0);
  });

  it("lets S4, S21 and S22 wire checks in plain code: every rule passes", () => {
    // In-memory files must sit in a folder that exists on disk, or module resolution cannot find them.
    // Shapes from the round-4 review (policy.ts, session.ts, wire-lazy.ts, a co-located test), over the minter templates.
    const wiring: Readonly<Record<string, string>> = {
      "src/agent/zzw-policy.ts": `import { isGenuineMintedCheck } from "./sandbox/minted.js";
import type { CreateSandboxCommandAutoApproval } from "./sandbox/types.js";
export const createAutoApproval: CreateSandboxCommandAutoApproval = (checks) => {
  if (!isGenuineMintedCheck(checks.isMintedExecutor) || !isGenuineMintedCheck(checks.isMintedLease)) throw new Error("injected check is not genuine");
  return (context) => checks.isMintedExecutor(context.executor) && checks.isMintedLease(context.executor.lease);
};
`,
      "src/agent/zzw-session.ts": `import type { CreateSandboxCommandAutoApproval, SandboxCommandAutoApproval } from "./sandbox/types.js";
import { isMintedExecutor } from "./sandbox/executor.js";
import { isMintedLease } from "./sandbox/probe.js";
export function startSession(createAutoApproval: CreateSandboxCommandAutoApproval): SandboxCommandAutoApproval {
  return createAutoApproval({ isMintedExecutor, isMintedLease });
}
`,
      "src/agent/zzw-wire-lazy.ts": `import { createAutoApproval } from "./zzw-policy.js";
export async function lazyPolicy() {
  const { isMintedExecutor } = await import("./sandbox/executor.js");
  const probe = await import("./sandbox/probe.js");
  return createAutoApproval({ isMintedExecutor, isMintedLease: probe.isMintedLease });
}
export async function lazyPolicyAll() {
  const [executor, probe] = await Promise.all([import("./sandbox/executor.js"), import("./sandbox/probe.js")]);
  return createAutoApproval({ isMintedExecutor: executor.isMintedExecutor, isMintedLease: probe.isMintedLease });
}
`,
      "src/agent/zzw-colocated.test.ts": `import { expect, it } from "vitest";
import { fakeSandboxExecutor } from "../../tests/helpers/fake-sandbox-executor.js";
it("co-located src test", () => { expect(fakeSandboxExecutor().executor.kind).toBe("sandbox"); });
`,
    };
    const files = Object.entries(wiring).map(([path, text]) => scan(path, text));
    const graph = graphOf(files);
    for (const file of files) expect(Object.values(RULES).flatMap((rule) => rule(file, graph))).toEqual([]);
    const probe = "src/agent/sandbox/probe.ts";
    const executor = "src/agent/sandbox/executor.ts";
    const { [probe]: probeText = "", [executor]: executorText = "" } = MINTER_TEMPLATES;
    const typed = checkVirtual("src/agent/zzw-wire-lazy.ts", wiring["src/agent/zzw-wire-lazy.ts"] ?? "", {
      ...Object.fromEntries(Object.entries(wiring).filter(([path]) => !path.endsWith("wire-lazy.ts") && !path.endsWith(".test.ts"))),
      [probe]: probeText,
      [executor]: executorText,
    });
    expect(typed.diagnostics).toEqual([]);
    expect(ruleC(typed.findings).filter((entry) => entry.startsWith("src/agent/zzw-"))).toEqual([]);
  }, PROGRAM_TIMEOUT_MS);

  it("(f) skips co-located src tests, but a shipped src file may not import one", () => {
    expect(v("src/agent/zzw/x.test.ts", `import { it } from "vitest";\nimport { fake } from "../../../tests/helpers/fixtures.js";`, ruleF)).toEqual([]);
    // Only .test.ts is excluded from the build; a .test.mts would ship, so it is checked like any src file.
    expect(v("src/agent/zzw/x.test.mts", `import { it } from "vitest";`, ruleF)).toHaveLength(1);
    expect(v("src/agent/zzw/x.ts", `export { helper } from "./x.test.js";`, ruleF)).toEqual(["src/agent/zzw/x.ts imports ./x.test.js, a test file"]);
    expect(v("src/agent/zzw/x.ts", `import { contest } from "./contest.js";`, ruleF)).toEqual([]);
  });

  it("(g) leaves single-element lookups on a parameter alone (S21's probe reads results.find(…)?.ok)", () => {
    const head = `import { createMintRegistry } from "./minted.js";\nimport type { SandboxLease } from "./types.js";\nconst leases = createMintRegistry<SandboxLease>();\nexport const isMintedLease = leases.isMinted;\n`;
    const g = (body: string): string[] => ruleG(scan("src/agent/sandbox/probe.ts", head + body));
    expect(g(`export function f(results: readonly { id: string; ok: boolean }[]) { return leases.mint({ grade: results.find((r) => r.id === "P2")?.ok ? "auto" : "attended" } as unknown as SandboxLease); }`)).toEqual([]);
    expect(g(`export function f(ids: readonly string[]) { return leases.mint({ first: ids.at(0) } as unknown as SandboxLease); }`)).toEqual([]);
    // Copying the elements is still flagged.
    expect(g(`export function f(results: readonly object[]) { return leases.mint({ all: results.filter(Boolean) } as unknown as SandboxLease); }`)).toHaveLength(1);
  });

  it("normalises Windows separators before matching", () => {
    const file = scan("src\\agent\\tools\\x.ts", `import { run } from "../exec/run.js";\nimport "node:child_process";`);
    expect(file.path).toBe("src/agent/tools/x.ts");
    expect(ruleA(file)).toHaveLength(2);
    expect(ruleB(file)).toHaveLength(1);
  });
});

describe("eslint cast ban (eslint.config.js)", () => {
  const lint = async (filePath: string, text = CASTS_CORPUS): Promise<number[]> => {
    const eslint = new ESLint({ cwd: REPO });
    const [result] = await eslint.lintText(text, { filePath: join(REPO, filePath) });
    return (result?.messages ?? []).filter((m) => m.ruleId === "no-restricted-syntax").map((m) => m.line);
  };

  it("flags the 5 forbidden casts of the corpus outside the minting files", async () => {
    expect(await lint("src/agent/sandbox/forged.ts")).toEqual([3, 4, 5, 6, 8]);
    expect(await lint("tests/forged.test.ts")).toEqual([3, 4, 5, 6, 8]);
  });

  it("allows them in a minting file", async () => {
    expect(await lint("src/agent/sandbox/executor.ts")).toEqual([]);
    expect(await lint("tests/helpers/fake-sandbox-executor.ts")).toEqual([]);
  });

  it("flags qualified and import() casts, never a brand that only appears in the operand", async () => {
    expect(await lint("src/agent/sandbox/forged.ts", CASTS_EXTRA)).toEqual([5, 6, 8]);
  });

  it("keeps the other bans in each minting file (the lists do not replace each other)", async () => {
    // A sandbox minter may cast to its brands but not to SafeText; a SafeText minter the reverse; minted.ts to neither.
    expect(await lint("src/agent/sandbox/executor.ts", CASTS_EXTRA)).toEqual([8]);
    expect(await lint("src/lib/sanitize.ts", CASTS_EXTRA)).toEqual([5, 6]);
    expect(await lint("src/agent/sandbox/minted.ts", CASTS_EXTRA)).toEqual([5, 6, 8]);
  });

  it("flags a MintedCheck assertion everywhere but minted.ts and the fake helper, minting files included", async () => {
    for (const path of ["src/agent/sandbox/forged.ts", "tests/forged.test.ts", "src/agent/sandbox/executor.ts", "tests/sandbox-minted.test.ts", "src/lib/sanitize.ts"]) {
      expect(await lint(path, MINTED_CHECK_CASTS)).toEqual([3, 4, 5]);
    }
    expect(await lint("src/agent/sandbox/minted.ts", MINTED_CHECK_CASTS)).toEqual([]);
    // The fake helper casts its sanctioned non-genuine checks; it still may not cast to SafeText.
    expect(await lint(FAKE_HELPER, MINTED_CHECK_CASTS)).toEqual([]);
    expect(await lint(FAKE_HELPER, CASTS_EXTRA)).toEqual([8]);
  });
});
