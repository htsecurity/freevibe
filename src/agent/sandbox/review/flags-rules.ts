/**
 * Name rules of the review tables (spec §15.9.2, S18), as data. Matched against canonical segments
 * (§15.9.3), so `.VSCODE`, `Makefile` and `MAKEFILE` are one name. Pure.
 */
import type { FlagReason } from "../types.js";

export type Rule =
  | { readonly name: string }
  | { readonly prefix: string }
  | { readonly suffix: string }
  | { readonly component: string }
  | { readonly componentSuffix: string }
  | { readonly componentPrefix: string }
  /** A folder sequence anywhere, with something below it. */
  | { readonly under: string }
  /** The path ends with this sequence (a file at any depth). */
  | { readonly at: string }
  | { readonly test: (base: string, segments: readonly string[]) => boolean };

const names = (...values: string[]): Rule[] => values.map((name) => ({ name }));
const prefixes = (...values: string[]): Rule[] => values.map((prefix) => ({ prefix }));
const suffixes = (...values: string[]): Rule[] => values.map((suffix) => ({ suffix }));
const components = (...values: string[]): Rule[] => values.map((component) => ({ component }));

function indexOfSequence(segments: readonly string[], sequence: readonly string[], from: number): number {
  for (let i = from; i + sequence.length <= segments.length; i += 1) {
    if (sequence.every((part, j) => segments[i + j] === part)) return i;
  }
  return -1;
}

function matchesRule(rule: Rule, segments: readonly string[]): boolean {
  const base = segments[segments.length - 1] ?? "";
  if ("name" in rule) return base === rule.name;
  if ("prefix" in rule) return base.startsWith(rule.prefix);
  if ("suffix" in rule) return base.endsWith(rule.suffix);
  if ("component" in rule) return segments.includes(rule.component);
  if ("componentSuffix" in rule) return segments.some((segment) => segment.endsWith(rule.componentSuffix));
  if ("componentPrefix" in rule) return segments.some((segment) => segment.startsWith(rule.componentPrefix));
  if ("under" in rule) {
    const sequence = rule.under.split("/");
    const at = indexOfSequence(segments, sequence, 0);
    return at >= 0 && at + sequence.length < segments.length;
  }
  if ("at" in rule) {
    const sequence = rule.at.split("/");
    return indexOfSequence(segments, sequence, segments.length - sequence.length) >= 0;
  }
  return rule.test(base, segments);
}

export const matchesAny = (rules: readonly Rule[], segments: readonly string[]): boolean => rules.some((rule) => matchesRule(rule, segments));

export const LAUNCHER: readonly Rule[] = [
  { componentSuffix: ".app" },
  { componentSuffix: ".workflow" },
  ...suffixes(".command", ".terminal", ".webloc", ".fileloc", ".inetloc", ".desktop", ".lnk", ".url", ".scf"),
];

/**
 * `.cursor/**` except `.cursor/rules/**` (instruction files): every `.cursor` component blocks unless
 * something sits below `.cursor/rules/` (a file named `.cursor` or `.cursor/rules` blocks too).
 */
const CURSOR_EXCEPT_RULES: Rule = {
  test: (_base, segments) => segments.some((segment, i) => segment === ".cursor" && !(segments[i + 1] === "rules" && i + 2 < segments.length)),
};

/**
 * Folders of AI tools that freevibe configures (tests/sandbox-flags-targets.test.ts) and that the
 * §15.9.2 list does not name. Added on the over-blocking side; whether each tool runs commands from
 * them is [unverified].
 */
const UNVERIFIED_TOOL_FOLDERS: readonly Rule[] = [
  ...components(".kilo", ".vibe", ".pi", ".hermes", ".kiro", ".copilot", ".cline", ".goose", ".agent", ".agents"),
  { under: ".github/hooks" },
  { under: ".clinerules/hooks" },
];

