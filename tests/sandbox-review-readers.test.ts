/**
 * The hook table's round 5 readers and word rules (S9R2): gyp, make, just, mise and generated git hooks
 * (review-hook-readers.ts, review-generated-hooks.ts), and the word model's fed commands, `~`, `!` values,
 * nesting cap and inline code (review-shell-words.ts, review-command-model.ts). What can't be modelled is
 * reported, never dropped.
 */
import { describe, expect, it } from "vitest";
import { nameable } from "../src/agent/sandbox/review/flags-hook-targets.js";
import { readCommandText } from "../src/agent/sandbox/review/review-command-model.js";
import { withoutTemplateLines } from "../src/agent/sandbox/review/review-generated-hooks.js";
import { hookTextCommands, kindOf } from "../src/agent/sandbox/review/review-hook-commands.js";
import { gypCommands, justCommands, makeCommands } from "../src/agent/sandbox/review/review-hook-readers.js";
import { shellCommands } from "../src/agent/sandbox/review/review-shell-words.js";

const read = (text: string): ReturnType<typeof readCommandText> => readCommandText(text, [""]);

describe("shellCommands round 5", () => {
  it("a quoted *, ? or [ makes a glob; a quoted brace does not", () => {
    expect(shellCommands("node 'tools/*.js' \"a?b\" 'x[1]' '{a,b}'")?.[0]?.words.map((word) => word.kind)).toEqual(["literal", "glob", "glob", "glob", "literal"]);
  });

  it("an unquoted ~ at a word's start or after = or : is an expansion; a quoted or inner one is not", () => {
    expect(shellCommands("node ~/x.js '~/y.js' a~b P=~/c Q=a:~/d")?.[0]?.words.map((word) => word.kind)).toEqual(["literal", "expanded", "literal", "literal", "expanded", "expanded"]);
  });

  it("marks the commands that read another command's output", () => {
    const fed = (text: string): boolean[] | undefined => shellCommands(text)?.map((command) => command.fed);
    expect(fed("a | b; c")).toEqual([false, true, false]);
    // A fed compound command: every later command counts as fed (over-match, the end of the compound isn't tracked).
    expect(fed("a | while read f; do node x; done; c")).toEqual([false, true, true, true, true]);
    expect(fed("a | ( b; c )")).toEqual([false, true, true]);
    expect(fed("sh <(a)")).toEqual([true, false]);
    expect(fed("a || b")).toEqual([false, false]);
  });
});

describe("readCommandText round 5", () => {
  it.each([
    ["find -exec", "find tools -name '*.js' -exec node {} \\;"],
    ["a {} word", "run-each {} tools"],
    ["xargs", "xargs node < list.txt"],
    ["fd -x", "fd -e js -x node"],
    ["a pipe into a shell", "cat list.txt | sh"],
    ["a pipe of an escaped printf", "printf '\\164ools/x.js' | xargs node"],
    ["a tilde path", "node ~/p/x.js"],
    ["a bare cd", "cd && node x.js"],
    ["a cd home", "cd ~/p && node x.js"],
    ["a ~ PATH part", "PATH=~/bin:$PATH lint"],
    ["joined string pieces", "node -e \"require(['.', 'x.js'].join('/'))\""],
    ["a concatenation", "node -e \"require('./a' + b)\""],
    ["a template literal", "node -e 'require(`./${d}/x.js`)'"],
    ["a command in a parameter default of an echo", "echo \"${X:-$(cat tools/list.txt | sh)}\""],
    ["a backquoted command in a parameter default", "echo ${X:-`sh tools/l`}"],
    ["a literal echo joined with a file's text", "echo x | cat - tools/list.txt | sh"],
    ["a literal echo into a shell given an argument", "echo x | sh -s"],
  ])("unmodelled: %s", (_label, text) => {
    expect(read(text).unmodelled).toBe(true);
  });

  it.each([
    ["a grep of the staged names", "git diff --cached --name-only | grep -q '\\.ts$'"],
    ["a literal echo into a shell", "echo \"node scripts/other.js\" | sh"],
    ["a plain parameter default", "echo \"${X:-y}\""],
    ["an echo of backquotes", "echo '`pre-commit` not found' 1>&2"],
    ["one require of one path", "node -e \"require('./tools/x.js')\""],
    ["a quoted ~ (a folder named ~)", "node '~/x.js'"],
  ])("modelled: %s", (_label, text) => {
    expect(read(text).unmodelled).toBe(false);
  });

  it("names the files of `!` values, Python modules, `from … import`, quoted commands and backquoted paths", () => {
    expect(read("!tools/st.sh").paths).toContain("tools/st.sh");
    expect(read("python3 -c 'from tools import lint, fmt'").paths).toEqual(expect.arrayContaining(["tools.lint", "tools.fmt"]));
    expect(read("node -e \"require('child_process').execSync('node tools/x.js')\"").paths).toContain("tools/x.js");
    expect(read("node -e 'require(`./tools/y.js`)'").paths).toContain("tools/y.js");
    expect(read("node '~/x.js'").paths).toContain("~/x.js");
  });

  it("a word with blanks nested past the cap is unmodelled", () => {
    const quote = (text: string): string => `'${text.split("'").join("'\\''")}'`;
    const wrap = (text: string, levels: number): string => (levels === 0 ? text : wrap(`sh -c ${quote(text)}`, levels - 1));
    expect(read(wrap("node x.js", 3)).unmodelled).toBe(false);
    expect(read(wrap("node x.js", 7)).unmodelled).toBe(true);
  });
});

