import { describe, expect, it } from "vitest";
import { parse as parseYamlText } from "yaml";
import { findTarget, TARGETS } from "../src/configure/registry.js";
import { BLOCK_END, BLOCK_START } from "../src/configure/formats/block.js";
import { KEPT_DEFAULT_NOTE } from "../src/configure/plan.js";
import type { Plan, Target } from "../src/configure/types.js";
import { applied, BASE_URL, fileAt, planWith, testCtx } from "./configure-helpers.js";

function target(id: string): Target {
  const found = findTarget(id);
  if (!found) throw new Error(`no target ${id}`);
  return found;
}

const json = (text: string): Record<string, unknown> => JSON.parse(text) as Record<string, unknown>;
const keptNote = (plan: Plan): boolean => plan.notes.some((note) => note.en === KEPT_DEFAULT_NOTE.en);
const CRUSHRC = "/home/u/.config/crush/crushrc";

/** Files holding the user's own default model, per target. */
const THEIR_DEFAULTS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  opencode: { "/home/u/.config/opencode/opencode.json": JSON.stringify({ model: "anthropic/x" }) },
  kilo: { "/home/u/.config/kilo/kilo.jsonc": JSON.stringify({ model: "kilo/x" }) },
  pi: { "/home/u/.pi/agent/settings.json": JSON.stringify({ defaultProvider: "anthropic", defaultModel: "claude-x" }) },
  "qwen-code": { "/home/u/.qwen/settings.json": JSON.stringify({ model: { name: "qwen3" } }) },
  crush: { [CRUSHRC]: "model large mine/m\n" },
  goose: { "/home/u/.config/goose/config.yaml": "GOOSE_PROVIDER: openai\nGOOSE_MODEL: gpt-4o\n" },
  zed: { "/home/u/.config/zed/settings.json": JSON.stringify({ agent: { default_model: { provider: "zed.dev", model: "x" } } }) },
  hermes: { "/home/u/.hermes/config.yaml": "model:\n  default: other\n" },
  "mistral-vibe": { "/home/u/.vibe/config.toml": 'active_model = "devstral"\n' },
};

describe("a default set with --default survives a plain re-run", () => {
  const writers = TARGETS.filter((item) => item.mode === "writes");
  const seeds = (id: string): Readonly<Record<string, string>>[] => [{}, ...(THEIR_DEFAULTS[id] ? [THEIR_DEFAULTS[id]] : [])];

  it.each(writers.map((item) => item.id))("%s: --default --model reasoning, then a plain run, changes nothing", (id) => {
    for (const seed of seeds(id)) {
      const disk = applied(planWith(target(id), testCtx({ makeDefault: true, alias: "reasoning" }), seed), seed);
      const again = planWith(target(id), testCtx(), disk);
      for (const file of again.files) expect(file.after).toBe(file.before);
      // freevibe is the default: no "your default was kept" note.
      expect(keptNote(again)).toBe(false);
    }
  });

  it("Crush: the reviewer's sequence keeps the freevibe default and says nothing false", () => {
    const seed = { [CRUSHRC]: "model large mine/m\n" };
    const first = applied(planWith(target("crush"), testCtx({ makeDefault: true }), seed), seed);
    const again = planWith(target("crush"), testCtx(), first);
    const text = fileAt(again, CRUSHRC);
    expect(text).toBe(first[CRUSHRC]);
    expect(text.split("\n").filter((line) => line.startsWith("model large"))).toEqual(["model large mine/m", "model large freevibe/coder"]);
    expect(keptNote(again)).toBe(false);
  });

  it("Crush: a later --default switches the alias; a plain run keeps the one already chosen", () => {
    const first = applied(planWith(target("crush"), testCtx({ alias: "reasoning" })));
    expect(first[CRUSHRC]).toContain("model large freevibe/reasoning");
    const plain = planWith(target("crush"), testCtx(), first);
    expect(fileAt(plain, CRUSHRC)).toContain("model large freevibe/reasoning");
    expect(plain.notes.map((note) => note.en).join(" ")).toContain("--default to switch it to freevibe coder");
    expect(fileAt(planWith(target("crush"), testCtx({ makeDefault: true }), first), CRUSHRC)).toContain("model large freevibe/coder\nmodel small freevibe/fast");
  });

  it("the kept note appears only when the default is the user's own", () => {
    for (const [id, seed] of Object.entries(THEIR_DEFAULTS)) {
      expect(keptNote(planWith(target(id), testCtx(), seed)), id).toBe(true);
      const ours = applied(planWith(target(id), testCtx()));
      expect(keptNote(planWith(target(id), testCtx(), ours)), id).toBe(false);
    }
  });
});

