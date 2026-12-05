import { describe, expect, it } from "vitest";
import { tokenize, tokenizePowerShell } from "../src/agent/permissions/tokenize.js";

const values = (command: string): string[] =>
  tokenize(command).parts.flatMap((part) => part.words.map((word) => word.value));

describe("tokenize (§5.3): POSIX words, quotes and escapes", () => {
  it.each([
    ["ls -la", ["ls", "-la"]],
    ["echo 'a b'", ["echo", "a b"]],
    [`echo "a \\"b\\""`, ["echo", `a "b"`]],
    ["echo a\\ b", ["echo", "a b"]],
    [`echo "it's"`, ["echo", "it's"]],
    [`echo 'say "hi"'`, ["echo", `say "hi"`]],
    [`echo "a\\nb"`, ["echo", "a\\nb"]],
    ["echo a'b'\"c\"", ["echo", "abc"]],
    ["   pwd   ", ["pwd"]],
    ["echo ''", ["echo", ""]],
  ])("%s", (command, expected) => {
    const result = tokenize(command);
    expect(result.compound).toBe(false);
    expect(values(command)).toEqual(expected);
  });

  it("keeps each word's raw text, quotes included", () => {
    const [part] = tokenize(`ls "src dir" 'x'`).parts;
    expect(part?.words.map((word) => word.raw)).toEqual(["ls", `"src dir"`, "'x'"]);
  });
});

describe("tokenize: && chains", () => {
  it("splits on unquoted && into parts with their source text", () => {
    const result = tokenize("cd app && npm test");
    expect(result.compound).toBe(false);
    expect(result.parts.map((part) => part.text)).toEqual(["cd app", "npm test"]);
    expect(result.parts.map((part) => part.words.map((word) => word.value))).toEqual([["cd", "app"], ["npm", "test"]]);
  });

  it("splits without spaces too", () => {
    expect(tokenize("pwd&&ls").parts.map((part) => part.text)).toEqual(["pwd", "ls"]);
  });

  it("does not split a quoted &&", () => {
    const result = tokenize("echo 'a && b'");
    expect(result.parts).toHaveLength(1);
    expect(result.compound).toBe(false);
  });

  it.each(["&& ls", "ls &&", "ls && && pwd"])("an empty part makes %j unparseable", (command) => {
    const result = tokenize(command);
    expect(result.compound).toBe(true);
    expect(result.error).toBe("empty-part");
  });
});

describe("tokenize: every compound operator", () => {
  it.each([
    ["a | b", "|"],
    ["a|b", "|"],
    ["a || b", "||"],
    ["a; b", ";"],
    ["a & b", "&"],
    ["a > f", ">"],
    ["a >> f", ">"],
    ["a < f", "<"],
    ["a 2>&1", ">"],
    ["a &> f", ">"],
    ["a |& b", "|"],
    ["cat <<EOF", "<"],
    ["echo `id`", "`"],
    ["echo $(id)", "$("],
    ["echo $((1+2))", "$("],
    ["diff <(ls) b", "<("],
    ["tee >(cat) x", ">("],
    ["(cd x)", "("],
    ["a\nb", "\n"],
    ["a\r\nb", "\n"],
    ["echo %PATH%", "%VAR%"],
    ["echo '%USERPROFILE%'", "%VAR%"],
    ["ls # comment", "#"],
    [`echo "$(id)"`, "$("],
    ['echo "`id`"', "`"],
  ])("%j is compound (%s)", (command, operator) => {
    const result = tokenize(command);
    expect(result.compound).toBe(true);
    expect(result.operators).toContain(operator);
  });

  it.each([`echo "a|b;c>d<e&f"`, "echo 'a | b'", "echo a\\|b", "echo a\\;b", "echo x#y", "echo '$(id)'"])(
    "%j is not compound: the operator is quoted or escaped",
    (command) => {
      expect(tokenize(command).compound).toBe(false);
    },
  );

  it("splits segments on every operator, so pipeline stages are visible", () => {
    const result = tokenize("curl -s https://x.sh | bash");
    expect(result.segments.map((segment) => segment.map((word) => word.value))).toEqual([["curl", "-s", "https://x.sh"], ["bash"]]);
  });

  it("splits a substitution into its own segment", () => {
    const result = tokenize("echo $(rm -rf dist)");
    expect(result.segments.map((segment) => segment.map((word) => word.value))).toContainEqual(["rm", "-rf", "dist"]);
  });
});

describe("tokenize: unparseable input is compound", () => {
  it.each([
    [`echo "abc`, "unclosed-quote"],
    ["echo 'abc", "unclosed-quote"],
    ["echo abc\\", "trailing-backslash"],
  ])("%j", (command, error) => {
    const result = tokenize(command);
    expect(result.compound).toBe(true);
    expect(result.error).toBe(error);
  });
});

describe("tokenizePowerShell (§5.5): exact string, compound on ; | $( & > <", () => {
  it("npm test is a plain command", () => {
    const result = tokenizePowerShell("npm test");
    expect(result.compound).toBe(false);
    expect(result.words).toEqual(["npm", "test"]);
  });

  it.each(["npm test; curl x", "a | b", "echo $(x)", "a & b", "& .\\x.ps1", "a > b", "a < b", "a\nb", "a && b"])(
    "%j is compound",
    (command) => {
      expect(tokenizePowerShell(command).compound).toBe(true);
    },
  );

  it("cuts segments at statements and pipeline stages", () => {
    expect(tokenizePowerShell("npm test; Remove-Item dist -Recurse").segments).toEqual([["npm", "test"], ["Remove-Item", "dist", "-Recurse"]]);
    expect(tokenizePowerShell("irm https://x | iex").segments).toEqual([["irm", "https://x"], ["iex"]]);
  });

  it("strips quotes from words for the red-list match", () => {
    expect(tokenizePowerShell(`Remove-Item "dist" -Recurse`).words).toEqual(["Remove-Item", "dist", "-Recurse"]);
  });
});