export const HOST_AUTORUN: readonly Rule[] = [
  ...names(".pnpmfile.cjs", ".pnpmfile.mjs", "pnpm-workspace.yaml", ".yarnrc", ".yarnrc.yml", "bunfig.toml", "binding.gyp"),
  ...names("gradle-wrapper.properties", "directory.build.props", "directory.build.targets", "sitecustomize.py", "usercustomize.py", ".lfsconfig"),
  ...names(".mcp.json", "opencode.json", "opencode.jsonc", "crush.json", ".crush.json", "kilo.json", "kilo.jsonc", ".roomodes"),
  { at: ".cargo/config" },
  { at: ".cargo/config.toml" },
  { at: ".vscode/mcp.json" },
  { under: ".yarn/plugins" },
  { under: ".yarn/releases" },
  ...components("patches", ".mvn", ".githooks", ".claude", ".gemini", ".qwen", ".codex", ".opencode", ".continue", ".kilocode", ".roo", ".windsurf", ".zed"),
  { componentPrefix: ".aider" },
  { suffix: ".code-workspace" },
  CURSOR_EXCEPT_RULES,
  ...UNVERIFIED_TOOL_FOLDERS,
  // gyp include files: node-gyp evaluates their `<!(…)` at install (S9R2-01).
  { suffix: ".gypi" },
  // Yarn PnP's loader: every `yarn run` / `yarn <bin>` requires it (S9R2-11), the twin of `.pnpmfile.cjs`.
  ...names(".pnp.cjs", ".pnp.js", ".pnp.loader.mjs", ".pnp.data.json"),
];

/** What copy-in skips by name at any depth (§15.5); the deny list has its own block. */
export const COPY_IN_EXCLUDED: ReadonlySet<string> = new Set(["node_modules", ".venv", "__pycache__", "dist", "build", ".next", "coverage"]);
/**
 * Python site folders, at any depth (over-blocking, not in §15.9.2): a virtual environment not named
 * `.venv` (`venv/`, `env/`) is copied, and a `.pth` planted in its `site-packages` runs at Python start.
 */
export const PYTHON_SITE_FOLDERS: ReadonlySet<string> = new Set(["site-packages", "dist-packages"]);

const VERSIONED_LIBRARY = /\.(so|dylib)(\.\d+)+$/;
export const EXECUTABLE_NAMES: readonly Rule[] = [
  ...suffixes(".node", ".so", ".dylib", ".dll", ".exe", ".pyc", ".pyo", ".class", ".jar", ".wasm"),
  { componentSuffix: ".bundle" },
  { test: (base) => VERSIONED_LIBRARY.test(base) },
];

export const GIT_METADATA_NAMES: ReadonlySet<string> = new Set(["head", "commondir", "gitdir", "packed-refs"]);

const LEFTHOOK_CONFIG = /^\.?lefthook(-local)?\.(ya?ml|toml|jsonc?)$/u;
/** mise's config files: `mise.toml`, `.mise.toml`, `mise.local.toml`, `mise.<env>.toml`, `.mise.<env>.local.toml`. */
const MISE_CONFIG = /^\.?mise(\..+)?\.toml$/u;
const DOTFILE_CODE = /^\..+\.[cm]?[jt]s$/u;
const CONF_CODE = /\.conf\.(?:[cm]?js|[cm]?ts)$/u;
const WORKSPACE_CONFIG = /\.workspace\.(?:[cm]?js|[cm]?ts|json)$/u;
const TASK_FILE = /^(?:gulpfile|gruntfile)(?:\..+)?\.(?:[cm]?js|[cm]?ts|coffee|babel\.js)$/u;
const TSCONFIG = /^tsconfig(?:\..+)?\.json$/u;

