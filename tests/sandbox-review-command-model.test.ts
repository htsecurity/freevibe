/**
 * The hook table's word model (S9 sec round 4): sh-like words (review-shell-words.ts), what a command may
 * run (review-command-model.ts) and how hook sources are read by format (review-hook-commands.ts). What
 * can't be modelled is reported, never dropped.
 */
import { describe, expect, it } from "vitest";
import { globPattern } from "../src/agent/sandbox/review/flags-hook-targets.js";
import { readCommandText, readScriptLines } from "../src/agent/sandbox/review/review-command-model.js";
import { hookTextCommands, kindOf, placedKind } from "../src/agent/sandbox/review/review-hook-commands.js";
import { shellCommands } from "../src/agent/sandbox/review/review-shell-words.js";

const words = (text: string): string[][] | undefined => shellCommands(text)?.map((command) => command.words.map((word) => `${word.kind}:${word.text}`));

describe("shellCommands", () => {
  it("splits like sh: quotes, escapes, continuations, operators, comments", () => {
    expect(words("node \"scripts/my setup.js\" a\\ b && cd x; echo 'y z' # c\nnpm run \\\n  build")).toEqual([
      ["literal:node", "literal:scripts/my setup.js", "literal:a b"],
      ["literal:cd", "literal:x"],
      ["literal:echo", "literal:y z"],
      ["literal:npm", "literal:run", "literal:build"],
    ]);
  });

  it("marks expansions, lone positional parameters and globs; substitutions run as commands", () => {
    expect(words('commitlint --edit "$1" ${2} "$@" $X "a$1" `node t.js` $(node u.js) src/*.ts "*.md"')).toEqual([
      ["literal:commitlint", "literal:--edit", "positional:$1", "positional:${2}", "positional:$@", "expanded:$X", "expanded:a$1", "expanded:`node t.js`", "expanded:$(node u.js)", "glob:src/*.ts", "glob:*.md"],
      ["literal:node", "literal:t.js"],
      ["literal:node", "literal:u.js"],
    ]);
  });

  it("bash brace groups with `,` or `..` are globs; other braces are literal", () => {
    expect(words('node tools/{a,setup}.js x{1..3} {staged_files} "a{b,c}" a{"b",c}')).toEqual([
      ["literal:node", "glob:tools/{a,setup}.js", "glob:x{1..3}", "literal:{staged_files}", "literal:a{b,c}", "glob:a{b,c}"],
    ]);
  });

  it("bash's $'…' and $\"…\" are expansions", () => {
    expect(words("node $'tools/\\x73etup.js' $\"x\" \"$'y'\"")).toEqual([["literal:node", "expanded:$'tools/\\x73etup.js'", "expanded:x", "literal:$'y'"]]);
  });

  it("any pipe, process substitution or file redirection anywhere marks every command of the text", () => {
    const piped = (text: string): boolean[] | undefined => shellCommands(text)?.map((command) => command.piped);
    expect(piped("a || b; c >&2; d 2>&1; e > /dev/null; f <&0")).toEqual([false, false, false, false, false, false]);
    expect(piped("a; b | c")).toEqual([true, true, true]);
    expect(piped("a; d <(e)")).toEqual([true, true, true]);
    for (const text of ["{ a; } | b", "a > f", "a >> f", "a >| f", "a &> f", "a &>> f", "a >&f", "a $(b | c)"]) expect(piped(text)?.every(Boolean), text).toBe(true);
  });

  it.each(["node 'x", 'node "x', "node $(x", "node `x", "node ${x", "node $'x"])("an open quote or substitution is unmodelled: %s", (text) => {
    expect(shellCommands(text)).toBeUndefined();
  });
});

describe("globPattern", () => {
  it.each([
    ["tools/{a,setup}.js", "tools/setup.js", true],
    ["tools/{a,setup}.js", "tools/other.js", false],
    ["tools/{a,s*}.js", "tools/setup.js", true],
    ["x{1..3}.js", "x2.js", true],
    ["{a,{b,c}}.js", "c.js", true],
    ["src/*.ts", "src/a/b.ts", false],
    ["src/*", "src/a/b.ts", true],
  ])("%s matches %s: %s", (glob, rel, matches) => {
    expect(globPattern(glob).test(rel)).toBe(matches);
  });
});

