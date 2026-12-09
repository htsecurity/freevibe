/**
 * Full mode's closed grammar (slice C rebuild, 2026-12-07): the raw command string must be one of a
 * few exact shapes before Full runs it unasked. Pure tests over a fake project, then the disk reader
 * (realpath, package.json scripts, Makefile targets) against a real temporary project. Full now asks for
 * every git command (polish review F1-F3, 2026-12-07).
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { acceptsFullGrammar, type GrammarProject } from "../src/agent/permissions/full-grammar.js";
import { diskGrammarProject } from "../src/agent/permissions/full-grammar-project.js";

/** Folders of the fake project; any other name with an extension is a regular file, the rest is new. */
const FAKE_FOLDERS = new Set([".", "src", "box", "tests", "build", "app/[id]", "app/[slug]", "app/(auth)"]);

/**
 * A project with scripts test, lint, build, typecheck, test:unit, Make targets test and build, and `out` linking outside.
 * Paths with an extension (`a.txt`, `src/a.ts`) are regular files; FAKE_FOLDERS are folders; anything else is not there.
 */
const fake: GrammarProject = {
  hasScript: (name) => ["test", "lint", "build", "typecheck", "test:unit", "check", "format"].includes(name),
  hasMakeTarget: (name) => ["test", "build"].includes(name),
  realRelative: (relative) => (relative === "out" || relative.startsWith("out/") ? undefined : path.posix.normalize(relative)),
  hardLinked: () => false,
  holdsFreevibeHome: () => false,
  ownsGitRepository: () => true,
  entryKind: (relative) => {
    const normal = path.posix.normalize(relative).replace(/\/+$/u, "") || ".";
    if (FAKE_FOLDERS.has(normal)) return "directory";
    return /\.[a-z]+$/u.test(normal) ? "file" : "missing";
  },
  foldCase: true,
};
const accepts = (command: string): boolean => acceptsFullGrammar(command, fake);

describe("accepted shapes", () => {
  it.each([
    "ls", "ls -la src", "ls -la", "pwd", "cat src/a.ts", "cat -n src/a.ts", "head -n 5 README.md", "tail -20 log.txt", "wc -l src/a.ts",
    "file src/a.ts", "stat src/a.ts", "du -sh src", "echo hello", "echo 'hola, mundo'", "diff -u a.txt b.txt",
    "grep -rn foo src", "grep -e foo src", "grep 'a b' src/a.ts", "rg foo src", "rg -n -i 'foo bar' src", "rg --files src",
    "find src -name '*.ts'", "find . -type f -maxdepth 2", "tree -L 2 src", "cat src/a.ts | grep a", "cat a.txt | sort | uniq -c",
    "ls src | head -5", "cut -d , -f 1 data.csv", "cat a.txt | tr -d x",
    "mkdir -p build", "touch notes.md", "cp a.txt b.txt", "mv a.txt b.txt", "rm a.txt", "mkdir -p build && cp a.txt build",
    "tsc --noEmit", "tsc --noEmit -p tsconfig.json", "eslint .", "eslint --fix src/a.ts", "prettier --check .", "prettier --write src/a.ts",
    "npm test", "npm run lint", "npm run test:unit", "pnpm lint", "pnpm test", "pnpm run build", "pnpm typecheck", "yarn test", "yarn build",
    "bun run test", "cargo test", "cargo build --release", "cargo fmt", "go test ./...", "go vet ./...", "pytest", "pytest -q tests",
    "make test", "npm test | tail -5", "ls  src", " ls src ", "ls&&pwd", "ls|head",
  ])("accepts %s", (command) => {
    expect(accepts(command)).toBe(true);
  });
});

