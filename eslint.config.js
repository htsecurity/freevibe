import js from "@eslint/js";
import tseslint from "typescript-eslint";

/**
 * Brand cast bans (spec §7.10 for SafeText; §15.15 and Part C.3 for the sandbox brands and the
 * MintedCheck predicate that proves them). A cast to a brand is how forged text, a fake lease, review,
 * executor or minting check would be made. The selectors are anchored
 * to the asserted type (`x as T`, `<T>x`, and type arguments inside it such as `Readonly<T>`), so a
 * brand named in the operand is not a cast. They catch plain, qualified (`ns.T`) and `import()` names;
 * aliases need the type checker, which tests/sandbox-arch.test.ts and tests/safe-text.test.ts run.
 */
function castBan(names, message) {
  const ref = `:matches(TSTypeReference[typeName.name=${names}], TSTypeReference[typeName.right.name=${names}], TSImportType[qualifier.name=${names}])`;
  const cast = ":matches(TSAsExpression, TSTypeAssertion)";
  return [
    { selector: `${cast} > .typeAnnotation${ref}`, message },
    { selector: `${cast} > .typeAnnotation ${ref}`, message },
  ];
}

const SANDBOX_BAN = castBan(
  "/^(SandboxLease|ReviewedSelection|SandboxExecutor)$/",
  "Sandbox brands are minted only in probe.ts, review-view.ts and executor.ts (§15.15).",
);
const SAFE_TEXT_BAN = castBan(
  "/^SafeText$/",
  "SafeText is minted only in lib/safe-text.ts, lib/sanitize.ts and tui/theme.ts (§7.10): sanitize instead.",
);
const MINTED_CHECK_BAN = castBan(
  "/^MintedCheck$/",
  "A MintedCheck comes only from createMintRegistry() (src/agent/sandbox/minted.ts); export its isMinted instead.",
);
/** The only files allowed to cast to a sandbox brand; tests/sandbox-arch.test.ts narrows this per brand. */
const SANDBOX_MINTERS = [
  "src/agent/sandbox/probe.ts",
  "src/app/sandbox/review-view.ts",
  "src/agent/sandbox/executor.ts",
  "tests/helpers/fake-sandbox-executor.ts",
];
const SAFE_TEXT_MINTERS = ["src/lib/safe-text.ts", "src/lib/sanitize.ts", "src/tui/theme.ts"];
/** The only file allowed to assert a MintedCheck (the one assertion that attaches its brand). */
const MINTED_CHECK_MINTERS = ["src/agent/sandbox/minted.ts"];
/** The fake helper may also cast to MintedCheck, for its sanctioned never-true, non-genuine test checks only. */
const FAKE_HELPER = ["tests/helpers/fake-sandbox-executor.ts"];
const TS_FILES = ["**/*.ts", "**/*.mts", "**/*.cts", "**/*.tsx"];

// Desktop uses ESM build and test scripts, with CommonJS kept only for
// Electron's isolated main/preload entry points and the local ACP fixture.
const nodeDesktopGlobals = {
  process: "readonly", Buffer: "readonly", URL: "readonly", AbortSignal: "readonly",
  AbortController: "readonly", fetch: "readonly", setTimeout: "readonly", clearTimeout: "readonly",
};
const browserGlobals = {
  document: "readonly", location: "readonly", innerHeight: "readonly", innerWidth: "readonly",
  devicePixelRatio: "readonly",
};

export default tseslint.config(
  { ignores: ["dist/**", "node_modules/**", "coverage/**"] },
  js.configs.recommended,
  ...tseslint.configs.strict,
  {
    files: ["**/*.ts"],
    rules: {
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/consistent-type-imports": "error",
      "no-console": "off",
    },
  },
  // no-restricted-syntax options do not merge across blocks (a later block replaces them), so each
  // file set gets its full list: all three bans, or the ones its minting role leaves.
  { files: TS_FILES, rules: { "no-restricted-syntax": ["error", ...SANDBOX_BAN, ...SAFE_TEXT_BAN, ...MINTED_CHECK_BAN] } },
  { files: SANDBOX_MINTERS, rules: { "no-restricted-syntax": ["error", ...SAFE_TEXT_BAN, ...MINTED_CHECK_BAN] } },
  { files: SAFE_TEXT_MINTERS, rules: { "no-restricted-syntax": ["error", ...SANDBOX_BAN, ...MINTED_CHECK_BAN] } },
  { files: MINTED_CHECK_MINTERS, rules: { "no-restricted-syntax": ["error", ...SANDBOX_BAN, ...SAFE_TEXT_BAN] } },
  { files: FAKE_HELPER, rules: { "no-restricted-syntax": ["error", ...SAFE_TEXT_BAN] } },
  // Web spec §1.3: the shared service layer is pure; no client code (TUI, its views or its commands).
  {
    files: ["src/agent/service/**/*.ts"],
    rules: {
      "no-restricted-imports": ["error", { patterns: [
        { group: ["**/tui/**", "**/app/views/**", "**/app/commands/**"], message: "src/agent/service is shared by the TUI and the web: no client imports (web spec §1.3)." },
      ] }],
    },
  },
  {
    files: ["**/*.mjs", "**/*.js"],
    languageOptions: {
      globals: { process: "readonly", console: "readonly", URL: "readonly" },
    },
  },
  {
    files: ["desktop/*.mjs"],
    languageOptions: { globals: nodeDesktopGlobals },
  },
  {
    files: ["desktop/app/*.cjs", "tests/fixtures/local-acp-client.cjs"],
    languageOptions: {
      sourceType: "commonjs",
      globals: { ...nodeDesktopGlobals, module: "readonly", exports: "readonly", require: "readonly", __dirname: "readonly" },
    },
    rules: {
      "@typescript-eslint/no-require-imports": ["error", { allow: ["^node:", "^electron$", "^\\./(?:client-catalog|client-install|client-package|preview)\\.cjs$"] }],
    },
  },
  {
    files: ["desktop/app/preload.cjs"],
    languageOptions: {
      globals: { ...browserGlobals, window: "readonly", CustomEvent: "readonly", MutationObserver: "readonly", addEventListener: "readonly" },
    },
  },
  // Browser callbacks executed by Playwright, never by the main process.
  {
    files: ["desktop/{grokenvivo,guia-check,horario,movimiento,prueba-conexiones,prueba-cuenta,qa,retomar-win,win-project,win-qa}.mjs"],
    languageOptions: { globals: browserGlobals },
  },
  // Web spec SC-9 and T-XSS-0: the browser client builds the DOM node by node and logs nothing.
  {
    files: ["web/**/*.ts"],
    rules: {
      "no-console": "error",
      "no-eval": "error",
      "no-implied-eval": "error",
      "no-new-func": "error",
      "no-restricted-properties": ["error",
        { property: "innerHTML", message: "Build DOM with el()/textContent (SC-9)." },
        { property: "outerHTML", message: "Build DOM with el()/textContent (SC-9)." },
        { property: "insertAdjacentHTML", message: "Build DOM with el()/textContent (SC-9)." },
        { property: "createContextualFragment", message: "Build DOM with el()/textContent (SC-9)." },
        { object: "document", property: "write", message: "Build DOM with el()/textContent (SC-9)." },
        { object: "document", property: "writeln", message: "Build DOM with el()/textContent (SC-9)." },
      ],
    },
  },
);
