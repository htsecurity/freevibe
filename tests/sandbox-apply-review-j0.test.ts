/**
 * J0 (agent-work/resume-2026-12-08/J0-decision.md): the apply review's parser-free floor. Every added or
 * modified entry is blocked, flagged (any raise), media (decided from the entry alone: extension, magic, no
 * dot segment, no exec bit) or code; "normal" is gone. Covered here:
 *  - the replay fixture: every s9sec round 3 probe, the T probes, the media fixtures and the J inputs, each
 *    asserting its group (§5);
 *  - the four parser-free shape rows and the name-table gaps, positive and negative (§2.3);
 *  - the removed unreadable-source fan-out: the change is code and the card's sentence names the source (§2.4);
 *  - the card: headers, the sentence under the code header, options and tone (§4, PT4's fixed cases).
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { reviewSandbox, reviewSandboxChanges, type ApplyGroup, type ApplyReviewEntry } from "../src/agent/sandbox/review/apply-review.js";
import { MISSING_TARGET, classifyChanges, type FlagChange, type FlagContext } from "../src/agent/sandbox/review/flags.js";
import { applyCounts, applyRunLines, sandboxApplyReviewCard } from "../src/agent/service/cards-sandbox.js";
import { J_PROBES, ROUND3_PROBES, T_AND_MEDIA_PROBES, both, dropEnv, modified, probeEnv, put, type Probe, type ProbeEnv } from "./helpers/review-j0-probes.js";

let saved: string | undefined;
beforeEach(() => {
  saved = process.env.HOME;
});
afterEach(() => {
  if (saved === undefined) delete process.env.HOME;
  else process.env.HOME = saved;
});

const verdict = (entry: ApplyReviewEntry): string => `${entry.path} ${entry.group}/${entry.block ?? "-"}/[${entry.flags.join(",")}] ${entry.riskyLines.join(" | ")}`;

async function runProbe(probe: Probe): Promise<readonly ApplyReviewEntry[]> {
  const env = await probeEnv();
  try {
    process.env.HOME = env.base;
    await probe.setup(env);
    return await reviewSandboxChanges(env.root, env.copy, probe.listingCap !== undefined ? { listingCap: probe.listingCap } : {});
  } finally {
    await dropEnv(env);
  }
}

function probeById(probes: readonly Probe[], id: string): Probe {
  const probe = probes.find((candidate) => candidate.id === id);
  if (probe === undefined) throw new Error(`no probe ${id}`);
  return probe;
}

function groupOf(entries: readonly ApplyReviewEntry[], rel: string): ApplyReviewEntry {
  const found = entries.find((entry) => entry.path === rel);
  if (found === undefined) throw new Error(`no entry for ${rel}: ${entries.map(verdict).join("; ")}`);
  return found;
}

const GROUPS: ReadonlySet<string> = new Set<ApplyGroup>(["blocked", "flagged", "code", "media", "deleted"]);

// The sandbox runs only on Apple silicon macOS; these probes use POSIX paths, modes or names Windows lacks.
describe.skipIf(process.platform === "win32")("J0 replay: s9sec round 3 probes (p1–p8), exact groups", () => {
  it.each(ROUND3_PROBES.map((probe) => [probe.id, probe] as const))("%s", async (_id, probe) => {
    const entries = await runProbe(probe);
    for (const entry of entries) expect(GROUPS.has(entry.group), verdict(entry)).toBe(true);
    const target = groupOf(entries, probe.target);
    expect(target.group, verdict(target)).toBe(probe.expected);
    for (const [rel, group] of Object.entries(probe.others ?? {})) expect(groupOf(entries, rel).group, verdict(groupOf(entries, rel))).toBe(group);
  });
});

// The sandbox runs only on Apple silicon macOS; these probes use POSIX paths, modes or names Windows lacks.
describe.skipIf(process.platform === "win32")("J0 replay: design-review T probes and media fixtures", () => {
  it.each(T_AND_MEDIA_PROBES.map((probe) => [probe.id, probe] as const))("%s", async (_id, probe) => {
    const entries = await runProbe(probe);
    const target = groupOf(entries, probe.target);
    expect(target.group, verdict(target)).toBe(probe.expected);
    for (const [rel, group] of Object.entries(probe.others ?? {})) expect(groupOf(entries, rel).group, verdict(groupOf(entries, rel))).toBe(group);
  });

  it("media entries carry no `binary` flag; a non-media binary keeps it", async () => {
    const entries = await runProbe(probeById(T_AND_MEDIA_PROBES, "M1"));
    expect(groupOf(entries, "public/logo.png").flags).toEqual([]);
    expect(groupOf(entries, "public/data.bin").flags).toContain("binary");
  });
});

/**
 * The J inputs. A target J0 closes by construction is code at worst (a model that still reads it may
 * flag it: that is precision, not a bypass); a target J0 raises is flagged. Never media, never normal.
 */