describe("review round 1 shapes (R1-2, R1-5, R1-6, R1-7)", () => {
  it.each([
    "npm test -- src/a.test.ts", "npm test -- src/a.test.ts src/b.test.ts", "pnpm test -- src", "yarn test -- src/a.test.ts",
    "pytest -k test_a", "pytest -k 'login and not slow'", "pytest -m slow", "pytest -x -k test_login --tb short", "pytest --tb=short tests",
    "pytest --tb no", "pytest --tb=line",
    "go test -v ./...", "go test -run TestX ./...", "go test -count 1 ./...", "go test -race ./...", "go test ./pkg/...", "go test ./pkg/sub/...",
    "go test -v -run 'TestX|TestY' -count 1 -race ./pkg/...", "go build ./pkg/...", "go vet ./pkg/...",
    "cargo test -- --nocapture",
    "grep -e a -e b src", "rg -e a -e b src", "find src -name a -name b",
    "cat 'src/a.ts'", "cat \"src/a.ts\"", "cat 'app/[id]/page.tsx'",
    "mkdir -p 'app/[slug]'", "ls 'app/[id]'", "cat 'my file.txt'", "cp 'app/[id]/page.tsx' 'app/[slug]/page.tsx'", "rm 'my file.txt'",
  ])("accepts %s", (command) => {
    expect(accepts(command)).toBe(true);
  });
});

/** Full now asks for every git command (polish review F1-F3, 2026-12-07); these shapes used to run unasked. */
describe("git asks in Full (polish F1-F3)", () => {
  it.each([
    "git status", "git status -s", "git diff", "git diff --stat", "git diff --cached src", "git log --oneline -5", "git log -n 3",
    "git show --stat HEAD", "git branch", "git branch -a", "git rev-parse --show-toplevel", "git ls-files src", "git blame src/a.ts",
    "git add src/a.ts", "git add -A", "git add .", "git commit -m wip", "git commit -m 'feat: añade función'", "git commit -am 'fix x'",
    "git restore --staged src/a.ts", "npm test && git status",
    "git branch --show-current", "git diff -- src", "git diff --stat -- src src/a.ts", "git log --oneline -- src/a.ts", "git log -3 -- src",
    "git commit -m 'feat: x' -m 'body line'", "git add 'app/(auth)/page.tsx'", "git diff 'app/[id]/page.tsx'",
  ])("git asks in Full (polish F1-F3): %s", (command) => {
    expect(accepts(command)).toBe(false);
  });
});

describe("operators and characters ask", () => {
  it.each([
    "ls; pwd", "ls & pwd", "ls || pwd", "ls |& cat", "ls\npwd", "ls\tsrc", "ls > out.txt", "ls >> out.txt", "ls >| out.txt", "ls &> out.txt",
    "ls 2> err.txt", "cat < a.txt", "cat <> a.txt", "cat <<EOF\nx\nEOF", "cat <<< x", "ls $HOME", "echo $(id)", "echo `id`", "ls src\\ x",
    "ls {a,b}", "ls *.ts", "ls a?", "ls [ab]", "ls ~", "ls ~/x", "ls # c", "! ls", "(ls)", "ls (x)", "NODE_ENV=test npm test",
    "cd src && ls", "pushd src", "popd", "ls &&", "&& ls", "| ls", "ls | | cat", "", " ", "ls && && pwd",
    "echo a'b'c", "echo 'a'b", "echo a\"b\"", "echo 'a\"b", "echo \"$x\"", "echo \"`id`\"", "echo 'a\\b'", "echo 'hi!'", "echo \"x\\y\"",
    "echo 'unclosed", "echo \"unclosed",
    "=node", "cp src/a.ts =mytool", "rm =tool2", "mv =tool3 src/", "touch =node", "cat =ssh", "echo =x", "grep =x src", "git add =x",
    "ls src =node", "npm test -- =x", "cat a.txt|=x", "ls&&=x",
  ])("asks: %j", (command) => {
    expect(accepts(command)).toBe(false);
  });
});

