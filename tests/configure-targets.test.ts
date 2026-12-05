import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { parse as parseYamlText } from "yaml";
import { TARGETS, findTarget } from "../src/configure/registry.js";
import type { PlanContext, Target } from "../src/configure/types.js";
import { applied, BASE_URL, fileAt, planWith, testCtx, TOKEN } from "./configure-helpers.js";

function target(id: string): Target {
  const found = findTarget(id);
  if (!found) throw new Error(`no target ${id}`);
  return found;
}

const json = (text: string): Record<string, unknown> => JSON.parse(text) as Record<string, unknown>;
const yaml = (text: string): Record<string, unknown> => parseYamlText(text) as Record<string, unknown>;

interface Case {
  id: string;
  /** Main config file (Linux, home /home/u). */
  file: string;
  /** Unrelated user content plus an existing default model. */
  seed: string;
  preserved: (after: string) => void;
  /** Reads the default the tool will use, when the tool has one in this file. */
  defaultOf?: (after: string) => unknown;
  ours: unknown;
  theirs?: unknown;
}

const CASES: readonly Case[] = [
  {
    id: "opencode",
    file: "/home/u/.config/opencode/opencode.json",
    seed: JSON.stringify({ model: "anthropic/x", theme: "dark", provider: { mine: { npm: "pkg" } } }),
    preserved: (after) => expect(json(after)).toMatchObject({ theme: "dark", provider: { mine: { npm: "pkg" }, freevibe: { options: { baseURL: BASE_URL, apiKey: TOKEN } } } }),
    defaultOf: (after) => json(after).model,
    ours: "freevibe/coder",
    theirs: "anthropic/x",
  },
  {
    id: "kilo",
    file: "/home/u/.config/kilo/kilo.jsonc",
    seed: JSON.stringify({ model: "kilo/x", provider: { mine: { options: {} } } }),
    preserved: (after) => expect(json(after)).toMatchObject({ provider: { mine: { options: {} }, freevibe: { npm: "@ai-sdk/openai-compatible" } } }),
    defaultOf: (after) => json(after).model,
    ours: "freevibe/coder",
    theirs: "kilo/x",
  },
  {
    id: "copilot-cli",
    file: "/home/u/.copilot/providers.json",
    seed: JSON.stringify({ providers: [{ name: "mine", type: "openai", baseUrl: "https://x" }], models: [{ id: "m", provider: "mine" }] }),
    preserved: (after) => {
      const value = json(after) as { providers: { name: string; apiKey?: string }[]; models: { id: string; provider: string }[] };
      expect(value.providers.map((item) => item.name)).toEqual(["mine", "freevibe"]);
      expect(value.providers[1]?.apiKey).toBe(TOKEN);
      expect(value.models.map((item) => `${item.provider}/${item.id}`)).toEqual(["mine/m", "freevibe/coder", "freevibe/fast", "freevibe/reasoning"]);
    },
    ours: undefined,
  },
  {
    id: "pi",
    file: "/home/u/.pi/agent/models.json",
    seed: JSON.stringify({ providers: { ollama: { baseUrl: "http://localhost:11434/v1", api: "openai-completions", apiKey: "ollama", models: [] } } }),
    preserved: (after) => expect(json(after)).toMatchObject({ providers: { ollama: { apiKey: "ollama" }, freevibe: { baseUrl: BASE_URL, apiKey: TOKEN } } }),
    ours: undefined,
  },
  {
    id: "qwen-code",
    file: "/home/u/.qwen/settings.json",
    seed: JSON.stringify({ model: { name: "qwen3" }, ui: { theme: "y" }, modelProviders: { openai: [{ id: "x", name: "mine" }] } }),
    preserved: (after) => {
      const value = json(after) as { ui: unknown; modelProviders: { openai: { name: string; envKey?: string }[] } };
      expect(value.ui).toEqual({ theme: "y" });
      expect(value.modelProviders.openai.map((item) => item.name)).toEqual(["mine", "freevibe coder", "freevibe fast", "freevibe reasoning"]);
      expect(value.modelProviders.openai[1]?.envKey).toBe("FREEVIBE_API_KEY");
    },
    defaultOf: (after) => (json(after).model as { name: string }).name,
    ours: "coder",
    theirs: "qwen3",
  },
  {
    id: "crush",
    file: "/home/u/.config/crush/crushrc",
    seed: "provider add mine --type completions --base-url 'https://x'\nmodel large mine/m\n",
    preserved: (after) => expect(after.startsWith("provider add mine --type completions --base-url 'https://x'\nmodel large mine/m\n")).toBe(true),
    defaultOf: (after) => /# >>> freevibe >>>[\s\S]*model large (\S+)/.exec(after)?.[1] ?? "mine/m",
    ours: "freevibe/coder",
    theirs: "mine/m",
  },
  {
    id: "aider",
    file: "/home/u/.aider.conf.yml",
    seed: "# my aider\nmodel: gpt-4o\ndark-mode: true\n",
    preserved: (after) => {
      expect(after).toContain("# my aider");
      expect(yaml(after)["dark-mode"]).toBe(true);
    },
    defaultOf: (after) => yaml(after).model,
    ours: "openai/coder",
    theirs: "gpt-4o",
  },
  {
    id: "goose",
    file: "/home/u/.config/goose/config.yaml",
    seed: "# goose\nGOOSE_PROVIDER: openai\nGOOSE_MODEL: gpt-4o\nextensions: {}\n",
    preserved: (after) => {
      expect(after).toContain("# goose");
      expect(yaml(after).extensions).toEqual({});
    },
    defaultOf: (after) => yaml(after).GOOSE_PROVIDER,
    ours: "freevibe",
    theirs: "openai",
  },
  {
    id: "zed",
    file: "/home/u/.config/zed/settings.json",
    seed: JSON.stringify({ theme: "One Dark", agent: { default_model: { provider: "zed.dev", model: "x" } }, language_models: { ollama: { api_url: "y" } } }),
    preserved: (after) => {
      const value = json(after) as { theme: string; language_models: { ollama: unknown; openai_compatible: { freevibe: { available_models: { capabilities: { max_tokens_parameter: boolean } }[] } } } };
      expect(value.theme).toBe("One Dark");
      expect(value.language_models.ollama).toEqual({ api_url: "y" });
      expect(value.language_models.openai_compatible.freevibe.available_models[0]?.capabilities.max_tokens_parameter).toBe(true);
      expect(after).not.toContain(TOKEN);
    },
    defaultOf: (after) => ((json(after).agent as { default_model: { provider: string } }).default_model.provider),
    ours: "freevibe",
    theirs: "zed.dev",
  },
  {
    id: "hermes",
    file: "/home/u/.hermes/config.yaml",
    seed: "# hermes\nmodel:\n  default: other\n  provider: openrouter\nterminal: {}\n",
    preserved: (after) => {
      expect(after).toContain("# hermes");
      expect(yaml(after).providers).toMatchObject({ freevibe: { api: BASE_URL, key_env: "FREEVIBE_API_KEY" } });
    },
    defaultOf: (after) => (yaml(after).model as { default: string }).default,
    ours: "coder",
    theirs: "other",
  },
  {
    id: "continue",
    file: "/home/u/.continue/config.yaml",
    seed: "name: Mine\nversion: 1.0.0\nschema: v1\nmodels:\n  - name: Llama\n    provider: ollama\n    model: llama3\n",
    preserved: (after) => {
      const value = yaml(after) as { name: string; models: { name: string; apiKey?: string }[] };
      expect(value.name).toBe("Mine");
      expect(value.models.map((item) => item.name)).toEqual(["Llama", "freevibe coder", "freevibe fast", "freevibe reasoning"]);
      expect(value.models[1]?.apiKey).toBe(TOKEN);
    },
    ours: undefined,
  },
  {
    id: "mistral-vibe",
    file: "/home/u/.vibe/config.toml",
    seed: 'active_model = "devstral"\n\n[[providers]]\nname = "mistral"\n',
    preserved: (after) => {
      expect(after).toMatch(/^active_model = "[^"]+"\n\n\[\[providers\]\]\nname = "mistral"\n/);
      expect(after).toContain('api_key_env_var = "FREEVIBE_API_KEY"');
    },
    defaultOf: (after) => /^active_model = "([^"]+)"/.exec(after)?.[1],
    ours: "freevibe-coder",
    theirs: "devstral",
  },
  {
    id: "codex",
    file: "/home/u/.codex/freevibe.config.toml",
    seed: "# an older freevibe profile\nmodel = \"auto\"\n",
    preserved: (after) => expect(after).toContain('wire_api = "responses"'),
    ours: undefined,
  },
];