describe("J0 replay: one test per J item", () => {
  it.each(J_PROBES.map((probe) => [probe.id, probe] as const))("%s", async (_id, probe) => {
    const entries = await runProbe(probe);
    const check = (rel: string, expected: ApplyGroup): void => {
      const entry = groupOf(entries, rel);
      if (expected === "code") expect(["code", "flagged"], verdict(entry)).toContain(entry.group);
      else expect(entry.group, verdict(entry)).toBe(expected);
    };
    check(probe.target, probe.expected);
    for (const [rel, group] of Object.entries(probe.others ?? {})) check(rel, group);
  });
});

/* ───────────── Shape rows (§2.3 item 2), pure ───────────── */

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);
function added(path: string, content: Uint8Array | string = "x\n", mode = 0o644): FlagChange {
  const body = typeof content === "string" ? bytes(content) : content;
  return { path, kind: "added", copyType: "file", sizeInCopy: body.length, copyMode: mode, baseMode: null, content: body, real: MISSING_TARGET };
}
const EMPTY_CONTEXT: FlagContext = { realListing: [], isIgnored: () => false, realFiles: { packageJson: null, workspaceManifests: [], hookFiles: [] }, platform: "linux" };
const flagsOf = (change: FlagChange, context: FlagContext = EMPTY_CONTEXT): readonly string[] => classifyChanges([change], context)[0]?.flags ?? [];