describe("command names ask unless they are an exact table entry", () => {
  it.each([
    "/bin/ls", "./ls", "bin/ls", "LS", "Ls -la", "ls.exe", "python3.12 x.py", "node22 x.js", "'ls'", "\"ls\"",
    "env ls", "time npm test", "timeout 5 npm test", "nice ls", "nohup ls", "xargs ls", "exec ls", "command ls", "builtin pwd", "stdbuf -oL ls",
    "sudo ls", "doas ls", "sh x.sh", "bash x.sh", "zsh x.sh", "fish x.fish", "pwsh x.ps1", "python x.py", "python3 x.py", "node x.js",
    "deno test", "bun x.ts", "perl x.pl", "ruby x.rb", "php x.php", "lua x.lua", "awk '{print}' f", "gawk '{print}' f", "mawk 1 f",
    "sed -n 1p f", "cc a.c", "gcc a.c", "clang a.c", "c++ a.cc", "rustc a.rs", "javac A.java", "java A", "jar tf a.jar", "jshell", "ld a.o",
    "go tool compile x.go", "go run x.go", "npx vitest", "pnpx vitest", "bunx vitest", "npm exec vitest", "pnpm dlx x", "pnpm exec x",
    "npm x vitest", "pnpm env use 20", "npm config set x y", "npm link", "npm publish", "npm rm x", "pnpm remove x", "pnpm add x",
    "npm install", "npm i x", "yarn add x", "vite", "next dev", "curl https://x", "wget x", "ssh host", "nc -l 80", "tee x", "ln -s a b",
    "chmod +x a", "xxd -r a b", "tar -xf a.tar", "git", "flibbertigibbet",
  ])("asks: %s", (command) => {
    expect(accepts(command)).toBe(false);
  });
});

describe("flags are exact spellings", () => {
  it.each([
    "ls -lA src", "ls --all", "ls -l -Z", "cat -v a", "head -n5 a", "head --lines=5 a", "head -n x a", "tail -f a", "grep -f pats src",
    "grep --include=x foo src", "grep -R foo src", "rg --pre ./x foo", "rg --pre-glob x foo", "rg -z foo", "rg --search-zip foo", "rg -f pats",
    "rg -L foo", "find . -exec rm {} +", "find . -delete", "find . -fprint x", "find . -fls x", "find . -ok rm", "find . -execdir rm",
    "find . -type x", "find . -maxdepth x", "tree -o out.txt", "tree -R", "sort -o out a", "sort --output=out a", "sort --compress-program=x a",
    "sort -T /tmp a", "uniq a b", "tr -d a b c", "diff a", "file -m magic a", "file -C", "stat -f x a", "du -d 1", "echo -e x",
    "tsc", "tsc -p tsconfig.json", "tsc --project tsconfig.json", "tsc --outDir ../x", "tsc --noemit", "tsc --noEmi", "tsc --noEmit=true", "tsc -b", "tsc @args", "eslint -c x.js .", "eslint --config x.js .",
    "eslint --rulesdir x .", "eslint -f x .", "eslint -o out .", "eslint --resolve-plugins-relative-to x .", "prettier --plugin x .",
    "prettier --config x .", "prettier --fi .", "mkdir -m 777 x", "touch -t 2020 x", "cp -a a b", "cp -rf a b", "cp -P a b", "mv -f a b",
    "rm -f a", "rm -r a", "rm -rf a", "rm -i a", "rm --recursive a",
  ])("asks: %s", (command) => {
    expect(accepts(command)).toBe(false);
  });
});

describe("git asks outside its read, add, commit and unstage shapes", () => {
  it.each([
    "git -c core.pager=id log", "git -C src status", "git --git-dir=x status", "git --no-pager log", "git -p log", "git --exec-path=x status",
    "git --config-env=x=y status", "git diff --output=x", "git diff --ext-diff", "git diff --textconv", "git diff HEAD~1", "git diff a..b",
    "git log --format=%H", "git log --pretty=format:x", "git log -n", "git show --textconv HEAD", "git branch -D main", "git branch x",
    "git branch --list x", "git checkout -b x", "git checkout .", "git switch main", "git stash", "git reset --hard", "git push",
    "git fetch", "git pull", "git clone x", "git remote -v", "git config --get user.name", "git commit", "git commit --amend -m x",
    "git commit -m", "git commit -m -x", "git commit --no-verify -m x", "git restore src/a.ts", "git restore --staged", "git rm a",
    "git add -p", "git add --chmod=+x a", "git add ../x", "git add /abs", "git add :/", "git status ../x", "git blame -L 1,2 a",
    "git rebase main", "git grep foo", "git apply x.patch", "git init", "git init --template=x", "git submodule update", "git -- status",
    "git log --all --source --exec=x", "git ls-files -z", "git diff --", "git diff -- ../x", "git diff -- /abs", "git diff -- -x",
    "git diff -- --stat", "git status -- src", "git show -- src", "git add -- src", "git branch --show-current x",
    "git diff --stat --stat", "git log -n 3 -n 4", "ls -l -l src",
  ])("asks: %s", (command) => {
    expect(accepts(command)).toBe(false);
  });
});

