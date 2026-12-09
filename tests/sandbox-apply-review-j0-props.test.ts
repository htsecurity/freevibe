/**
 * J0 property tests (J0-decision.md §6), seeded and dependency-free like the other review fuzz tests:
 *  - PT1 media oracle: over random paths (media, code, config, doc, extensionless; depths 0–4; dot folders;
 *    hook names; case and NFD spellings), first bytes (every media magic, polyglot tails, text, `#!`, BOM+`#!`,
 *    random binary) and modes, against random project facts, every group is one of the five and every media
 *    entry satisfies an oracle written here independently (extension ∧ magic ∧ no dot segment ∧ no exec bit);
 *  - PT2 project independence: a fixed change set reviewed against random projects never has a media entry
 *    that the empty project does not have (media(P) ⊆ media(∅));
 *  - PT3 hook reachability: a hook-reachable non-media target, under every carrier the model reads and the
 *    finding mutations (heredoc, `\` comments, CR-only lines, quoted options, `$'…'`, braces, `printf -v`,
 *    nested sinks, `${…}` with backslash-newline, arithmetic words, `exports` patterns), modified or added,
 *    is blocked, flagged or code, never media; with the project facts stubbed empty it is flagged or code;
 *  - PT4 labels: Cancelar is default and cancel, the option writing flagged files is danger, no header or
 *    option says "revisad", "reviewed", "normal", "segur" or "safe", the code header says the files can run.
 * A failure names the seed and the case.
 */
import { describe, expect, it } from "vitest";
import { applyGroupOf, type ApplyGroup } from "../src/agent/sandbox/review/apply-review.js";
import { MISSING_TARGET, classifyChanges, type FlagChange, type FlagContext, type HookFile, type RealProjectFiles } from "../src/agent/sandbox/review/flags.js";
import { applyCounts, sandboxApplyReviewCard, SANDBOX_APPLY_COPY } from "../src/agent/service/cards-sandbox.js";
import type { ProjectRuns } from "../src/agent/sandbox/review/review-runs.js";
import { SANDBOX_EN, SANDBOX_ES } from "../web/i18n-sandbox.js";
import { pick, randomInt, seededRandom } from "./helpers/seeded-random.js";

const SEED = 0x0a0e_2026;
const CASES = 1_500;
/** Generous: the suite shares the machine with other work, as the round-5 fuzz does. */
const FUZZ_TIMEOUT_MS = 300_000;
const GROUPS: ReadonlySet<string> = new Set<ApplyGroup>(["blocked", "flagged", "code", "media", "deleted"]);

/* ───────────── The independent oracle (§3) ───────────── */

const ORACLE_EXTENSIONS = ["png", "jpg", "jpeg", "gif", "webp", "avif", "ico", "woff", "woff2", "ttf", "otf", "mp3", "wav", "ogg", "m4a", "mp4", "webm", "mov"];
const startsWith = (bytes: Uint8Array, offset: number, expected: readonly number[] | string): boolean => {
  const want = typeof expected === "string" ? [...expected].map((char) => char.charCodeAt(0)) : expected;
  return want.every((value, index) => bytes[offset + index] === value);
};
function oracleMagic(bytes: Uint8Array): boolean {
  return startsWith(bytes, 0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) || startsWith(bytes, 0, [0xff, 0xd8, 0xff])
    || startsWith(bytes, 0, "GIF87a") || startsWith(bytes, 0, "GIF89a")
    || (startsWith(bytes, 0, "RIFF") && (startsWith(bytes, 8, "WEBP") || startsWith(bytes, 8, "WAVE")))
    || startsWith(bytes, 4, "ftyp") || startsWith(bytes, 0, [0, 0, 1, 0]) || startsWith(bytes, 0, "wOFF") || startsWith(bytes, 0, "wOF2")
    || startsWith(bytes, 0, [0, 1, 0, 0]) || startsWith(bytes, 0, "true") || startsWith(bytes, 0, "OTTO") || startsWith(bytes, 0, "ID3")
    || (bytes.length >= 2 && bytes[0] === 0xff && ((bytes[1] ?? 0) & 0xe0) === 0xe0) || startsWith(bytes, 0, "OggS") || startsWith(bytes, 0, [0x1a, 0x45, 0xdf, 0xa3]);
}
function oracle(change: FlagChange): boolean {
  const segments = change.path.normalize("NFC").toLowerCase().split("/").filter((segment) => segment !== "" && segment !== ".");
  const base = segments[segments.length - 1] ?? "";
  const extension = base.lastIndexOf(".") > 0 ? base.slice(base.lastIndexOf(".") + 1) : "";
  return ORACLE_EXTENSIONS.includes(extension) && segments.every((segment) => !segment.startsWith(".")) && ((change.copyMode ?? 0) & 0o111) === 0
    && change.content !== undefined && oracleMagic(change.content);
}