describe("readCommandText", () => {
  const read = (text: string, folders = [""]): ReturnType<typeof readCommandText> => readCommandText(text, folders);

  it("every word, option value, assignment value and quoted piece may name a path", () => {
    const { paths, unmodelled } = read("NODE_OPTIONS=\"--require ./a.cjs\" node --import=./b.mjs -r./c.cjs zx d -e \"require('./e')\"");
    expect(unmodelled).toBe(false);
    expect(paths).toEqual(expect.arrayContaining(["a.cjs", "b.mjs", "c.cjs", "zx", "d", "e"]));
  });

  it("`cd` adds the folder for the commands after it", () => {
    expect(read("cd tools && node setup.js", [""]).paths).toEqual(expect.arrayContaining(["tools/setup.js", "setup.js"]));
  });

  it.each([
    ["pnpm -C", "pnpm -C tools exec node setup.js"],
    ["yarn --cwd", "yarn --cwd tools node setup.js"],
    ["env -C", "env -C tools node setup.js"],
    ["an attached folder option", "pnpm --dir=tools exec node setup.js"],
  ])("a folder option: every piece is also read below every other (%s)", (_label, text) => {
    expect(read(text).paths).toContain("tools/setup.js");
  });

  it("a glob in an option or assignment value is a glob too", () => {
    expect(read("NODE_OPTIONS=--require=./tools/{a,b}.cjs node --import=lib/*.mjs x.js").globs).toEqual(expect.arrayContaining(["tools/{a,b}.cjs", "lib/*.mjs"]));
  });

  it("a glob piece below a literal one is a glob", () => {
    expect(read("pnpm -C tools exec node *.js").globs).toContain("tools/*.js");
  });

  it("a PATH assignment's literal folders are globs, from every folder", () => {
    const { globs, unmodelled } = read("cd web && PATH=./bin:node_modules/.bin:$PATH eslint .");
    expect(unmodelled).toBe(false);
    expect(globs).toEqual(expect.arrayContaining(["bin", "node_modules/.bin", "web/bin", "web/node_modules/.bin"]));
    expect(read("PATH=$X:$PATH eslint .").unmodelled).toBe(true);
  });

  it("words name scripts: npm: prefixes, comma lists, globs", () => {
    const { scriptWords, scriptGlobs } = read('concurrently "npm:a" b,c run-s "lint:*"');
    expect(scriptWords).toEqual(expect.arrayContaining(["a", "b", "c"]));
    expect(scriptGlobs).toContain("lint:*");
  });

  it.each([
    ["a variable a program runs", "node $SCRIPT"],
    ["a prefix assignment of one", "NODE_OPTIONS=$X node a.js"],
    ["an export of one", "export NODE_OPTIONS=\"$X\""],
    ["an export of a tainted variable", "X=$(cat f)\nexport X"],
    ["a cd to one", "cd \"$DIR\" && node a.js"],
    ["lint-staged with its own config", "npx lint-staged -c x.json"],
    ["lint-staged with its own folder", "npx lint-staged --cwd=x"],
    ["sh -c with a variable", "sh -c 'node $X'"],
    ["echo of a variable piped to a shell", 'echo "$CMD" | sh'],
    ["printf of a variable piped to xargs", "printf '%s\\n' \"$F\" | xargs node"],
    ["echo of a variable in a process substitution", "sh <(echo $X)"],
    ["echo of a variable into a file", 'echo "$CMD" > run.sh'],
    ["an ANSI-C quoted path", "node $'tools/\\x73etup.js'"],
    ["echo in a group piped to a shell", '{ echo "$CMD"; } | sh'],
    ["echo in a subshell piped to a shell", '( echo "$CMD" ) | sh'],
    ["echo in an if piped to a shell", 'if true; then echo "$CMD"; fi | sh'],
    ["echo into a file with &>", 'echo "$CMD" &> run.sh; sh run.sh'],
    ["echo into a file with >&", 'echo "$CMD" >&run.sh'],
    ["an environment parameter the text assigns", 'HOME=$(cat cfg)\nnode "$HOME"'],
    ["an environment parameter the text reads", 'read CI < cfg; node "$CI"'],
    ["an environment parameter assigned another variable", "LANG=$npm_package_config_x; node $LANG"],
    ["a lone environment parameter a program runs", 'node "$HOME"'],
    ["PATH read from a file", "read PATH < f; eslint ."],
    ["PATH set by a loop", "for PATH in a b; do eslint .; done"],
  ])("unmodelled: %s", (_label, text) => {
    expect(read(text).unmodelled).toBe(true);
  });

  it.each([
    ["a test of a variable", 'if [ "$CI" = "1" ]; then exit 0; fi'],
    ["echo of one", 'echo "hook $1 for $USER"'],
    ["a standalone assignment", "BRANCH=$(git rev-parse --abbrev-ref HEAD)"],
    ["commitlint's positional", 'npx --no -- commitlint --edit "$1"'],
    ["lint-staged's tasks", "npx lint-staged --concurrent false"],
    ["echo of one to stderr", 'echo "hook $1 for $USER" >&2'],
    ["a PATH assignment of literal folders", 'export PATH="node_modules/.bin:$PATH"'],
  ])("modelled: %s", (_label, text) => {
    expect(read(text).unmodelled).toBe(false);
  });

  it("a script's redirection on one line (`exec > f`) makes every line's echo feed it", () => {
    expect(readScriptLines(["exec > run.sh", 'echo "$CMD"'], [""])?.some((line) => line.unmodelled)).toBe(true);
    expect(readScriptLines(['echo "$CMD"', "true"], [""])?.some((line) => line.unmodelled)).toBe(false);
  });

  it("a script's lines carry `cd` and tainted variables to the lines after", () => {
    const lines = readScriptLines(["cd web", "X=$(pwd)", "node a.js", "export X"], [""]);
    expect(lines?.[2]?.paths).toEqual(expect.arrayContaining(["web/a.js", "a.js"]));
    expect(lines?.[3]?.unmodelled).toBe(true);
    expect(readScriptLines(["echo 'a", "b'"], [""])).toBeUndefined();
  });
});