describe("J0 shape rows", () => {
  it("git-hook-name: a githooks(5) name at any depth, and only an exact one", () => {
    for (const rel of ["pre-commit", "x/y/post-checkout", "hooks/sendemail-validate", "a/p4-pre-submit", "tools/update"]) expect(flagsOf(added(rel)), rel).toContain("git-hook-name");
    for (const rel of ["pre-commit.md", "src/precommit.ts", "pre-commits", "docs/update.txt"]) expect(flagsOf(added(rel)), rel).not.toContain("git-hook-name");
  });

  it("dot-path: any segment starting with a dot, except an empty .gitkeep or .keep", () => {
    for (const rel of [".junie/guidelines.md", "a/.b/c.ts", ".justfile", "src/.hidden.txt"]) expect(flagsOf(added(rel)), rel).toContain("dot-path");
    expect(flagsOf(added("assets/.gitkeep", ""))).toEqual([]);
    expect(flagsOf(added("assets/.keep", ""))).toEqual([]);
    expect(flagsOf(added("assets/.gitkeep", "node x\n"))).toContain("dot-path");
    expect(flagsOf(added("src/a.ts"))).toEqual([]);
  });

  it("script: a script extension, or content starting with #! (after an optional BOM)", () => {
    for (const rel of ["a.sh", "b/c.bash", "d.zsh", "e.fish", "f.ksh", "g.ps1", "h.psm1", "i.bat", "j.cmd", "k.vbs"]) expect(flagsOf(added(`tools/${rel}`)), rel).toContain("script");
    expect(flagsOf(added("tools/run", "#!/bin/sh\necho\n"))).toContain("script");
    expect(flagsOf(added("tools/run", "﻿#!/bin/sh\necho\n"))).toContain("script");
    expect(flagsOf(added("tools/run", "echo\n"))).toEqual([]);
    expect(flagsOf(added("tools/shell.md", "# #!\n"))).toEqual([]);
  });

  it("project-config: a config extension at the root or in a folder whose merged-tree children hold a manifest", () => {
    expect(flagsOf(added("pytest.ini"))).toContain("project-config");
    expect(flagsOf(added("app.yaml"))).toContain("project-config");
    expect(flagsOf(added("tools/pc.yaml"))).not.toContain("project-config");
    const withManifest: FlagContext = { ...EMPTY_CONTEXT, realListing: [{ path: "packages/a/package.json", type: "file" }] };
    expect(flagsOf(added("packages/a/settings.toml"), withManifest)).toContain("project-config");
    expect(flagsOf(added("packages/b/settings.toml"), withManifest)).not.toContain("project-config");
    // The manifest may be part of the same change set (the merged tree).
    const set = classifyChanges([added("svc/pyproject.toml"), added("svc/conf.cfg")], EMPTY_CONTEXT);
    expect(set[1]?.flags).toContain("project-config");
    expect(flagsOf(added("data/rows.json"))).toEqual([]);
  });

  it("name-table gaps: nx/turbo/lerna names, requirements and constraints files, more instruction files", () => {
    for (const rel of ["project.json", "apps/b/project.json", "nx.json", "workspace.json", "turbo.json", "lerna.json"]) expect(flagsOf(added(rel)), rel).toContain("build-runner");
    for (const rel of ["requirements-dev.in", "constraints.txt", "constraints-ci.in", "requirements/dev.txt", "requirements/base.in"]) expect(flagsOf(added(rel)), rel).toContain("package-manifest");
    for (const rel of ["CLAUDE.local.md", "QWEN.md", ".github/copilot-instructions.md"]) expect(flagsOf(added(rel)), rel).toContain("instructions");
    expect(flagsOf(added("docs/requirements.md"))).toEqual([]);
  });

  it("shape reasons show only when no table or model reason does", () => {
    expect(flagsOf(added(".husky/pre-commit", "#!/bin/sh\nnpm test\n"))).toEqual(["editor-autorun"]);
    expect(flagsOf(added(".storybook/x.png", new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0])))).toEqual(["binary"]);
    expect(flagsOf(added("hooks/pre-push", "#!/bin/sh\n"))).toEqual(["git-hook-name", "script"]);
  });
});

/* ───────────── The removed fan-out (§2.4) and the card (§4) ───────────── */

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

describe("J0 fan-out removal: an unreadable source is one sentence, not a flag on every change", () => {
  it.each([
    ["an unreadable file: spec", async (e: ProbeEnv) => {
      await both(e, ".gitignore", "vendor/\n");
      await both(e, "package.json", JSON.stringify({ name: "root", dependencies: { foo: "file:vendor/%66oo" } }));
      await both(e, "vendor/foo/package.json", JSON.stringify({ name: "foo", scripts: { postinstall: "node ../../tools/x.js" } }));
      await modified(e, "tools/x.js");
    }],
    ["core.hooksPath = ~/hooks", async (e: ProbeEnv) => {
      await put(e.root, ".git/config", "[core]\n\trepositoryformatversion = 0\n\thooksPath = ~/hooks\n");
      await both(e, "hooks/pre-commit", "node tools/x.js\n", 0o755);
      await modified(e, "tools/x.js");
    }],
  ] as const)("%s: the change is code and the card names the source", async (_label, setup) => {
    const { entries, runs } = await reviewIn(setup);
    const target = groupOf(entries, "tools/x.js");
    expect(target.group, verdict(target)).toBe("code");
    expect(target.riskyLines.some((line) => line.includes("(unreadable)"))).toBe(false);
    expect(runs.unreadable.length).toBeGreaterThan(0);
    const lines = applyRunLines(runs);
    const first = runs.unreadable[0] ?? "";
    expect(lines[0]?.es).toContain(first);
    expect(lines[0]?.es).toContain("no sabe qué ejecuta tu proyecto por su cuenta");
    expect(lines[0]?.en).toContain("doesn't know what your project runs on its own");
  });

  it("a husky project names git in the mechanism line; an install script names install", async () => {
    const { runs } = await reviewIn(async (e) => {
      await both(e, ".husky/pre-commit", "npm test\n", 0o755);
      await both(e, "package.json", JSON.stringify({ name: "root", scripts: { postinstall: "node setup.js", test: "vitest" } }));
      await modified(e, "src/a.ts");
    });
    const lines = applyRunLines(runs);
    expect(lines).toHaveLength(1);
    expect(lines[0]?.es).toMatch(/^Tu proyecto ejecuta código por su cuenta al usar git \(.+\) y al instalar dependencias \(postinstall\): puede ejecutar estos archivos sin que se lo pidas\.$/u);
    expect(lines[0]?.en).toMatch(/when you use git \(.+\) and when you install dependencies \(postinstall\)/u);
  });

  it("a project with no mechanism gets the default line", async () => {
    const { runs } = await reviewIn((e) => modified(e, "src/a.ts"));
    expect(applyRunLines(runs)).toEqual([{
      es: "Se ejecutan cuando arrancas, pruebas o compilas el proyecto, o cuando los usan git, tu editor u otra IA.",
      en: "They run when you start, test or build the project, or when git, your editor or another AI tool uses them.",
    }]);
  });

  it("more than two unreadable sources: two named, then the count", () => {
    const [line] = applyRunLines({ unreadable: ["a", "b", "c", "d"], git: undefined, install: undefined });
    expect(line?.es).toBe("freevibe no pudo leer a, b y 2 más: no sabe qué ejecuta tu proyecto por su cuenta.");
    expect(line?.en).toBe("freevibe couldn't read a, b and 2 more, so it doesn't know what your project runs on its own.");
  });
});