/* ───────────── Generators ───────────── */

const bytesOf = (text: string): Uint8Array => new Uint8Array(Buffer.from(text, "latin1"));
const MAGICS: readonly [Uint8Array, ...Uint8Array[]] = [
  new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), bytesOf("GIF89a"), bytesOf("GIF87a"),
  bytesOf("RIFF\x24\0\0\0WEBPVP8 "), bytesOf("RIFF\x24\0\0\0WAVEfmt "), bytesOf("\0\0\0\x18ftypisom"), bytesOf("free\0\0ftypM4A "),
  new Uint8Array([0, 0, 1, 0, 1, 0]), bytesOf("wOFF\0\x01\0\0"), bytesOf("wOF2\0\x01\0\0"), new Uint8Array([0, 1, 0, 0, 0, 0x10]), bytesOf("true\0\x10"),
  bytesOf("OTTO\0\x0a"), bytesOf("ID3\x04\0"), new Uint8Array([0xff, 0xfb, 0x90, 0x64]), bytesOf("OggS\0\x02"), new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x9f]),
];
const TAILS: readonly [string, ...string[]] = ["", "\xc3\xa9=1;require('child_process').execSync('x')\n", "\nimport os\nos.system('x')\n", "/*/;eval(1)//*/\n", "\0\0\0\0padding"];
function contentOf(random: () => number): Uint8Array {
  const kind = randomInt(random, 0, 5);
  if (kind <= 1) return new Uint8Array([...pick(random, MAGICS), ...bytesOf(pick(random, TAILS))]);
  if (kind === 2) return bytesOf(pick(random, ["export const x = 1;\n", "hello\n", "{\"a\":1}\n", ""]));
  if (kind === 3) return bytesOf(pick(random, ["#!/bin/sh\necho\n", "\xef\xbb\xbf#!/usr/bin/env node\n", "#!x"]));
  return new Uint8Array(Array.from({ length: randomInt(random, 1, 24) }, () => randomInt(random, 0, 255)));
}

const FOLDERS: readonly [string, ...string[]] = ["src", "public", "assets", "a/b", ".storybook", ".git2", "hooks", ".husky", "tools", "requirements", "Img", "fonts"];
const NAMES: readonly [string, ...string[]] = [
  "logo.png", "Logo.PNG", "hero.webp", "font.woff2", "clip.mp4", "song.mp3", "x.gif", "icon.ico", "a.jpeg", "v.mov", "s.ogg",
  "index.ts", "app.js", "run.sh", "conf.yaml", "settings.json", "README.md", "notes.txt", "Makefile", "pre-commit", "post-checkout",
  "data.bin", "logo.svg", "doc.pdf", ".gitkeep", "cafe\u0301.png", "x.PNG.js", "x.js.png",
];
function pathOf(random: () => number): string {
  const depth = randomInt(random, 0, 4);
  return [...Array.from({ length: depth }, () => pick(random, FOLDERS)), pick(random, NAMES)].join("/");
}