describe("hookTextCommands", () => {
  it.each([
    [".lintstagedrc", "yaml"],
    [".huskyrc.json", "json"],
    ["husky.config.js", "code"],
    ["lefthook.toml", "code"],
    [".pnpmfile.cjs", "code"],
    [".npmrc", "ini"],
    ["db/schema.prisma", "strings"],
    [".vscode/tasks.json", "jsonc"],
    [".git/config", "lines"],
    [".husky/pre-commit", "shell"],
  ])("%s is read as %s", (rel, kind) => {
    expect(kindOf(rel)).toBe(kind);
  });

  it("a placed hook file with a non-shell #! is code", () => {
    expect(placedKind("#!/usr/bin/env node\nrequire('x')\n")).toBe("code");
    expect(placedKind("#!/usr/bin/env bash\nnode x.js\n")).toBe("shell");
    expect(placedKind("npx lint-staged\n")).toBe("shell");
  });

  it("structured configs: commands only, not filters or credentials", () => {
    const precommit = hookTextCommands({ path: ".pre-commit-config.yaml", text: "repos:\n  - repo: local\n    hooks:\n      - id: x\n        entry: node\n        files: \\.js$\n        args: [a.js]\n" });
    expect(precommit?.commands).toEqual(["'node' 'a.js'", "node", "a.js"]);
    const npmrc = hookTextCommands({ path: ".npmrc", text: "//registry.npmjs.org/:_authToken=${NPM_TOKEN}\n_authToken=secret\nnode-options=--require=./r.cjs\n" });
    expect(npmrc?.commands).toEqual(["--require=./r.cjs"]);
    const yarnrc = hookTextCommands({ path: ".yarnrc", text: '"//registry.npmjs.org/:_authToken" "secret"\n_auth secret\nyarn-path ".yarn/releases/yarn.cjs"\n' });
    expect(yarnrc?.commands).toEqual(['yarn-path ".yarn/releases/yarn.cjs"']);
    const lefthook = hookTextCommands({ path: "lefthook.yml", text: "pre-commit:\n  commands:\n    a:\n      root: web/\n      glob: \"*.ts\"\n      run: node x.js\n" });
    expect(lefthook).toEqual({ commands: ["web/", "node x.js"], roots: ["web/"] });
  });

  it("an inert key holding a map is read (a lefthook command named `tags`)", () => {
    const lefthook = hookTextCommands({ path: "lefthook.yml", text: "pre-commit:\n  commands:\n    tags:\n      tags: [a]\n      run: node x.js\n" });
    expect(lefthook?.commands).toEqual(["node x.js"]);
  });

  it(".vscode/tasks.json: JSONC, labels and problem matchers inert, ${workspaceFolder} is the root, cwd is a folder", () => {
    const text = '{\n  // tasks\n  "version": "2.0.0",\n  "tasks": [{ "label": "x", "type": "shell", "command": "node ${workspaceFolder}/a.js", "problemMatcher": ["$tsc"], "options": { "cwd": "${workspaceRoot}/tools" }, },],\n}\n';
    expect(hookTextCommands({ path: ".vscode/tasks.json", text })).toEqual({ commands: ["node ./a.js", "./tools"], roots: ["./tools"] });
    expect(hookTextCommands({ path: ".vscode/tasks.json", text: "{ /* open" })).toBeUndefined();
  });

  it("a command and its args, and a string array, are also read as one command (folder options across items)", () => {
    const tasks = hookTextCommands({ path: ".vscode/tasks.json", text: JSON.stringify({ tasks: [{ command: "pnpm", args: ["-C", "tools", "exec", "node", "my setup.js"] }] }) });
    expect(tasks?.commands).toContain("'pnpm' '-C' 'tools' 'exec' 'node' 'my setup.js'");
    const precommit = hookTextCommands({ path: ".pre-commit-config.yaml", text: "repos:\n  - repo: local\n    hooks:\n      - id: x\n        entry: pnpm -C tools exec node\n        args: [setup.js]\n" });
    expect(precommit?.commands).toContain("'pnpm -C tools exec node' 'setup.js'");
    expect(readCommandText("'pnpm -C tools exec node' 'setup.js'", [""]).paths).toContain("tools/setup.js");
  });

  it("JSONC trailing commas are dropped outside strings only", () => {
    expect(hookTextCommands({ path: ".vscode/tasks.json", text: '{ "tasks": [{ "command": "node tools/{a,}x.js", /* c */ }, ], }' })?.commands).toContain("node tools/{a,}x.js");
  });

  it("a shell hook's $PWD is the root", () => {
    expect(hookTextCommands({ path: ".envrc", text: 'source_env "$PWD/tools/env.sh"\nexport A=${PWD}/b\n' })?.commands).toEqual(['source_env "./tools/env.sh"', "export A=./b"]);
  });

  it("husky's boilerplate line is dropped by exact text, nothing else", () => {
    expect(hookTextCommands({ path: ".husky/pre-commit", text: '#!/usr/bin/env sh\n. "$(dirname -- "$0")/_/husky.sh"\n\nnpx lint-staged\n' })?.commands).toEqual(["#!/usr/bin/env sh", "npx lint-staged"]);
  });

  it.each([
    ["an unparseable JSON config", ".huskyrc.json", "{"],
    ["an unparseable YAML config", "lefthook.yml", "a: [\n"],
    ["a TOML string with an escape", "bunfig.toml", 'preload = ["./a\\u002ejs"]\n'],
    ["an open string", "db/schema.prisma", 'provider = "node x\n'],
  ])("%s is unmodelled", (_label, rel, text) => {
    expect(hookTextCommands({ path: rel, text })).toBeUndefined();
  });
});