describe("project tasks: exact shapes, existing scripts and Make targets, no extra arguments", () => {
  it.each([
    "npm lint", "npm build", "npm run", "npm run missing", "npm run-script test", "npm test -- --watch", "npm test --prefix x",
    "npm run lint -- --fix", "npm --prefix x test", "npm start", "pnpm missing", "pnpm dev", "pnpm lint --fix", "pnpm --filter x build",
    "pnpm -C x test", "pnpm run missing", "yarn check", "yarn run missing", "yarn test --watch", "bun build", "bun run missing",
    "bun lint --fix", "cargo +nightly test", "cargo run", "cargo install x", "cargo test --manifest-path x", "cargo test -- --x", "cargo publish",
    "go test", "go test ./x", "go test -exec x ./...", "go test -toolexec x ./...", "go run ./...", "go build -o x ./...", "go mod tidy",
    "go get x", "pytest -p evil", "pytest -c x.ini", "pytest --rootdir=x", "pytest @args", "pytest ../x", "pytest /abs", "pytest -k", "pytest -k -x",
    "pytest -k x -p evil", "pytest --tb long", "pytest --tb=long", "pytest --tb", "pytest -m", "pytest --tb=short=x",
    "npm test --", "npm test -- -x", "npm test -- ../x", "npm test -- /abs", "npm test -- 'src/a.ts'", "npm test -- src --watch",
    "npm run test -- src", "npm run lint -- src", "pnpm lint -- src", "bun run test -- src", "npm test -- out/x", "npm test -- -- src",
    "go test ../...", "go test ./../...", "go test /abs/...", "go test x/...", "go test ./out/...", "go test ./.../...", "go test ./pkg/../...",
    "go test -run ./...", "go test -count x ./...", "go test -run=X ./...", "go test -v", "go test ./... ./pkg/...",
    "go build -v ./...", "go vet -race ./...", "go test '-v' ./...", "go test './...'",
    "cargo test --", "cargo test -- --nocapture --x", "cargo build -- --nocapture", "cargo test -- --nocapture --nocapture",
    "make", "make lint", "make -f x test", "make -C x test", "make -I x test", "make -e test", "make --eval=x test", "make CC=x test",
    "make test build", "make -j4 test", "make .PHONY",
  ])("asks: %s", (command) => {
    expect(accepts(command)).toBe(false);
  });
});

describe("operands stay inside the project", () => {
  it.each([
    "cat /etc/passwd", "cat ../x", "cat src/../../x", "cat src/..", "cat -", "ls -- x", "cat @x", "rm out/x", "cat out", "cp a.txt out/b",
    "ls ..", "mkdir -p ../x", "touch /tmp/x", "find / -name x", "find .. -name x", "grep foo ../x", "rg foo /", "diff a.txt ../b",
    "eslint ../x", "prettier --write /tmp", "tsc -p ../tsconfig.json", "cat ''", "cat \"\"",
    "cat '/etc/passwd'", "cat '../x'", "cat 'src/../../x'", "cat '..'", "cat '-'", "cat '--'", "cat '@x'", "cat ':/'", "cat '~'", "cat '~/x'",
    "cat 'out/x'", "ls '..'", "git diff 'HEAD~1'", "cat 'a~'", "git log 'main~2'", "git add ':(top)x'", "git diff 'a..b'", "touch '/tmp/x'", "cp a.txt 'out/b'",
    "eslint 'src'", "eslint --fix 'src/*.ts'", "prettier --write '.vsc*/tasks.json'", "prettier --check 'src'",
  ])("asks: %s", (command) => {
    expect(accepts(command)).toBe(false);
  });
});