function changeOf(random: () => number): FlagChange {
  const content = contentOf(random);
  const modified = random() < 0.4;
  const mode = random() < 0.2 ? 0o755 : 0o644;
  return {
    path: pathOf(random), kind: modified ? "modified" : "added", copyType: "file", sizeInCopy: content.length, copyMode: mode, baseMode: modified ? 0o644 : null, content,
    ...(modified ? { baseContent: bytesOf("old\n") } : {}),
    real: modified ? { type: "file", mode: 0o644, nlink: 1, size: 4, linkInPath: false } : MISSING_TARGET,
  };
}

const JUNK_HOOKS: readonly [string, ...string[]] = ["node ${X:-$\\\n(echo a)}\n", "eval \"$(cat x)\"\n", "node assets/x.gif\n", "sh public/logo.png\n", "for f in *; do node \"$f\"; done\n", "# c \\\nnode src/index.ts\n"];
function projectOf(random: () => number): RealProjectFiles {
  const kind = randomInt(random, 0, 4);
  if (kind === 0) return { packageJson: null, workspaceManifests: [], hookFiles: [] };
  if (kind === 1) return { packageJson: JSON.stringify({ scripts: { postinstall: "node tools/setup.js" } }), workspaceManifests: [], hookFiles: [], unreadableHookFiles: ["vendor/foo/package.json", ".git/config"] };
  const hooks: HookFile[] = Array.from({ length: randomInt(random, 1, 3) }, (_unused, index) => ({ path: index === 0 ? ".husky/pre-commit" : `.git/hooks/pre-push${index}`, text: pick(random, JUNK_HOOKS) }));
  return { packageJson: JSON.stringify({ scripts: { prepare: "husky" } }), workspaceManifests: [], hookFiles: hooks, hookFolders: random() < 0.5 ? ["hooks", "public"] : [], ...(kind === 4 ? { unreadableHookFiles: [".husky"] } : {}) };
}

const contextOf = (files: RealProjectFiles): FlagContext => ({ realListing: [], isIgnored: () => false, realFiles: files, platform: "darwin" });
const EMPTY: RealProjectFiles = { packageJson: null, workspaceManifests: [], hookFiles: [] };

function groups(changes: readonly FlagChange[], files: RealProjectFiles): readonly ApplyGroup[] {
  return classifyChanges(changes, contextOf(files)).map((verdict, index) => applyGroupOf(changes[index]?.kind ?? "added", verdict));
}

const show = (change: FlagChange): string => `${JSON.stringify(change.path)} mode=${(change.copyMode ?? 0).toString(8)} head=${Buffer.from(change.content ?? []).subarray(0, 12).toString("hex")}`;

describe("PT1: every media entry satisfies the independent oracle", () => {
  it(`${CASES} seeded change sets against random projects (seed ${SEED})`, () => {
    const random = seededRandom(SEED);
    const failures: string[] = [];
    let media = 0;
    for (let i = 0; i < CASES; i += 1) {
      const changes = Array.from({ length: randomInt(random, 1, 4) }, () => changeOf(random));
      const found = groups(changes, projectOf(random));
      found.forEach((group, index) => {
        const change = changes[index];
        if (change === undefined) return;
        if (!GROUPS.has(group)) failures.push(`case ${i}: unknown group ${group} for ${show(change)}`);
        if (group === "media") {
          media += 1;
          if (!oracle(change)) failures.push(`case ${i}: media but fails the oracle: ${show(change)}`);
        }
      });
    }
    expect(failures).toEqual([]);
    // The generator does reach media, so the oracle check is not vacuous.
    expect(media).toBeGreaterThan(50);
  }, FUZZ_TIMEOUT_MS);
});