describe.each(CASES)("configure $id", (spec) => {
  const tool = target(spec.id);

  it("creates a fresh config", () => {
    const plan = planWith(tool, testCtx());
    expect(plan.status).toBe("writes");
    expect(plan.files.every((file) => file.before === undefined)).toBe(true);
    expect(plan.files.some((file) => file.after.includes(BASE_URL))).toBe(true);
    if (spec.defaultOf) expect(spec.defaultOf(fileAt(plan, spec.file))).toEqual(spec.ours);
  });

  it("merges without losing the user's content, and keeps their default", () => {
    const plan = planWith(tool, testCtx(), { [spec.file]: spec.seed });
    expect(plan.status).toBe("writes");
    // A file left alone (to keep the user's default) is preserved by definition.
    const after = plan.files.find((file) => file.path === spec.file)?.after ?? spec.seed;
    if (after !== spec.seed) spec.preserved(after);
    if (spec.defaultOf) {
      expect(spec.defaultOf(after)).toEqual(spec.theirs);
      expect(plan.notes.map((note) => note.en).join(" ")).toMatch(/kept|left alone|re-run with --default/i);
    }
  });

  it("replaces the default only with --default", () => {
    if (!spec.defaultOf) return;
    const plan = planWith(tool, testCtx({ makeDefault: true }), { [spec.file]: spec.seed });
    spec.preserved(fileAt(plan, spec.file));
    expect(spec.defaultOf(fileAt(plan, spec.file))).toEqual(spec.ours);
  });

  it("is idempotent: a second run changes nothing", () => {
    for (const seed of [{}, { [spec.file]: spec.seed }]) {
      for (const makeDefault of [false, true]) {
        const ctx = testCtx({ makeDefault });
        const disk = applied(planWith(tool, ctx, seed), seed);
        const again = planWith(tool, ctx, disk);
        for (const file of again.files) expect(file.after).toBe(file.before);
      }
    }
  });

  it("marks files that hold the token as sensitive", () => {
    for (const file of planWith(tool, testCtx()).files) expect(file.sensitive).toBe(file.after.includes(TOKEN));
  });
});