describe("Codex keeps the alias chosen for its profile", () => {
  const file = "/home/u/.codex/freevibe.config.toml";

  it("a plain run keeps --model reasoning and says how to switch", () => {
    const first = applied(planWith(target("codex"), testCtx({ alias: "reasoning" })));
    const again = planWith(target("codex"), testCtx(), first);
    expect(fileAt(again, file)).toBe(first[file]);
    expect(again.notes.map((note) => note.en).join(" ")).toContain("--default to switch it to freevibe coder");
  });

  it("--default switches the profile's model and says it stays inside the profile", () => {
    const first = applied(planWith(target("codex"), testCtx({ alias: "reasoning" })));
    const plan = planWith(target("codex"), testCtx({ makeDefault: true }), first);
    expect(fileAt(plan, file)).toContain('model = "coder"\n');
    expect(plan.notes.map((note) => note.en).join(" ")).toContain("--default only switches the model inside that profile");
  });
});

describe("Pi keeps the default in settings.json", () => {
  const settings = "/home/u/.pi/agent/settings.json";
  const seed = { [settings]: JSON.stringify({ defaultProvider: "anthropic", defaultModel: "claude-x", theme: "dark" }) };

  it("keeps the user's default without --default", () => {
    const plan = planWith(target("pi"), testCtx(), seed);
    expect(plan.files.map((file) => file.path)).not.toContain(settings);
    expect(keptNote(plan)).toBe(true);
    expect(plan.run).toBe("pi --provider freevibe --model coder");
  });

  it("replaces it with --default and keeps the other settings", () => {
    const after = json(fileAt(planWith(target("pi"), testCtx({ makeDefault: true }), seed), settings));
    expect(after).toEqual({ defaultProvider: "freevibe", defaultModel: "coder", theme: "dark" });
  });
});

describe("a partly set default is still the user's own", () => {
  it("Pi: defaultProvider alone is kept without --default", () => {
    const settings = "/home/u/.pi/agent/settings.json";
    const seed = { [settings]: JSON.stringify({ defaultProvider: "anthropic", theme: "dark" }) };
    const plan = planWith(target("pi"), testCtx(), seed);
    expect(plan.files.map((file) => file.path)).not.toContain(settings);
    expect(keptNote(plan)).toBe(true);
    expect(json(fileAt(planWith(target("pi"), testCtx({ makeDefault: true }), seed), settings))).toEqual({ defaultProvider: "freevibe", defaultModel: "coder", theme: "dark" });
  });

  it("goose: GOOSE_MODEL alone is kept without --default", () => {
    const config = "/home/u/.config/goose/config.yaml";
    const seed = { [config]: "GOOSE_MODEL: gpt-4o\n" };
    const plan = planWith(target("goose"), testCtx(), seed);
    expect(plan.files.map((file) => file.path)).not.toContain(config);
    expect(keptNote(plan)).toBe(true);
    expect(parseYamlText(fileAt(planWith(target("goose"), testCtx({ makeDefault: true }), seed), config))).toEqual({ GOOSE_MODEL: "coder", GOOSE_PROVIDER: "freevibe" });
  });

  it("goose --default keeps the trailing comment of the value it replaces", () => {
    const config = "/home/u/.config/goose/config.yaml";
    const seed = { [config]: "GOOSE_PROVIDER: openai   # mine\nGOOSE_MODEL: gpt-4o\n" };
    const after = fileAt(planWith(target("goose"), testCtx({ makeDefault: true }), seed), config);
    expect(after).toBe("GOOSE_PROVIDER: freevibe # mine\nGOOSE_MODEL: coder\n");
  });
});

describe("Mistral Vibe --default", () => {
  const file = "/home/u/.vibe/config.toml";

  it("rewrites the top-level active_model in place and leaves everything else", () => {
    const seed = '# mine\nactive_model = "devstral" # pick\nenable_telemetry = false\n\n[[providers]]\nname = "mistral"\n';
    const after = fileAt(planWith(target("mistral-vibe"), testCtx({ makeDefault: true }), { [file]: seed }), file);
    expect(after.startsWith('# mine\nactive_model = "freevibe-coder"\nenable_telemetry = false\n\n[[providers]]\nname = "mistral"\n')).toBe(true);
    expect(after.match(/active_model/g)).toHaveLength(1);
  });

  it("keeps it without --default and says how to switch", () => {
    const plan = planWith(target("mistral-vibe"), testCtx(), { [file]: 'active_model = "devstral"\n' });
    expect(fileAt(plan, file).startsWith('active_model = "devstral"\n')).toBe(true);
    expect(plan.run).toBe("VIBE_ACTIVE_MODEL=freevibe-coder vibe");
    expect(keptNote(plan)).toBe(true);
  });

  it("ignores an active_model that sits inside a table (it is not the top-level key)", () => {
    const seed = '[profile]\nactive_model = "x"\n';
    const after = fileAt(planWith(target("mistral-vibe"), testCtx(), { [file]: seed }), file);
    expect(after.startsWith(`active_model = "freevibe-coder"\n\n${seed}`)).toBe(true);
  });
});