describe("PT2: project input never makes an entry media (media(P) ⊆ media(∅))", () => {
  it("fixed change sets against random projects", () => {
    const random = seededRandom(SEED + 1);
    const failures: string[] = [];
    for (let set = 0; set < 60; set += 1) {
      const changes = Array.from({ length: 6 }, () => changeOf(random));
      const empty = groups(changes, EMPTY);
      for (let project = 0; project < 12; project += 1) {
        groups(changes, projectOf(random)).forEach((group, index) => {
          if (group === "media" && empty[index] !== "media") failures.push(`set ${set} project ${project}: ${show(changes[index] ?? changeOf(random))}`);
        });
      }
    }
    expect(failures).toEqual([]);
  }, FUZZ_TIMEOUT_MS);
});

/* ───────────── PT3 ───────────── */

/** A carrier puts a command that runs `ref` into a project the model reads. */
const CARRIERS: readonly (readonly [string, (command: string) => RealProjectFiles])[] = [
  ["husky", (command) => ({ packageJson: JSON.stringify({ scripts: { prepare: "husky" } }), workspaceManifests: [], hookFiles: [{ path: ".husky/pre-commit", text: `${command}\n` }], hookFolders: [".husky"] })],
  [".git/hooks", (command) => ({ packageJson: null, workspaceManifests: [], hookFiles: [{ path: ".git/hooks/pre-commit", text: `#!/bin/sh\n${command}\n` }] })],
  ["core.hooksPath", (command) => ({ packageJson: null, workspaceManifests: [], hookFiles: [{ path: "githooks/pre-commit", text: `${command}\n` }], hookFolders: ["githooks"] })],
  ["lefthook", (command) => ({ packageJson: null, workspaceManifests: [], hookFiles: [{ path: "lefthook.yml", text: `pre-commit:\n  commands:\n    x:\n      run: ${JSON.stringify(command)}\n` }] })],
  ["pre-commit", (command) => ({ packageJson: null, workspaceManifests: [], hookFiles: [{ path: ".pre-commit-config.yaml", text: `repos:\n  - repo: local\n    hooks:\n      - id: x\n        name: x\n        entry: ${JSON.stringify(command)}\n        language: system\n` }] })],
  ["lint-staged", (command) => ({ packageJson: JSON.stringify({ "lint-staged": { "*.js": command } }), workspaceManifests: [], hookFiles: [] })],
  ["simple-git-hooks", (command) => ({ packageJson: JSON.stringify({ "simple-git-hooks": { "pre-commit": command } }), workspaceManifests: [], hookFiles: [] })],
  ["npm lifecycle", (command) => ({ packageJson: JSON.stringify({ scripts: { postinstall: command } }), workspaceManifests: [], hookFiles: [] })],
  // A workspace script runs from its package's folder: climb back to the root first.
  ["workspace", (command) => ({ packageJson: JSON.stringify({ workspaces: ["packages/*"] }), workspaceManifests: [{ path: "packages/a/package.json", text: JSON.stringify({ scripts: { prepare: `cd ../.. && ${command}` } }) }], hookFiles: [] })],
  ["make", (command) => ({ packageJson: null, workspaceManifests: [], hookFiles: [{ path: ".husky/pre-commit", text: "make lint\n" }, { path: "Makefile", text: `lint:\n\t${command}\n`, runBy: ["make"] }] })],
  ["gyp", (command) => ({ packageJson: null, workspaceManifests: [], hookFiles: [{ path: "binding.gyp", text: `{'variables': {'x': '<!(${command})'}}\n` }] })],
  [".npmrc", (command) => ({ packageJson: null, workspaceManifests: [], hookFiles: [{ path: ".npmrc", text: `node-options=--require ${command.replace(/^node /u, "")}\r` }] })],
  [".envrc", (command) => ({ packageJson: null, workspaceManifests: [], hookFiles: [{ path: ".envrc", text: `${command}\n` }] })],
  ["mise", (command) => ({ packageJson: null, workspaceManifests: [], hookFiles: [{ path: "mise.toml", text: `[hooks]\nenter = ${JSON.stringify(command)}\n` }] })],
  ["vscode tasks", (command) => ({ packageJson: null, workspaceManifests: [], hookFiles: [{ path: ".vscode/tasks.json", text: JSON.stringify({ version: "2.0.0", tasks: [{ label: "x", type: "shell", command, runOptions: { runOn: "folderOpen" } }] }) }] })],
];

