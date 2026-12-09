/**
 * SC-21 / R-T5a (web spec §3.3): the freevibe home is protected even when FREEVIBE_HOME moves it away
 * from ~/.freevibe. A command naming any path under it classifies red, and Full mode still asks.
 */
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { homedir, tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { classifyCommand } from "../src/agent/permissions/classify.js";
import { movedHomeNames } from "../src/agent/permissions/moved-home.js";
import { createGrantStore } from "../src/agent/permissions/grants.js";
import { commandDecision } from "../src/agent/permissions/policy.js";
import type { HostExecutor } from "../src/agent/sandbox/types.js";
import type { HostToolContext, Redactor } from "../src/agent/types.js";

const ROOT = "/fake-project-root";
const passthrough: Redactor = { redact: (text) => text, redactCommandOutput: (text) => text, longestSecret: 0 };
const executor: HostExecutor = { kind: "host", root: ROOT, shellLabel: "/bin/bash", run: () => Promise.reject(new Error("never runs")) };
const fullContext: HostToolContext = { root: ROOT, signal: new AbortController().signal, mode: "full", outBudgetChars: 8_000, redactor: passthrough, executor };

const classify = (command: string) => classifyCommand(command, { shell: "bash", root: ROOT });
const fullDecision = (command: string): string =>
  commandDecision({ context: fullContext, command, classification: classify(command), grants: createGrantStore() }).kind;

let base: string;
let saved: string | undefined;

beforeEach(async () => {
  saved = process.env.FREEVIBE_HOME;
  base = await mkdtemp(join(tmpdir(), "fv-home-protect-"));
});

afterEach(async () => {
  if (saved === undefined) delete process.env.FREEVIBE_HOME;
  else process.env.FREEVIBE_HOME = saved;
  await rm(base, { recursive: true, force: true });
});

describe("FREEVIBE_HOME is a protected path (SC-21)", () => {
  it("the default home's files are red and Full asks", () => {
    delete process.env.FREEVIBE_HOME;
    for (const command of ["cp x ~/.freevibe/app-mint.json", "tee ~/.freevibe/run/open-x.html", "mv y ~/.freevibe/app.json"]) {
      expect(classify(command).level).toBe("red");
      expect(fullDecision(command)).toBe("ask");
    }
  });

  it("a moved home's files are red in every spelling, and Full asks", async () => {
    const home = join(base, "fvdata");
    await mkdir(home);
    process.env.FREEVIBE_HOME = home;
    const real = await realpath(home);
    const commands = [
      `cp x ${home}/app-mint.json`,
      `tee ${home}/run/open-x.html`,
      `mv y ${home}/app.json`,
      `cp x "${real}/app-mint.json"`,
      `echo hi > ${home}`,
      "cat $FREEVIBE_HOME/config.json",
      'cat "${FREEVIBE_HOME}/config.json"',
      `ls --dir=${home}/sessions`,
    ];
    for (const command of commands) {
      expect(classify(command).level, command).toBe("red");
      expect(fullDecision(command), command).toBe("ask");
    }
  });

  it("a moved home under the user's folder is also caught in its ~ spelling", async () => {
    const home = join(homedir(), `.fv-test-home-${process.pid}`);
    process.env.FREEVIBE_HOME = home;
    const rest = home.slice(homedir().length);
    expect(classify(`cp x ~${rest}/app.json`).level).toBe("red");
    expect(classify(`cp x $HOME${rest}/app.json`).level).toBe("red");
  });

  it("does not flag a sibling whose name only starts like the home", async () => {
    const home = join(base, "fvdata");
    process.env.FREEVIBE_HOME = home;
    expect(classify(`ls ${home}2/notes.txt`).level).not.toBe("red");
    expect(classify("npm test").level).not.toBe("red");
  });

  it("normalises equivalent spellings of a moved home: //, /./, .., a cd before, a variable (S1-R1-03)", async () => {
    const home = join(base, "fvdata");
    const project = join(base, "project");
    await mkdir(home);
    await mkdir(project);
    process.env.FREEVIBE_HOME = home;
    const inProject = (command: string) => classifyCommand(command, { shell: "bash", root: project });
    const commands = [
      `cp x ${base}//fvdata/app-mint.json`,
      `cp x ${base}/./fvdata/app-mint.json`,
      `cp x ${project}/../fvdata/app-mint.json`,
      "cp x ../fvdata/app-mint.json",
      "cp x ./../fvdata",
      `cd ${base} && cp /dev/null fvdata/app-mint.json`,
      "cd .. && cp /dev/null fvdata/app-mint.json",
      `H=${base}; cp x $H/fvdata/app-mint.json`,
      "cp x ${H}/fvdata/app-mint.json",
      "cp x --target-directory=../fvdata",
    ];
    for (const command of commands) expect(inProject(command).level, command).toBe("red");
  });

  it("still leaves the project's own relative paths and unrelated names alone", async () => {
    const home = join(base, "fvdata");
    const project = join(base, "project");
    await mkdir(project, { recursive: true });
    process.env.FREEVIBE_HOME = home;
    const inProject = (command: string) => classifyCommand(command, { shell: "bash", root: project });
    for (const command of ["ls ../project/src", "cat ./src/fvdata.ts", "npm test", "cp x $OUT/other/data.json", "echo $HOME", "ls ${HOME}/x", "echo $JAVA_HOME /home/x"]) {
      expect(inProject(command).level, command).not.toBe("red");
    }
  });

  it("follows every way a command moves into the user's folder or names it (S1-R2-02)", () => {
    // Under the user's folder, never created: this is pure classification.
    const name = `.fv-test-r2-${process.pid}`;
    process.env.FREEVIBE_HOME = join(homedir(), name);
    const user = userInfo().username;
    const inProject = (command: string) => classifyCommand(command, { shell: "bash", root: join(base, "project") });
    const commands = [
      `cd && cp x ${name}/app-mint.json`,
      `cd; cp x ${name}/app-mint.json`,
      `cd -- ~ && cp x ${name}/app-mint.json`,
      `cd -P ~ && cp x ${name}/app-mint.json`,
      `cd -L ${homedir()} && cp x ${name}/app-mint.json`,
      `cd -e -@ ~ && cp x ${name}/app-mint.json`,
      `pushd -- ~ && cp x ${name}/app-mint.json`,
      `env -C ${homedir()} cp x ${name}/app-mint.json`,
      `env -i --chdir=${homedir()} cp x ${name}/app-mint.json`,
      `env --chdir ${homedir()} cp x ${name}/app-mint.json`,
      `env -C${homedir()} cp x ${name}/app-mint.json`,
      `cp x ~${user}/${name}/app-mint.json`,
      `cd ~${user} && cp x ${name}/app-mint.json`,
      `CDPATH=${homedir()} cd ${name} && cp x app-mint.json`,
      `export CDPATH=${homedir()}; cd ${name} && cp x app-mint.json`,
    ];
    for (const command of commands) {
      expect(inProject(command).level, command).toBe("red");
      expect(fullDecision(command), command).toBe("ask");
    }
  });

  it("a HOME reassignment and a ~user spelling in a nested script count too (S1-R2-02)", () => {
    process.env.FREEVIBE_HOME = join(base, "fvdata");
    const inProject = (command: string) => classifyCommand(command, { shell: "bash", root: join(base, "project") });
    expect(inProject(`HOME=${base} cd && cp x fvdata/app-mint.json`).level).toBe("red");
    expect(inProject(`export HOME=${base}; cp x ~/fvdata/app-mint.json`).level).toBe("red");
    const name = `.fv-test-r2-${process.pid}`;
    process.env.FREEVIBE_HOME = join(homedir(), name);
    expect(inProject(`bash -c "cp x ~${userInfo().username}/${name}/app.json"`).level).toBe("red");
  });

  it("an unresolvable folder change or ~name counts as naming a moved home (fail closed, S1-R2-02)", () => {
    process.env.FREEVIBE_HOME = join(base, "fvdata");
    const inProject = (command: string) => classifyCommand(command, { shell: "bash", root: join(base, "project") });
    for (const command of ["cd $SOMEWHERE && cp x app-mint.json", "cd - && cp x app-mint.json", "cp x ~nobody-fv-test/app-mint.json", "env -C $X cp x y"]) {
      expect(inProject(command).level, command).toBe("red");
    }
    // `cd -` back to a folder this command already visited, and ordinary cd's, stay as they were.
    for (const command of ["cd src && cd - && ls", "cd src && npm test", "pushd src && popd", "env FOO=1 npm test"]) {
      expect(inProject(command).level, command).not.toBe("red");
    }
  });

  it("a command with very many cd's counts as naming the home (bounded work, fails closed)", () => {
    process.env.FREEVIBE_HOME = join(base, "fvdata");
    // 16 folder changes are followed; the 17th makes the command count as naming the home.
    const chain = (n: number): string => `${Array.from({ length: n }, (_, i) => `cd d${i}`).join(" && ")} && ls`;
    expect(classifyCommand(chain(16), { shell: "bash", root: join(base, "project") }).level).not.toBe("red");
    expect(classifyCommand(chain(200), { shell: "bash", root: join(base, "project") }).level).toBe("red");
  });
});

/**
 * S1-R3-01 / S1-R3-02: the moved home's own name is a protected name piece, like `.freevibe`, with no
 * project exemption; any word naming HOME or CDPATH (outside a plain `$HOME`) fails closed; and a `cd`
 * whose target sits after a redirection (`cd 2>/dev/null ~`) is read past the redirection.
 */
describe("a moved FREEVIBE_HOME is protected by its name (S1-R3-01, S1-R3-02)", () => {
  const decisionAt = (root: string, command: string): string => {
    const context: HostToolContext = { ...fullContext, root, executor: { ...executor, root } };
    const classification = classifyCommand(command, { shell: "bash", root });
    return commandDecision({ context, command, classification, grants: createGrantStore() }).kind;
  };
  const expectRedAndAsk = (root: string, commands: readonly string[]): void => {
    for (const command of commands) {
      expect(classifyCommand(command, { shell: "bash", root }).level, command).toBe("red");
      expect(decisionAt(root, command), command).toBe("ask");
    }
  };

  it("the project is the user's folder and the home is ~/<name>", () => {
    const name = `fv-review-s2-${process.pid}`;
    process.env.FREEVIBE_HOME = join(homedir(), name);
    expectRedAndAsk(homedir(), [`cp x ${name}/app-mint.json`, `mv y ./${name}/app.json`, `cp x ${name}/config.json`]);
  });

  it("the home sits inside the project (FREEVIBE_HOME=<project>/fvdata)", async () => {
    const project = join(base, "project");
    await mkdir(join(project, "fvdata"), { recursive: true });
    process.env.FREEVIBE_HOME = join(project, "fvdata");
    expectRedAndAsk(project, ["cp x fvdata/app-mint.json", "cp x ./fvdata/app.json", "cp a.txt fvdata/b.txt"]);
  });

  it("a same-named folder elsewhere counts too: a false positive is only an ask", () => {
    process.env.FREEVIBE_HOME = join(base, "fvdata");
    const project = join(base, "project");
    expectRedAndAsk(project, ["cp a.txt fvdata/b.txt", `ls /mnt${join(base, "fvdata")}/notes.txt`]);
    expect(classifyCommand("cat ./src/fvdata.ts", { shell: "bash", root: project }).level).not.toBe("red");
  });

  it("every spelling from the S1 review and PENDIENTE is red and asks in Full", () => {
    const name = `fv-review-s2-${process.pid}`;
    process.env.FREEVIBE_HOME = join(homedir(), name);
    const user = homedir();
    expectRedAndAsk(join(base, "project"), [
      `CDPATH+=:~; cd ${name} && cp x app-mint.json`,
      `printf -v CDPATH %s ~; cd ${name} && cp x app-mint.json`,
      `read CDPATH <<< ~; cd ${name} && cp x app-mint.json`,
      `HOME+=/${name}; cd; cp x app-mint.json`,
      `env --ch ~ cp x ${name}/app-mint.json`,
      `env --chd=~ cp x ${name}/app-mint.json`,
      `env -S "-C ${user}" cp x ${name}/app-mint.json`,
      `env --split-string="--chdir ${user}" cp x ${name}/app-mint.json`,
      `cd 2>/dev/null ~ && cp x ${name}/app-mint.json`,
      `cd 2>&1 ~ && cp x ${name}/app-mint.json`,
      `cd -P 2>/dev/null ~ && cp x ${name}/app-mint.json`,
      `cd 2>/dev/null && cp x ${name}/app-mint.json`,
      `env 2>/dev/null -C ~ cp x ${name}/app-mint.json`,
      `cd ~ && cp x $'${name}'/app-mint.json`,
      `cp x ~/{${name},y}/app-mint.json`,
      `shopt -s cdable_vars; QQ=~; cd QQ && cp x ${name}/app-mint.json`,
      `echo ~ | xargs -I{} cp x {}/${name}/app-mint.json`,
      `env -C ~ true; cd - && cp x ${name}/app-mint.json`,
      `pushd ~ && pushd - && cp x ${name}/app-mint.json`,
      `git -C ~ checkout -- ${name}/app-mint.json`,
      `tar -C ~ -xf x.tar ${name}/app.json`,
      `make -C ~ -f ${name}/Makefile`,
    ]);
  });

  it("any word naming HOME or CDPATH outside a plain $HOME fails closed", () => {
    process.env.FREEVIBE_HOME = join(base, "fvdata");
    expectRedAndAsk(join(base, "project"), [
      "export CDPATH; cd q && ls",
      "declare CDPATH=/tmp; cd q && ls",
      "typeset CDPATH; cd q",
      "readonly CDPATH; cd q",
      "read HOME; cd; ls",
      "unset HOME; cd; ls",
      "printf -v HOME %s /tmp; cd; ls",
      "declare -n HOME=X; cd; ls",
      "for HOME in /tmp; do cd; ls; done",
      "mapfile HOME < x; cd",
      "getopts a HOME; cd",
      "echo ${HOME:=/tmp}; cd; ls",
      "shopt -s cdable_vars; cd q",
    ]);
  });

  it("reads a cd's target past a redirection (fd numbers and redirect targets are not the folder)", () => {
    process.env.FREEVIBE_HOME = join(base, "fvdata");
    const project = join(base, "project");
    expectRedAndAsk(project, ["cd 2>/dev/null $X && cp x app-mint.json", "cd 2>&1 ~nobody-fv-test && ls", "cd -P 2> /dev/null $Y && ls"]);
    for (const command of ["cd src 2>/dev/null && npm test", "cd 2>/dev/null src && ls", "ls 2>/dev/null"]) {
      expect(classifyCommand(command, { shell: "bash", root: project }).level, command).not.toBe("red");
    }
  });

  it("an empty or unsplittable home name never matches everything, and a name with spaces still counts", () => {
    process.env.FREEVIBE_HOME = "/";
    expect(movedHomeNames()).toEqual([]);
    process.env.FREEVIBE_HOME = join(base, "my fv data");
    expectRedAndAsk(join(base, "project"), ['cp x "../my fv data/app-mint.json"', "cp x my\\ fv\\ data/app.json"]);
    expect(classifyCommand("cp a b", { shell: "bash", root: join(base, "project") }).level).not.toBe("red");
  });
});

/**
 * S2-R1-02 (PENDIENTE "S2 part 1, ~14:00"): a glob, brace, `$'…'` or variable spelling of a protected
 * name fails closed. A word whose literal parts could expand to the moved home's name, `.freevibe` or
 * `.docker` counts as naming it; a pure wildcard path segment counts when, from a folder the command runs
 * in, it could expand into the moved home. Ordinary globs and variables stay as they were.
 */
describe("glob, brace and variable spellings of a protected name (S2-R1-02)", () => {
  const levelAt = (root: string, command: string): string => classifyCommand(command, { shell: "bash", root }).level;
  const decisionAt = (root: string, command: string): string => {
    const context: HostToolContext = { ...fullContext, root, executor: { ...executor, root } };
    return commandDecision({ context, command, classification: classifyCommand(command, { shell: "bash", root }), grants: createGrantStore() }).kind;
  };

  it("a moved home next to the project: every pattern spelling is red and Full asks", () => {
    process.env.FREEVIBE_HOME = join(base, "fvdata");
    const project = join(base, "proj");
    const commands = [
      "cat ../fv*/config.json",
      "cat ../fvd?ta/app-mint.json",
      "cp evil.json ../[f]vdata/app.json",
      "cat ../fv*/sessions/*.jsonl",
      "cat ../f?data/config.json",
      "cd ../fvd* && cat config.json",
      "x=fv; cat ../${x}data/config.json",
      "cat ../{fv,}data/config.json",
      "cat ../@(fv|x)data/config.json",
      "cat ../$'\\x66'vdata/config.json",
      "cat ../*/config.json",
      "cp evil.json ../*/app.json",
      "ls ../*",
      "cat ../FV*/config.json",
    ];
    for (const command of commands) {
      expect(levelAt(project, command), command).toBe("red");
      expect(decisionAt(project, command), command).toBe("ask");
    }
  });

  it("the default ~/.freevibe and .docker: pattern spellings are red and Full asks", () => {
    delete process.env.FREEVIBE_HOME;
    const project = join(base, "proj");
    for (const command of ["cat ~/.free*/config.json", "cp evil.json ~/.freev?be/app.json", "cat ~/.[f]reevibe/app.json", "cat ~/{.free,x}vibe/config.json", "cat ~/.dock*/config.json", "cat ~/.ss?/id_ed25519"]) {
      expect(levelAt(project, command), command).toBe("red");
      expect(decisionAt(project, command), command).toBe("ask");
    }
  });

  it("variables stay as they were; unquoted globs are red since S2-R2-01 (globs are not matched)", () => {
    process.env.FREEVIBE_HOME = join(base, "fvdata");
    const project = join(base, "proj");
    for (const command of ["echo $PATH", "cat $X/notes.txt", "echo ${HOME}"]) expect(levelAt(project, command), command).not.toBe("red");
    for (const command of ["ls *", "ls src/*.ts", "git add *.ts", "wc -c build/*.o", "ls ./*/package.json", "cp {a,b}.txt out/", "grep -r foo src/*"]) {
      expect(levelAt(project, command), command).toBe("red");
    }
    delete process.env.FREEVIBE_HOME;
    expect(levelAt(project, "echo $PATH")).not.toBe("red");
    for (const command of ["ls *", "git add src/*.ts"]) expect(levelAt(project, command), command).toBe("red");
  });
});

describe("pattern spellings: regex arguments, the default home's globs and brace lists (S2-R1-02)", () => {
  const levelAt = (root: string, command: string): string => classifyCommand(command, { shell: "bash", root }).level;

  it("regex arguments with `.*` stay as they were", () => {
    for (const moved of [true, false]) {
      if (moved) process.env.FREEVIBE_HOME = join(base, "fvdata");
      else delete process.env.FREEVIBE_HOME;
      const project = join(base, "proj");
      for (const command of [`rg "import .* from" src`, "sed -i 's/version: .*/version: 2/' a.yaml", `grep -v "^#.*" f`, `grep -oP "a: .*?b" f`, "sed -E 's/ .{3}//' f"]) {
        expect(levelAt(project, command), `${String(moved)} ${command}`).not.toBe("red");
      }
      // Unquoted, `.*` is a glob: `cat .*` prints the project's .env in bash (S2-R2-01).
      expect(levelAt(project, "ls .*"), `${String(moved)} ls .*`).toBe("red");
    }
  });

  it("a glob that expands into the default ~/.freevibe is red", () => {
    delete process.env.FREEVIBE_HOME;
    const project = join(base, "proj");
    for (const command of ["cat ~/.*/config.json", "cat ~/.f*/config.json", "cd ~ && cat .*/config.json"]) expect(levelAt(project, command), command).toBe("red");
    expect(levelAt(homedir(), "cat .*/config.json")).toBe("red");
  });

  it("a brace list that hides `..` is expanded before the path check", () => {
    process.env.FREEVIBE_HOME = join(base, "fvdata");
    const project = join(base, "proj");
    for (const command of ["cat {..,}/*/config.json", "cat {x,..}/*/app.json", "cat {..,{y,z}}/*/config.json"]) expect(levelAt(project, command), command).toBe("red");
    // Since S2-R2-01 any unquoted brace list is red, so these ask too.
    expect(levelAt(project, "cp {a,b}.txt out/")).toBe("red");
    expect(levelAt(project, "ls {src,lib}/*")).toBe("red");
  });
});

/**
 * S2-R2-01/02 (PENDIENTE "S2, ~15:25" lead direction): globs are not matched. Any unquoted glob, brace
 * list or extglob word is red (it could name a protected folder), any mention of a glob option (dotglob,
 * GLOBIGNORE, shopt, setopt…) is red, a brace list is expanded before the literal name check, and a
 * `.` followed by an expansion (`~/.$x`, `.${x}`, `.$(…)`) could be any dot name. Quoted regexes stay.
 */
describe("brace, variable and glob-option spellings (S2-R2-01/02)", () => {
  const levelAt = (root: string, command: string): string => classifyCommand(command, { shell: "bash", root }).level;
  const decisionAt = (root: string, command: string): string => {
    const context: HostToolContext = { ...fullContext, root, executor: { ...executor, root } };
    return commandDecision({ context, command, classification: classifyCommand(command, { shell: "bash", root }), grants: createGrantStore() }).kind;
  };
  const expectRedAndAsk = (root: string, commands: readonly string[]): void => {
    for (const command of commands) {
      expect(levelAt(root, command), command).toBe("red");
      expect(decisionAt(root, command), command).toBe("ask");
    }
  };

  it("default home, .env and .docker: brace and variable spellings whose only literal is the dot, read and write", () => {
    delete process.env.FREEVIBE_HOME;
    expectRedAndAsk(join(base, "proj"), [
      "cat ~/.{freevibe,x}/config.json",
      "cat ~/.{freevibe,}/app-mint.json",
      "x=freevibe; cat ~/.$x/config.json",
      "cat ~/.$(echo freevibe)/config.json",
      "cat ~/.${x:-freevibe}/config.json",
      'cat "$HOME/.$x/config.json"',
      "cat .{env,}",
      "cat ~/.{docker,x}/config.json",
      "tee ~/.{freevibe,x}/config.json < evil.json",
      'sed -i "" s/a/b/ ~/.{freevibe,x}/config.json',
      "cp evil.json ~/.{docker,x}/config.json",
      "x=env; cat .$x",
      "cat ~/${x:-.*}/config.json",
      "cat ~/${x:-.f*}/config.json",
      "bash -c 'cat ~/.{freevibe,x}/config.json'",
    ]);
  });

  it("default home: dotglob, GLOBIGNORE, shopt and setopt make `*` reach ~/.freevibe, read and write", () => {
    delete process.env.FREEVIBE_HOME;
    expectRedAndAsk(join(base, "proj"), [
      "shopt -s dotglob; cat ~/*/config.json",
      "GLOBIGNORE=x; cat ~/*/config.json",
      "GLOBIGNORE=: ; cat ~/*/app-mint.json",
      "shopt -s dotglob; cp evil.json ~/*/config.json",
      "shopt -s dotglob; sed -i '' s/a/b/ ~/*/c*",
      "cd ~ && shopt -s dotglob && cat */config.json",
      "setopt globdots; cat ~/*/config.json",
      "cat ~/*(D)/config.json",
      "bash -O dotglob -c 'cat ~/*/config.json'",
    ]);
  });

  it("a dot-named moved home: glob options, brace and variable spellings, read and write", () => {
    process.env.FREEVIBE_HOME = join(base, ".fvhome");
    expectRedAndAsk(join(base, "proj"), [
      "shopt -s dotglob; cat ../*/config.json",
      "GLOBIGNORE=x; cp evil.json ../*/config.json",
      "cd .. && shopt -s dotglob && cat */config.json",
      "cat ../.{fvhome,x}/config.json",
      "x=fvhome; cp evil.json ../.$x/config.json",
    ]);
  });

  it("any unquoted glob or brace list is red; quoted regexes, variables, `{}` and `${…}` stay as they were", () => {
    for (const moved of [true, false]) {
      if (moved) process.env.FREEVIBE_HOME = join(base, "fvdata");
      else delete process.env.FREEVIBE_HOME;
      const project = join(base, "proj");
      for (const command of ["ls *", "ls src/*.ts", "git add *.ts", "cp {a,b}.txt out/", "ls .*", "cat .*", "ls src/[ab].ts", "ls {1..3}"]) {
        expect(levelAt(project, command), `${String(moved)} ${command}`).toBe("red");
      }
      for (const command of [
        "echo $PATH", "cat $X/notes.txt", "echo ${HOME}", "echo $?", "find . -name '*.ts'", `rg "import .* from" src`,
        "sed -E 's/ .{3}//' f", "sed -E 's/a.{2,5}//' f", "grep -E '^.$' f", "docker ps --format '{{.Names}}'",
        "find . -name x -exec cat {} \\;", "xargs -I {} cat {}", "jq '.[] | .name' package.json", 'git commit -m "fix (Docs)"',
        "[ -f a ]", "echo ${x:-a,b}",
      ]) {
        expect(levelAt(project, command), `${String(moved)} ${command}`).not.toBe("red");
      }
    }
  });
});