describe("a managed block whose end marker was deleted by hand", () => {
  const vibe = "/home/u/.vibe/config.toml";

  it.each([["crush", CRUSHRC], ["mistral-vibe", vibe]] as const)("%s goes print-only and the user's later lines survive every run", (id, file) => {
    const first = applied(planWith(target(id), testCtx()))[file] ?? "";
    let disk: Record<string, string> = { [file]: `${first.replace(`${BLOCK_END}\n`, "")}important-user-line\n` };
    for (let run = 0; run < 3; run += 1) {
      const plan = planWith(target(id), testCtx(), disk);
      expect(plan.status).toBe("print-only");
      expect(plan.files).toEqual([]);
      expect(plan.notes[0]?.es).toContain(BLOCK_END);
      disk = applied(plan, disk);
    }
    expect(disk[file]).toContain("important-user-line");
    expect(disk[file]?.split(BLOCK_START)).toHaveLength(2);
  });
});

describe("YAML values of an unexpected kind", () => {
  const hermes = "/home/u/.hermes/config.yaml";

  it("Hermes fills an empty `providers:`", () => {
    const plan = planWith(target("hermes"), testCtx(), { [hermes]: "model:\n  default: other\nproviders:\n" });
    expect(plan.status).toBe("writes");
    expect(parseYamlText(fileAt(plan, hermes))).toMatchObject({ model: { default: "other" }, providers: { freevibe: { api: BASE_URL } } });
  });

  it.each(["providers: []\n", "providers: some text\n"])("Hermes goes print-only, localized, on %j", (seed) => {
    const plan = planWith(target("hermes"), testCtx(), { [hermes]: `model:\n  default: other\n${seed}` });
    expect(plan.status).toBe("print-only");
    expect(plan.files).toEqual([]);
    expect(plan.notes[0]?.es).toContain('"providers"');
  });

  it("Continue goes print-only when `models` is a mapping instead of a list", () => {
    const file = "/home/u/.continue/config.yaml";
    const plan = planWith(target("continue"), testCtx(), { [file]: "models:\n  mymodel: {provider: ollama}\n" });
    expect(plan.status).toBe("print-only");
    expect(plan.files).toEqual([]);
    expect(plan.snippet?.text).toContain(BASE_URL);
  });
});

describe("the user's own lines keep their layout", () => {
  const goose = "/home/u/.config/goose/config.yaml";
  const long = `description: "${"a long description that goes well past eighty columns ".repeat(3).trim()}"`;

  it.each([
    ["compact flow maps", `extensions:\n  developer: {enabled: true, name: developer, timeout: 300}\n  ${long}\n`],
    ["padded flow maps", `extensions:\n  developer: { enabled: true, name: developer }\n  ${long}\n`],
    ["lists not indented under their key", "# goose\nextensions:\n- one\n- two\nflags: [a, b]\n"],
  ])("goose config with %s", (_label, seed) => {
    const after = fileAt(planWith(target("goose"), testCtx(), { [goose]: seed }), goose);
    for (const line of seed.trimEnd().split("\n")) expect(after.split("\n")).toContain(line);
    expect(after).toContain("GOOSE_PROVIDER: freevibe");
  });
});

describe("small fixes", () => {
  it("a JSON file with a byte order mark is read, and the mark is kept", () => {
    const file = "/home/u/.qwen/settings.json";
    const plan = planWith(target("qwen-code"), testCtx(), { [file]: '﻿{"ui":{"theme":"x"}}' });
    expect(plan.status).toBe("writes");
    const after = fileAt(plan, file);
    expect(after.startsWith("﻿{")).toBe(true);
    expect(json(after.slice(1))).toMatchObject({ ui: { theme: "x" } });
    const again = planWith(target("qwen-code"), testCtx(), { [file]: after });
    expect(fileAt(again, file)).toBe(after);
  });

  it("VS Code Copilot steps never tell the user to replace the whole file", () => {
    const text = planWith(target("vscode-copilot"), testCtx()).notes.map((note) => `${note.en} ${note.es}`).join(" ");
    expect(text).not.toMatch(/replace its content|sustituye su contenido/);
    expect(text).toContain("keep every other entry");
    // The snippet has no target path, so it is not introduced as "Paste this into chatLanguageModels.json".
    expect(planWith(target("vscode-copilot"), testCtx()).snippet?.path).toBeUndefined();
  });

  it("notes never point above or below where the order differs between commands", () => {
    for (const id of ["cline", "vscode-copilot", "qwen-code"]) {
      for (const note of planWith(target(id), testCtx()).notes) expect(`${note.en} ${note.es}`).not.toMatch(/above|below|arriba|abajo/);
    }
  });

  it("run hints are a bare command plus a translated tip", () => {
    for (const id of ["crush", "zed", "opencode", "kilo"]) {
      const plan = planWith(target(id), testCtx());
      expect(plan.run).toBe(id);
      expect(plan.runHint?.es).toBeTruthy();
    }
    expect(planWith(target("crush"), testCtx()).runHint?.es).toBe("ctrl+l cambia de modelo");
    const qwen = planWith(target("qwen-code"), testCtx());
    expect(qwen.run).toBe("qwen");
    expect(qwen.runHint?.es).toBe("con este modelo: qwen --model coder");
  });
});