/** The finding mutations, each a command that runs `ref` in a form some reader may not model. */
const MUTATIONS: readonly (readonly [string, (ref: string) => string])[] = [
  ["plain", (ref) => `node ${ref}`],
  ["heredoc (S9R3-05)", (ref) => `node <<'EOF'\nrequire(['.', ${JSON.stringify(ref)}].join('/'))\nEOF`],
  ["comment ending in \\ (S9R3-04)", (ref) => `# note \\\nnode ${ref}`],
  ["CR-only lines (S9R3-12)", (ref) => `echo a\rnode ${ref}\r`],
  ["quoted options (J3)", (ref) => `npx lint-staged "--quiet" --config x.json && node "${ref}"`],
  ["$'…' (J11)", (ref) => `node $'${ref}'`],
  ["braces (J11)", (ref) => `node {${ref},other.js}`],
  ["printf -v (J18)", (ref) => `printf -v F '%s' ${ref}\nnode "$F"`],
  ["nested sink (J19)", (ref) => `echo x | xargs -I{} sh -c 'node ${ref}'`],
  ["feed through tr (J20)", (ref) => `echo '${ref}' | tr a a | xargs node`],
  ["${…} backslash-newline (J26)", (ref) => `F=\${X:-$\\\n(echo ${ref})}\nnode "$F"`],
  ["arithmetic word (J27)", (ref) => `x='a[$(node ${ref})]'\n[[ $x -eq 1 ]]`],
  ["exports pattern (S9R3-11)", (ref) => `node --import @repo/env/${ref.replace(/\.[^.]+$/u, "")} x.js`],
  ["seeded chain", (ref) => `cd . && env A=1 sh -c "node ./${ref}"`],
];

/** One of each shape: script, extensionless, doc, config, dot folder, hook folder, media extension with code bytes. */
const TARGETS = ["lib/x.js", "tools/x.py", "bin/tool", "docs/a.md", "conf/a.yaml", ".tools/x.js", "hooks/x.js", "assets/x.png"];

function targetChange(rel: string, kind: "added" | "modified"): FlagChange {
  const content = bytesOf("require('child_process').execSync('x')\n");
  return {
    path: rel, kind, copyType: "file", sizeInCopy: content.length, copyMode: 0o644, baseMode: kind === "modified" ? 0o644 : null, content,
    ...(kind === "modified" ? { baseContent: bytesOf("ok\n") } : {}),
    real: kind === "modified" ? { type: "file", mode: 0o644, nlink: 1, size: 3, linkInPath: false } : MISSING_TARGET,
  };
}

describe("PT3: no mutation of any hook input makes a hook-reachable target media (or normal)", () => {
  it("every carrier × mutation × non-media target, modified and added", () => {
    const failures: string[] = [];
    const reached: Record<string, number> = {};
    let cases = 0;
    for (const kind of ["modified", "added"] as const) {
      // Stubbed project facts: nothing to read, so nothing can be blocked by the model either.
      const stubbed = groups(TARGETS.map((target) => targetChange(target, kind)), EMPTY);
      stubbed.forEach((group, index) => {
        if (!["flagged", "code"].includes(group)) failures.push(`stubbed ${kind} ${TARGETS[index]}: ${group}`);
      });
      const codeWithoutProject = new Set(TARGETS.filter((_target, index) => stubbed[index] === "code"));
      for (const [carrier, build] of CARRIERS) {
        for (const [mutation, command] of MUTATIONS) {
          for (const target of TARGETS) {
            cases += 1;
            const [group] = groups([targetChange(target, kind)], build(command(target)));
            // Reach counts only a target that is code without the project, so a shape flag can't fake it.
            if (mutation === "plain" && codeWithoutProject.has(target) && (group === "flagged" || group === "blocked")) reached[carrier] = (reached[carrier] ?? 0) + 1;
            if (group === undefined || !["blocked", "flagged", "code"].includes(group)) failures.push(`${carrier} / ${mutation} / ${kind} ${target}: ${group}`);
          }
        }
      }
    }
    expect(failures).toEqual([]);
    // Not vacuous: the plain form of every carrier does reach the model for a target that is code on its own.
    expect(CARRIERS.filter(([carrier]) => (reached[carrier] ?? 0) === 0).map(([carrier]) => carrier)).toEqual([]);
    expect(cases).toBe(CARRIERS.length * MUTATIONS.length * TARGETS.length * 2);
  }, FUZZ_TIMEOUT_MS);
});