describe("gyp", () => {
  it("reads every literal and command expansion body, decoding plain escapes, skipping comments", () => {
    const read = gypCommands("{ # it's a comment\n 'includes': ['common.gypi'],\n 'x': [\"<!@(node -p \\\"require('a').include\\\")\", '<!(node <(module_root_dir)/gen.js)'] }\n");
    expect(read?.commands).toEqual(["includes", "common.gypi", "x", "<!@(node -p \"require('a').include\")", "node -p \"require('a').include\"", "<!(node ./gen.js)", "node ./gen.js"]);
  });

  it.each([
    ["a gyp variable", "{ 'a': '<(tools)/x.js' }"],
    ["a list expansion", "{ 'a': '<@(srcs)' }"],
    ["a list command", "{ 'a': '<!([\"node\", \"x.js\"])' }"],
    ["an escape", "{ 'a': 'x\\n' }"],
    ["an open string", "{ 'a': 'x }"],
    ["an open command", "{ 'a': '<!(node x.js' }"],
  ])("%s is unmodelled", (_label, text) => {
    expect(gypCommands(text)).toBeUndefined();
  });
});

describe("make", () => {
  it("reads recipes, assignments, prerequisites, includes of make files and $(shell …)", () => {
    const read = makeCommands("SHELL := tools/sh.sh\ninclude tools/defs.mk\nX = $(shell node gen.js)\nlint: deps ; @echo $$HOME\n\t@-node tools/lint.js \\\n\t  --fix\n");
    expect(read?.commands).toEqual(["tools/sh.sh", "tools/defs.mk", "node gen.js", "deps", "echo $HOME", "node tools/lint.js  \t  --fix"]);
  });

  it.each([
    ["a make variable", "lint:\n\t$(NODE) x.js\n"],
    ["an automatic variable", "%.o: %.c\n\tcc $<\n"],
    ["define", "define X\nnode x.js\nendef\n"],
    ["an include of another file", "include tools/rules.inc\n"],
    ["an open $(shell", "X = $(shell node x.js\n"],
  ])("%s is unmodelled", (_label, text) => {
    expect(makeCommands(text)).toBeUndefined();
  });
});