describe("JSONC and broken files are never rewritten", () => {
  const cases = [
    ["opencode", "/home/u/.config/opencode/opencode.json"],
    ["kilo", "/home/u/.config/kilo/kilo.jsonc"],
    ["copilot-cli", "/home/u/.copilot/providers.json"],
    ["pi", "/home/u/.pi/agent/models.json"],
    ["qwen-code", "/home/u/.qwen/settings.json"],
    ["zed", "/home/u/.config/zed/settings.json"],
  ] as const;
  it.each(cases)("%s goes print-only on comments", (id, file) => {
    const plan = planWith(target(id), testCtx(), { [file]: '{\n  // my settings\n  "theme": "x",\n}\n' });
    expect(plan.status).toBe("print-only");
    expect(plan.files).toEqual([]);
    expect(plan.snippet?.text).toContain(BASE_URL);
    expect(plan.notes[0]?.en).toContain(file);
  });

  it("YAML targets go print-only on broken YAML", () => {
    for (const [id, file] of [["aider", "/home/u/.aider.conf.yml"], ["hermes", "/home/u/.hermes/config.yaml"], ["continue", "/home/u/.continue/config.yaml"]] as const) {
      const plan = planWith(target(id), testCtx(), { [file]: "a: [1,\n" });
      expect(plan.status).toBe("print-only");
      expect(plan.files).toEqual([]);
    }
  });
});