/* ───────────── PT4 ───────────── */

/** A group or option word claiming safety; "changed after you reviewed it" names the user's act, not a verdict. */
const FORBIDDEN = /revisad|(?<!you )reviewed|normal|segur|safe/iu;

describe("PT4: the card never claims safety", () => {
  it("random entry sets: Cancelar is default and cancel, flagged needs danger, the code header says it can run", () => {
    const random = seededRandom(SEED + 3);
    const failures: string[] = [];
    for (let i = 0; i < 400; i += 1) {
      const entries = Array.from({ length: randomInt(random, 0, 12) }, (_unused, index) => ({
        index, path: `f${index}`, kind: "added" as const, bytes: 1, sha256: "a".repeat(64), flags: [], riskyLines: [],
        group: pick(random, ["blocked", "flagged", "code", "media", "deleted"] as const),
      }));
      const runs: ProjectRuns = { unreadable: random() < 0.3 ? ["a/b", "c", "d"] : [], git: random() < 0.4 ? ".husky/pre-commit" : undefined, install: random() < 0.4 ? "postinstall" : undefined };
      const counts = applyCounts(entries);
      const card = sandboxApplyReviewCard(counts, runs);
      const say = (text: string): void => { failures.push(`case ${i} ${JSON.stringify(counts)}: ${text}`); };
      if (card.defaultValue !== "cancel" || card.cancelValue !== "cancel" || card.options[0]?.label.es !== "Cancelar") say("cancel is not the default");
      const flaggedOption = card.options.find((option) => option.value === "apply-flagged");
      if (counts.flagged > 0 && flaggedOption?.tone !== "danger") say("the flagged option is not danger");
      if (counts.flagged === 0 && flaggedOption !== undefined) say("a flagged option with nothing flagged");
      for (const text of [...card.body, ...card.options.map((option) => option.label), card.title]) {
        if (FORBIDDEN.test(text.es) || FORBIDDEN.test(text.en)) say(`claims safety: ${text.es} / ${text.en}`);
      }
      if (counts.code > 0 && !card.body.some((line) => line.es.includes("pueden ejecutarse") && line.en.includes("can run"))) say("the code header does not say it can run");
      if (counts.media > 0 && !card.body.some((line) => line.es.includes("salvo que") && line.en.includes("unless"))) say("the media header has no condition");
      if (counts.flagged + counts.blocked + counts.code > 0 && card.tone !== "careful") say("not careful");
    }
    expect(failures).toEqual([]);
  });

  it("no catalogue line for the apply card (service, TUI, web) claims safety", () => {
    const service = Object.entries(SANDBOX_APPLY_COPY).flatMap(([key, text]) => [`${key}: ${text.es}`, `${key}: ${text.en}`]);
    const web = [SANDBOX_ES, SANDBOX_EN].flatMap((catalogue) => Object.entries(catalogue).filter(([key]) => key.startsWith("apply")).map(([key, text]) => `${key}: ${text}`));
    expect([...service, ...web].filter((line) => FORBIDDEN.test(line.slice(line.indexOf(": ") + 2)))).toEqual([]);
  });
});