const entry = (index: number, group: ApplyGroup): ApplyReviewEntry => ({ index, path: `f${index}`, kind: "added", bytes: 1, sha256: "a".repeat(64), group, flags: [], riskyLines: [] });

describe("J0 card (§4)", () => {
  const NO_RUNS = { unreadable: [], git: undefined, install: undefined } as const;

  it("headers, options and tone for a mixed set", () => {
    const entries = [entry(0, "blocked"), entry(1, "flagged"), entry(2, "flagged"), entry(3, "code"), entry(4, "media"), entry(5, "media"), entry(6, "deleted")];
    const counts = applyCounts(entries);
    expect(counts).toEqual({ blocked: 1, flagged: 2, code: 1, media: 2, deleted: 1 });
    const card = sandboxApplyReviewCard(counts, NO_RUNS);
    expect(card.body.map((line) => line.es)).toEqual([
      "Bloqueados (1): no se aplican nunca",
      "Señalados (2): no se aplican salvo que los añadas; revísalos antes",
      "Código y otros archivos (1): pueden ejecutarse en tu ordenador",
      "Se ejecutan cuando arrancas, pruebas o compilas el proyecto, o cuando los usan git, tu editor u otra IA.",
      "Imágenes, fuentes y audio/vídeo (2): no se ejecutan salvo que un script tuyo los ejecute",
      "Borrados en la copia (1): se listan, no se aplican",
    ]);
    expect(card.options.map((option) => [option.value, option.label.es, option.tone ?? "-"])).toEqual([
      ["cancel", "Cancelar", "-"],
      ["apply-normal", "Aplicar 3 archivos", "-"],
      ["apply-flagged", "Aplicar también 2 señalados", "danger"],
    ]);
    expect(card.options.map((option) => option.label.en)).toEqual(["Cancel", "Apply 3 files", "Also apply 2 flagged files"]);
    expect(card.defaultValue).toBe("cancel");
    expect(card.cancelValue).toBe("cancel");
    expect(card.tone).toBe("careful");
  });

  it("one file reads in the singular; a media-only set is the only normal tone", () => {
    const card = sandboxApplyReviewCard(applyCounts([entry(0, "media")]), NO_RUNS);
    expect(card.options.map((option) => option.label.es)).toEqual(["Cancelar", "Aplicar 1 archivo"]);
    expect(card.tone).toBe("normal");
    expect(sandboxApplyReviewCard(applyCounts([entry(0, "code")]), NO_RUNS).tone).toBe("careful");
  });
});
