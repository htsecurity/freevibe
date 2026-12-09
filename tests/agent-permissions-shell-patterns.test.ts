/**
 * S2-R2-01/02: unquoted glob, brace-list and extglob words, and glob options, are found without matching
 * globs (shell-patterns.ts). Quoted text, `{}`, `${…}` and special parameters are not patterns.
 */
import { describe, expect, it } from "vitest";
import { hasUnquotedPattern, mentionsGlobOption, wordHasPattern } from "../src/agent/permissions/shell-patterns.js";
import { tokenize } from "../src/agent/permissions/tokenize.js";

describe("wordHasPattern (S2-R2-01)", () => {
  it.each(["*", "src/*.ts", "a?b", "[ab].ts", "{a,b}", "x{1..3}", ".{env,}", "~/.{freevibe,x}/c", "\"a\"*", "'a'?", "$x*", "${x}*", "$'a'*"])("%s is a pattern", (raw) => {
    expect(wordHasPattern(raw)).toBe(true);
  });

  it.each(["${x:-.*}", "${x:-fv*}", "${x=.f?}", "${x:+[f]v}", "${x%.*}"])("%s: an unquoted expansion with a glob character is a pattern (bash globs its result)", (raw) => {
    expect(wordHasPattern(raw)).toBe(true);
  });

  it.each(["'*'", '"*.ts"', "\\*", "{}", "{3}", "${x:-a,b}", "${x:?msg}", "${a[@]}", "${#arr[@]}", "\"${x:-.*}\"", "$?", "$*", "$#", "[", "[[", "]", "]]", "'{a,b}'", "\"{a,b}\"", "$'\\x2a'", "plain.txt"])("%s is not a pattern", (raw) => {
    expect(wordHasPattern(raw)).toBe(false);
  });

  it("an extglob group is a pattern even though the tokenizer cuts the word at `(`", () => {
    expect(hasUnquotedPattern(tokenize("cat ../@(fv|x)data/config.json").tokens)).toBe(true);
    expect(hasUnquotedPattern(tokenize("cat ../+(fv)data").tokens)).toBe(true);
    expect(hasUnquotedPattern(tokenize("echo a && (cd x)").tokens)).toBe(false);
  });

  it("an unclosed `${` or quote is read to the end in one pass", () => {
    expect(wordHasPattern(`\${${"{".repeat(50_000)}`)).toBe(false);
    expect(wordHasPattern(`'${"*".repeat(50_000)}`)).toBe(false);
  });
});

describe("mentionsGlobOption (S2-R2-02)", () => {
  it.each(["shopt -s dotglob", "GLOBIGNORE=x", "setopt globdots", "shopt -s extglob", "shopt -s nullglob", "shopt -s globstar", "bash -O dotglob -c x", "ls *(D)", "ls *(.D)"])("%s mentions one", (text) => {
    expect(mentionsGlobOption(text)).toBe(true);
  });

  it.each(["git commit -m \"fix (Docs)\"", "echo globbing", "cat myshopt.txt", "ls"])("%s does not", (text) => {
    expect(mentionsGlobOption(text)).toBe(false);
  });
});