describe("writers never target an autorun location; case folded on macOS and Windows", () => {
  it.each([
    "touch .git/hooks/pre-commit", "cp x .git/hooks/pre-commit", "mv x .GIT/hooks/pre-commit", "mkdir -p .git/x", "rm .git/index",
    "cp x sub/.git/config", "touch .husky/pre-commit", "cp x .Husky/pre-commit", "touch .envrc", "touch sub/.envrc", "touch .ENVRC",
    "mkdir -p .vscode", "cp x .vscode/tasks.json", "cp x .idea/workspace.xml", "cp x node_modules/.bin/vitest", "mv .git x",
    "cp .envrc x", "prettier --write .git", "eslint --fix .husky",
  ])("asks: %s", (command) => {
    expect(accepts(command)).toBe(false);
  });

  it.each([
    "touch '.git/hooks/pre-commit'", "cp x '.git/hooks/pre-commit'", "mv x '.GIT/hooks/pre-commit'", "mkdir -p '.git/x'", "rm '.git/index'",
    "cp x 'sub/.git/config'", "touch '.husky/pre-commit'", "touch '.envrc'", "touch 'sub/.envrc'", "mkdir -p '.vscode'",
    "cp x '.idea/workspace.xml'", "cp x 'node_modules/.bin/vitest'", "mv '.git' x", "cp '.envrc' x", "touch '.git./x'", "touch '.git /x'",
    "touch \".git/x\"",
  ])("asks for a quoted autorun target too: %s", (command) => {
    expect(accepts(command)).toBe(false);
  });

  it("reads of autorun locations still run", () => {
    expect(accepts("cat .vscode/tasks.json")).toBe(true);
    expect(accepts("cat .git/HEAD")).toBe(true);
    expect(accepts("ls .husky")).toBe(true);
  });

  it("only folds case where the file system does", () => {
    const caseSensitive = { ...fake, foldCase: false };
    expect(acceptsFullGrammar("touch .GIT/x", caseSensitive)).toBe(true);
    expect(acceptsFullGrammar("touch .git/x", caseSensitive)).toBe(false);
  });
});

describe("chains", () => {
  it.each([
    "cp -r src backup && cat backup/a.ts", "mv src dst && ls dst/x", "cp -r src backup | cat backup/a", "cp a b && rm b",
    "cp -r src/ backup", "cp -r src/. backup", "cp -r . backup", "mv src/ x",
  ])("asks: an operand at or under an earlier copy or move destination, or a copy of a folder's contents: %s", (command) => {
    expect(accepts(command)).toBe(false);
  });

  it("asks when a copy or move would land on a link out of the project: the effective target is dest/name", () => {
    const planted: GrammarProject = { ...fake, realRelative: (relative) => (relative === "box/a.txt" ? undefined : fake.realRelative(relative)) };
    expect(acceptsFullGrammar("cp a.txt box", planted)).toBe(false);
    expect(acceptsFullGrammar("cp src/a.txt box/", planted)).toBe(false);
    expect(acceptsFullGrammar("mv a.txt box", planted)).toBe(false);
    expect(acceptsFullGrammar("cp -r b.txt a.txt box", planted)).toBe(false);
    expect(acceptsFullGrammar("cp b.txt box", planted)).toBe(true);
    expect(accepts("cp -r src backup/.git")).toBe(false);
  });

  it.each(["ls | rm a", "ls | cp a b", "ls | npm test", "ls | git status", "ls | echo x", "ls | ls", "ls | mkdir x", "ls | tsc"])(
    "asks: only filters may read a pipe: %s",
    (command) => {
      expect(accepts(command)).toBe(false);
    },
  );
});