describe("just, mise, Taskfile, pnpm-workspace.yaml", () => {
  it("just: recipe lines are commands; interpolation, shebang recipes and imports are unmodelled", () => {
    expect(justCommands("lint:\n    @node tools/lint.js\n")?.commands).toEqual(["lint:", "node tools/lint.js"]);
    for (const text of ["lint:\n    node {{x}}\n", "lint:\n    #!/usr/bin/env node\n    x\n", "import 'x.just'\n", "[script]\nlint:\n    x\n"]) expect(justCommands(text), text).toBeUndefined();
  });

  it("mise: strings are commands, {{config_root}} is the folder, other templates are unmodelled", () => {
    expect(hookTextCommands({ path: "mise.toml", text: "[env]\n_.source = \"{{config_root}}/tools/env.sh\"\n" })?.commands).toEqual(["./tools/env.sh"]);
    expect(hookTextCommands({ path: ".config/mise/config.toml", text: "[hooks]\nenter = \"{{env.X}}\"\n" })).toBeUndefined();
  });

  it("Taskfile: commands; a template or includes is unmodelled", () => {
    expect(hookTextCommands({ path: "Taskfile.yml", text: "version: '3'\ntasks:\n  a:\n    desc: x y\n    cmds: [node a.js]\n" })?.commands).toEqual(["node a.js"]);
    expect(hookTextCommands({ path: "Taskfile.yml", text: "tasks:\n  a:\n    cmds: ['node {{.X}}']\n" })).toBeUndefined();
    expect(hookTextCommands({ path: "Taskfile.yml", text: "includes:\n  x: ./x.yml\n" })).toBeUndefined();
  });

  it("pnpm-workspace.yaml: every setting but the packages patterns", () => {
    expect(hookTextCommands({ path: "pnpm-workspace.yaml", text: "packages:\n  - 'packages/*'\npnpmfile: tools/p.cjs\n" })?.commands).toEqual(["tools/p.cjs"]);
  });

  it.each([
    ["binding.gyp", "gyp"],
    ["src/common.gypi", "gyp"],
    ["Makefile", "make"],
    ["tools/rules.mk", "make"],
    ["justfile", "just"],
    ["mise.local.toml", "mise"],
    [".config/mise/config.toml", "mise"],
    ["Taskfile.yml", "taskfile"],
    ["deno.jsonc", "jsonc"],
    ["apps/a/project.json", "json"],
  ])("%s is read as %s", (rel, kind) => {
    expect(kindOf(rel)).toBe(kind);
  });

  it("an .envrc that uses flake or nix names the nix files", () => {
    expect(hookTextCommands({ path: ".envrc", text: "use flake\n" })?.commands[0]).toContain("flake.nix");
    expect(hookTextCommands({ path: ".envrc", text: "use_nix\n" })?.commands[0]).toContain("shell.nix");
  });
});

describe("TOML and prisma string literals", () => {
  it("comments are skipped; a quote of either kind left open is unmodelled", () => {
    expect(hookTextCommands({ path: "bunfig.toml", text: "# don't \"run\"\npreload = ['./a.ts']\n" })?.commands).toEqual(["./a.ts"]);
    expect(hookTextCommands({ path: "db/schema.prisma", text: "// it's \"fine\"\ngenerator x { provider = \"node gen.js\" }\n" })?.commands).toEqual(["node gen.js"]);
    expect(hookTextCommands({ path: "mise.toml", text: "[hooks]\nenter = '''a'''b'''\n" })).toBeUndefined();
    expect(hookTextCommands({ path: "bunfig.toml", text: "preload = ['./a.ts\n" })).toBeUndefined();
  });
});

describe("generated git hooks", () => {
  it("only the managers' own template lines are dropped; a changed one stays", () => {
    const text = '#!/bin/sh\nnode tools/x.js\n    "$LEFTHOOK_BIN" "$@"\n"$dir/node_modules/lefthook/bin/index.js" "$@"\n"$dir/node_modules/../tools/y.js" "$@"\nexec "$INSTALL_PYTHON" -mpre_commit "${ARGS[@]}"\n';
    expect(withoutTemplateLines(text)).toBe('#!/bin/sh\nnode tools/x.js\n"$dir/node_modules/../tools/y.js" "$@"\n');
  });

  it("a generated hook keeps the lines a user added", () => {
    const read = hookTextCommands({ path: ".git/hooks/pre-commit", kind: "generated", text: "#!/bin/sh\nnode tools/x.js\ncall_lefthook run \"pre-commit\" \"$@\"\n" });
    expect(read?.commands).toContain("node tools/x.js");
  });
});

describe("hook words that can name a file", () => {
  it("a component longer than any file system's name limit names nothing", () => {
    expect(nameable(`tools/${"a".repeat(255)}`)).toBe(true);
    expect(nameable(`tools/${"a".repeat(256)}/x.js`)).toBe(false);
  });
});