describe("target specifics", () => {
  it("OpenCode picks an existing .jsonc and uses the V2 schema when the file has it", () => {
    const jsonc = "/home/u/.config/opencode/opencode.jsonc";
    const plan = planWith(target("opencode"), testCtx(), { [jsonc]: JSON.stringify({ providers: { other: {} } }) });
    const value = json(fileAt(plan, jsonc)) as { providers: Record<string, { package?: string; settings?: { apiKey: string } }> };
    expect(value.providers.freevibe?.package).toBe("@opencode/ai/providers/openai-compatible");
    expect(value.providers.freevibe?.settings?.apiKey).toBe(TOKEN);
    expect(value.providers.other).toEqual({});
  });

  it("OpenCode and Kilo never redirect the small model while the user's default is kept", () => {
    for (const [id, file] of [["opencode", "/home/u/.config/opencode/opencode.json"], ["kilo", "/home/u/.config/kilo/kilo.jsonc"]] as const) {
      const kept = json(fileAt(planWith(target(id), testCtx(), { [file]: JSON.stringify({ model: "mine/x" }) }), file));
      expect(kept.small_model).toBeUndefined();
      expect(kept.model).toBe("mine/x");
      const replaced = json(fileAt(planWith(target(id), testCtx({ makeDefault: true }), { [file]: JSON.stringify({ model: "mine/x", small_model: "mine/s" }) }), file));
      expect(replaced).toMatchObject({ model: "freevibe/coder", small_model: "freevibe/fast" });
    }
  });

  it("Aider points model-metadata-file at the freevibe metadata unless the user has their own", () => {
    const fresh = yaml(fileAt(planWith(target("aider"), testCtx()), "/home/u/.aider.conf.yml"));
    expect(fresh["model-metadata-file"]).toBe("/home/u/.aider.model.metadata.json");
    const own = yaml(fileAt(planWith(target("aider"), testCtx(), { "/home/u/.aider.conf.yml": "model-metadata-file: /mine.json\n" }), "/home/u/.aider.conf.yml"));
    expect(own["model-metadata-file"]).toBe("/mine.json");
  });

  it("the chosen --model alias becomes the default", () => {
    const plan = planWith(target("opencode"), testCtx({ alias: "reasoning" }));
    expect(json(fileAt(plan, "/home/u/.config/opencode/opencode.json"))).toMatchObject({ model: "freevibe/reasoning", small_model: "freevibe/fast" });
  });

  it("Crush quotes every value so bash runs nothing", () => {
    const nasty = testCtx({ baseUrl: "http://127.0.0.1:4141/v1?a=$(touch /tmp/x)&b='q' c", token: "fv-local-$HOME`id`'x" });
    const plan = planWith(target("crush"), nasty);
    const script = `provider() { printf '%s\\n' "$@"; }\nmodel() { :; }\n${fileAt(plan, "/home/u/.config/crush/crushrc")}`;
    const lines = execFileSync("bash", ["-c", script], { encoding: "utf8" }).split("\n");
    expect(lines).toContain(nasty.baseUrl);
    expect(lines).toContain(nasty.token);
  });

  it("run commands quote values with spaces or shell characters and leave plain ones bare", () => {
    const odd = testCtx({ home: "/home/John Doe", token: "fv-local-$HOME`id`'x" });
    const args = (command: string): string[] => execFileSync("bash", ["-c", `printf '%s\\n' ${command.replace(/^\S+/, "")}`], { encoding: "utf8" }).trimEnd().split("\n");
    const kept = { [`${odd.home}/.aider.conf.yml`]: "model: openai/mine\n" };
    const aider = planWith(target("aider"), odd, kept).run ?? "";
    expect(aider.startsWith("aider ")).toBe(true);
    expect(args(aider)).toEqual(["--model", "openai/coder", "--openai-api-base", BASE_URL, "--openai-api-key", odd.token, "--model-metadata-file", "/home/John Doe/.aider.model.metadata.json"]);
    const cline = planWith(target("cline"), odd).snippet?.text ?? "";
    expect(args(cline)).toEqual(["auth", "-p", "openai-compatible", "-k", odd.token, "-m", "coder", "-b", BASE_URL]);
    expect(planWith(target("aider"), testCtx(), { "/home/u/.aider.conf.yml": "model: openai/mine\n" }).run).toBe(
      `aider --model openai/coder --openai-api-base ${BASE_URL} --openai-api-key ${TOKEN} --model-metadata-file /home/u/.aider.model.metadata.json`,
    );
  });

  it("Crush with --default appends its own model large line after the user's", () => {
    const file = "/home/u/.config/crush/crushrc";
    const plan = planWith(target("crush"), testCtx({ makeDefault: true }), { [file]: "model large mine/m\n" });
    expect(fileAt(plan, file).trimEnd().split("\n").filter((line) => line.startsWith("model large"))).toEqual(["model large mine/m", "model large freevibe/coder"]);
  });

  it("Aider leaves a conflicting config alone and passes flags instead", () => {
    const plan = planWith(target("aider"), testCtx(), { "/home/u/.aider.conf.yml": "openai-api-base: https://api.openai.com/v1\n" });
    expect(plan.files.map((file) => file.path)).toEqual(["/home/u/.aider.model.metadata.json"]);
    expect(plan.run).toContain(`--openai-api-base ${BASE_URL}`);
  });

  it("Mistral Vibe puts active_model above every table and only tables into its block", () => {
    const file = "/home/u/.vibe/config.toml";
    const fresh = fileAt(planWith(target("mistral-vibe"), testCtx()), file);
    expect(fresh.startsWith('active_model = "freevibe-coder"\n')).toBe(true);
    const existing = fileAt(planWith(target("mistral-vibe"), testCtx(), { [file]: '[general]\nx = 1\n' }), file);
    expect(existing.startsWith('active_model = "freevibe-coder"\n\n[general]\nx = 1\n')).toBe(true);
    const block = existing.slice(existing.indexOf("# >>> freevibe"));
    expect(block).not.toMatch(/^active_model/m);
    expect(block.split("\n").filter((line) => /^[a-z_]+\s*=/.test(line)).length).toBeGreaterThan(0);
    expect(block.split("\n").find((line) => /^[a-z_]+\s*=/.test(line))).toBeDefined();
    // Every key in the block sits under a [[table]] header that precedes it.
    const firstKey = block.split("\n").findIndex((line) => /^[a-z_]+\s*=/.test(line));
    const firstTable = block.split("\n").findIndex((line) => line.startsWith("[["));
    expect(firstTable).toBeLessThan(firstKey);
  });

  it("Mistral Vibe goes print-only when the user already defines a freevibe provider", () => {
    const plan = planWith(target("mistral-vibe"), testCtx(), { "/home/u/.vibe/config.toml": '[[providers]]\nname = "freevibe"\n' });
    expect(plan.status).toBe("print-only");
  });

  it("Codex gets its own profile file and never touches config.toml", () => {
    const tool = target("codex");
    expect(tool.inputs(testCtx())).toEqual(["/home/u/.codex/freevibe.config.toml"]);
    const text = fileAt(planWith(tool, testCtx()), "/home/u/.codex/freevibe.config.toml");
    expect(text).toContain('wire_api = "responses"');
    expect(text).toContain(`"Authorization" = "Bearer ${TOKEN}"`);
    expect(text).toContain('model = "coder"');
    expect(planWith(tool, testCtx()).run).toBe("codex --profile freevibe");
  });

  it("goose and Hermes and Zed ask for the token in FREEVIBE_API_KEY", () => {
    for (const id of ["goose", "hermes", "zed", "qwen-code", "mistral-vibe"]) {
      expect(planWith(target(id), testCtx()).env).toEqual([{ name: "FREEVIBE_API_KEY", value: TOKEN }]);
    }
    const goose = planWith(target("goose"), testCtx());
    expect(json(fileAt(goose, "/home/u/.config/goose/custom_providers/freevibe.json"))).toMatchObject({ name: "freevibe", base_url: `${BASE_URL}/chat/completions`, api_key_env: "FREEVIBE_API_KEY" });
  });

  it("print-only and unsupported targets write nothing", () => {
    for (const tool of TARGETS.filter((item) => item.mode !== "writes")) {
      const plan = planWith(tool, testCtx());
      expect(plan.status).toBe(tool.mode);
      expect(plan.files).toEqual([]);
      expect(plan.notes.length).toBeGreaterThan(0);
    }
    expect(planWith(target("cline"), testCtx()).snippet?.text).toBe(`cline auth -p openai-compatible -k ${TOKEN} -m coder -b ${BASE_URL}`);
    expect(planWith(target("vscode-copilot"), testCtx()).snippet?.text).toContain(`${BASE_URL}/chat/completions`);
    expect(planWith(target("kiro"), testCtx()).notes.map((note) => note.en).join(" ")).toContain("freevibe ide");
  });

  it("has every id the catalog references, each once", () => {
    const ids = TARGETS.map((item) => item.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual(expect.arrayContaining([
      "opencode", "kilo", "copilot-cli", "pi", "qwen-code", "crush", "aider", "goose", "zed", "hermes", "continue", "mistral-vibe", "codex", "vscode-copilot", "cline",
      "claude-code", "cursor", "windsurf", "kiro", "antigravity",
    ]));
  });
});

describe("paths follow env overrides", () => {
  const paths = (id: string, ctx: PlanContext): string[] => planWith(target(id), ctx).files.map((file) => file.path);

  it("honours XDG_CONFIG_HOME, CODEX_HOME, COPILOT_HOME, COPILOT_PROVIDERS_CONFIG and PI_CODING_AGENT_DIR", () => {
    const env = { XDG_CONFIG_HOME: "/x", CODEX_HOME: "/c", COPILOT_HOME: "/cp", PI_CODING_AGENT_DIR: "/pi" };
    const ctx = testCtx({ env });
    expect(paths("opencode", ctx)).toEqual(["/x/opencode/opencode.json"]);
    expect(paths("kilo", ctx)).toEqual(["/x/kilo/kilo.jsonc"]);
    expect(paths("crush", ctx)).toEqual(["/x/crush/crushrc"]);
    expect(paths("zed", ctx)).toEqual(["/x/zed/settings.json"]);
    expect(paths("goose", ctx)).toEqual(["/x/goose/custom_providers/freevibe.json", "/x/goose/config.yaml"]);
    expect(paths("codex", ctx)).toEqual(["/c/freevibe.config.toml"]);
    expect(paths("copilot-cli", ctx)).toEqual(["/cp/providers.json"]);
    expect(paths("copilot-cli", testCtx({ env: { ...env, COPILOT_PROVIDERS_CONFIG: "/p.json" } }))).toEqual(["/p.json"]);
    expect(paths("pi", ctx)).toEqual(["/pi/models.json", "/pi/settings.json"]);
  });

  it("uses the Windows locations", () => {
    const ctx = testCtx({ platform: "win32", home: "C:\\Users\\u", env: { USERPROFILE: "C:\\Users\\u", APPDATA: "C:\\Users\\u\\AppData\\Roaming", LOCALAPPDATA: "C:\\Users\\u\\AppData\\Local" } });
    expect(paths("zed", ctx)).toEqual(["C:\\Users\\u\\AppData\\Roaming\\Zed\\settings.json"]);
    expect(paths("goose", ctx)[0]).toBe("C:\\Users\\u\\AppData\\Roaming\\Block\\goose\\config\\custom_providers\\freevibe.json");
    expect(paths("continue", ctx)).toEqual(["C:\\Users\\u\\.continue\\config.yaml"]);
    expect(paths("codex", ctx)).toEqual(["C:\\Users\\u\\.codex\\freevibe.config.toml"]);
    expect(paths("opencode", ctx)).toEqual(["C:\\Users\\u\\.config\\opencode\\opencode.json"]);
    expect(paths("hermes", ctx)).toEqual(["C:\\Users\\u\\AppData\\Local\\hermes\\config.yaml"]);
  });
});