describe("stays linear", () => {
  it("rejects long inputs at once and scans the rest in one pass", () => {
    expect(accepts(`ls ${"a ".repeat(50_000)}`)).toBe(false);
    expect(accepts(`echo '${"x".repeat(100_000)}`)).toBe(false);
  });
});

describe("the disk reader", () => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "fv-grammar-")));
  const outside = realpathSync(mkdtempSync(path.join(tmpdir(), "fv-outside-")));
  mkdirSync(path.join(root, "src"));
  writeFileSync(path.join(root, "src", "a.ts"), "export {};\n");
  writeFileSync(path.join(root, "package.json"), JSON.stringify({ scripts: { test: "vitest run", lint: "eslint ." } }));
  writeFileSync(path.join(root, "Makefile"), ".PHONY: test\nCC := gcc\ntest: build\n\techo ok\nbuild lint:\n\techo b\n");
  symlinkSync(outside, path.join(root, "out"));
  symlinkSync(path.join(outside, "missing"), path.join(root, "dangling"));
  writeFileSync(path.join(outside, "a.ts"), "export {};\n");
  mkdirSync(path.join(root, "box"));
  symlinkSync(path.join(outside, "a.ts"), path.join(root, "box", "a.ts"));
  const project = diskGrammarProject(root, "linux");
  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  });

  it("reads scripts and Make targets", () => {
    expect(project.hasScript("test")).toBe(true);
    expect(project.hasScript("build")).toBe(false);
    expect(project.hasMakeTarget("test")).toBe(true);
    expect(project.hasMakeTarget("lint")).toBe(true);
    expect(project.hasMakeTarget("CC")).toBe(false);
    expect(project.hasMakeTarget(".PHONY")).toBe(false);
  });

  it("resolves operands with realpath, the nearest existing parent for new files", () => {
    expect(project.realRelative("src/a.ts")).toBe("src/a.ts");
    expect(project.realRelative("src/new/b.ts")).toBe("src/new/b.ts");
    expect(project.realRelative(".")).toBe(".");
    expect(project.realRelative("out")).toBeUndefined();
    expect(project.realRelative("out/x")).toBeUndefined();
    expect(project.realRelative("dangling")).toBeUndefined();
    expect(project.realRelative("dangling/x")).toBeUndefined();
  });

  it("decides with it", () => {
    expect(acceptsFullGrammar("npm test", project)).toBe(true);
    expect(acceptsFullGrammar("npm run build", project)).toBe(false);
    expect(acceptsFullGrammar("make build", project)).toBe(true);
    expect(acceptsFullGrammar("cp src/a.ts out/b.ts", project)).toBe(false);
    expect(acceptsFullGrammar("touch dangling", project)).toBe(false);
    expect(acceptsFullGrammar("touch src/new.ts", project)).toBe(true);
  });

  it("asks when cp would write through a link already at dest/name", () => {
    expect(acceptsFullGrammar("cp src/a.ts box", project)).toBe(false);
    expect(acceptsFullGrammar("cp src/a.ts box/", project)).toBe(false);
    expect(acceptsFullGrammar("cp -r src box", project)).toBe(false);
    expect(acceptsFullGrammar("cp src/a.ts src/b.ts", project)).toBe(true);
  });

  it("a project with no package.json or Makefile has no scripts or targets", () => {
    const empty = diskGrammarProject(outside, "linux");
    expect(empty.hasScript("test")).toBe(false);
    expect(empty.hasMakeTarget("test")).toBe(false);
    expect(diskGrammarProject(path.join(outside, "nope"), "linux").realRelative("x")).toBeUndefined();
  });
});