export const FLAG_RULES: Readonly<Partial<Record<FlagReason, readonly Rule[]>>> = {
  "package-manifest": [
    // pnpm also installs a package.yaml / package.yml / package.json5 and runs its scripts (S9R2-10).
    ...names("package.json", "package.yaml", "package.yml", "package.json5", "pyproject.toml", "setup.py", "setup.cfg", "pipfile", "gemfile", "cargo.toml", "build.rs", "go.mod", "composer.json"),
    { test: (base) => base.startsWith("requirements") && base.endsWith(".txt") },
    // J0 name-table gaps (T3): pip reads options (`-e`, `--extra-index-url`) from these too.
    { test: (base) => (base.startsWith("requirements") && base.endsWith(".in")) || (base.startsWith("constraints") && (base.endsWith(".txt") || base.endsWith(".in"))) },
    { test: (base, segments) => segments.slice(0, -1).includes("requirements") && (base.endsWith(".txt") || base.endsWith(".in")) },
  ],
  lockfile: names("package-lock.json", "npm-shrinkwrap.json", "pnpm-lock.yaml", "yarn.lock", "bun.lock", "bun.lockb", "poetry.lock", "uv.lock", "pipfile.lock", "cargo.lock", "gemfile.lock", "go.sum"),
  "build-runner": [
    ...names("makefile", "gnumakefile", "justfile", "taskfile.yml", "taskfile.yaml", "rakefile"),
    // J0 / S9R3-02: nx, turbo and lerna discover these by glob and run their targets.
    ...names("project.json", "nx.json", "workspace.json", "turbo.json", "lerna.json"),
    ...suffixes(".mk", ".dockerfile"),
    { prefix: "dockerfile" },
    { test: (base) => base.includes("compose") && (base.endsWith(".yml") || base.endsWith(".yaml")) },
    { component: ".devcontainer" },
  ],
  ci: [...components(".github", ".circleci"), ...names(".gitlab-ci.yml", "azure-pipelines.yml", "jenkinsfile", ".travis.yml", "bitbucket-pipelines.yml")],
  "editor-autorun": [
    ...components(".vscode", ".idea", ".husky"),
    ...names(".envrc", "mise.toml", ".mise.toml", ".pre-commit-config.yaml", "lefthook.yml", "lefthook.yaml", ".lefthook.yml"),
    ...prefixes(".lintstagedrc", "eslint.config.", ".eslintrc", "prettier.config.", ".prettierrc", ".huskyrc", "husky.config."),
    // lefthook reads [.]lefthook[-local].{yml,yaml,toml,json,jsonc} (also under .config/) and runs scripts from .lefthook/<hook>/;
    // simple-git-hooks installs .git/hooks from [.]simple-git-hooks.{cjs,js,mjs,json} (the .js ones run as code).
    { test: (base) => LEFTHOOK_CONFIG.test(base) },
    ...prefixes("simple-git-hooks.", ".simple-git-hooks."),
    ...components(".lefthook", ".lefthook-local"),
    // mise runs `[hooks]`, `_.source` and file tasks from any of its config files (S9R2-11); direnv's
    // `use flake` / `use nix` evaluate *.nix files on entering the folder (S9R2-12).
    { test: (base) => MISE_CONFIG.test(base) },
    ...components(".mise", "mise-tasks", ".mise-tasks"),
    { under: ".config/mise" },
    { at: "mise/config.toml" },
    { under: "mise/conf.d" },
    { under: "mise/tasks" },
    { at: ".config/mise.toml" },
    { suffix: ".nix" },
  ],
  "git-adjacent": names(".gitattributes", ".gitmodules", ".gitconfig"),
  "ignore-file": names(".gitignore", ".npmignore", ".dockerignore"),
  instructions: [
    ...names("agents.md", "claude.md", "gemini.md", ".cursorrules", ".windsurfrules", ".goosehints"),
    // J0 name-table gaps (T4).
    ...names("claude.local.md", "qwen.md", "copilot-instructions.md"),
    { component: ".clinerules" },
    { under: ".cursor/rules" },
  ],
  "tool-config": [
    ...suffixes(".config.js", ".config.cjs", ".config.mjs", ".config.ts", ".config.cts", ".config.mts", ".gradle", ".gradle.kts", ".tf"),
    ...prefixes("babel.config.", ".babelrc"),
    ...names("cmakelists.txt", "meson.build", "conftest.py", "podfile", "vagrantfile"),
    // Every prisma schema (prisma/schema.prisma, a root schema.prisma, multi-file schemas, `prisma.schema` paths).
    { suffix: ".prisma" },
    // Configs tools load as code or that name code to load (S9R2-11): any JS / TS dotfile (`.commitlintrc.js`,
    // `.cz-config.js`, `.mocharc.cjs`, `.markdownlint-cli2.cjs`), `*.conf.*` (karma), `*.workspace.*`
    // (vitest), gulp and grunt files, tsconfig / jsconfig (`ts-node.require`), deno.json(c) (`lint.plugins`).
    { test: (base) => DOTFILE_CODE.test(base) || CONF_CODE.test(base) || WORKSPACE_CONFIG.test(base) || TASK_FILE.test(base) || TSCONFIG.test(base) },
    ...names("jsconfig.json", "deno.json", "deno.jsonc"),
  ],
};