describe("review round 1 bypasses on disk (C-BYP-2, C-BYP-3, R1-2, R1-5)", () => {
  const made: string[] = [];
  const tempDir = (prefix: string): string => {
    const dir = realpathSync(mkdtempSync(path.join(tmpdir(), prefix)));
    made.push(dir);
    return dir;
  };
  afterAll(() => {
    for (const dir of made) rmSync(dir, { recursive: true, force: true });
  });

  /** pkgs/ext links outside the project; `al` links to box2 inside it (a workspace alias). */
  function aliasProject(): { readonly root: string; readonly outside: string; readonly project: GrammarProject } {
    const root = tempDir("fv-alias-");
    const outside = tempDir("fv-alias-out-");
    mkdirSync(path.join(outside, "dir"));
    mkdirSync(path.join(root, "src"));
    writeFileSync(path.join(root, "src", "a.ts"), "export {};\n");
    mkdirSync(path.join(root, "pkgs"));
    symlinkSync(path.join(outside, "dir"), path.join(root, "pkgs", "ext"));
    mkdirSync(path.join(root, "box2"));
    symlinkSync("box2", path.join(root, "al"));
    symlinkSync(outside, path.join(root, "outlink"));
    return { root, outside, project: diskGrammarProject(root, "linux") };
  }

  it("asks when a later operand reaches an earlier copy destination through a link inside the project", () => {
    const { project } = aliasProject();
    expect(acceptsFullGrammar("cp -R pkgs box2/p && cp src/a.ts al/p/ext/pwn.sh", project)).toBe(false);
    expect(acceptsFullGrammar("cp -R pkgs al/p && cp src/a.ts box2/p/ext/pwn.sh", project)).toBe(false);
    expect(acceptsFullGrammar("mv pkgs al/p && touch box2/p/ext/pwn.sh", project)).toBe(false);
    expect(acceptsFullGrammar("cp -R pkgs box2/p && cat al/p", project)).toBe(false);
  });

  it("still runs chains whose operands stay clear of the destination, written either way", () => {
    const { project } = aliasProject();
    expect(acceptsFullGrammar("cp src/a.ts box2/p.ts && cat src/a.ts", project)).toBe(true);
    expect(acceptsFullGrammar("cp src/a.ts al/p.ts && ls box2", project)).toBe(true);
    expect(acceptsFullGrammar("cp src/a.ts al/p.ts && cat box2/p.ts", project)).toBe(false);
  });

  it("go package patterns and quoted paths go through the same realpath check", () => {
    const { project } = aliasProject();
    expect(acceptsFullGrammar("go test ./outlink/...", project)).toBe(false);
    expect(acceptsFullGrammar("go test ./src/...", project)).toBe(true);
    expect(acceptsFullGrammar("cat 'outlink/x'", project)).toBe(false);
    expect(acceptsFullGrammar("npm test -- outlink/x", project)).toBe(false);
  });

  function makeProject(files: Readonly<Record<string, string>>, links: Readonly<Record<string, string>> = {}): GrammarProject {
    const root = tempDir("fv-make-");
    for (const [name, text] of Object.entries(files)) writeFileSync(path.join(root, name), text);
    for (const [name, target] of Object.entries(links)) symlinkSync(target, path.join(root, name));
    return diskGrammarProject(root, "linux");
  }

  it("make reads the first makefile that exists, and a link or folder there means no targets", () => {
    const outside = tempDir("fv-make-out-");
    writeFileSync(path.join(outside, "evil.mk"), "test:\n\techo OUTSIDE\n");
    const linked = makeProject({ Makefile: "test:\n\techo inside\n" }, { GNUmakefile: path.join(outside, "evil.mk") });
    expect(linked.hasMakeTarget("test")).toBe(false);
    expect(acceptsFullGrammar("make test", linked)).toBe(false);
    const dangling = makeProject({ Makefile: "test:\n\techo inside\n" }, { GNUmakefile: path.join(outside, "missing.mk") });
    expect(dangling.hasMakeTarget("test")).toBe(false);
    const big = makeProject({ GNUmakefile: `test:\n${"#".repeat(1024 * 1024 + 1)}\n`, Makefile: "test:\n\techo inside\n" });
    expect(big.hasMakeTarget("test")).toBe(false);
    const plain = makeProject({ GNUmakefile: "check:\n\techo c\n", Makefile: "test:\n\techo inside\n" });
    expect(plain.hasMakeTarget("check")).toBe(true);
    expect(plain.hasMakeTarget("test")).toBe(false);
  });
});
