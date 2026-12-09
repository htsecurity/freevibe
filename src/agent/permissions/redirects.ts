/**
 * Simple commands as the shell runs them, for checks that follow a command's arguments (moved-home.ts).
 * The tokenizer's segments cut at every operator, redirections included, so `cd 2>/dev/null ~` gives
 * the segment `[cd, 2]` and the real target lands in the next one. Here a redirection does not end
 * the command: the file-descriptor number written right before it (`2>`) and its target word are
 * dropped, and the command goes on. Every other operator ends the command.
 */
import type { Operator, Token, WordToken } from "./tokenize.js";

const REDIRECTS: ReadonlySet<Operator> = new Set([">", "<"]);
/** Operators that continue a redirection right after `>`/`<` (`>&1`, `>|file`, `<<<`). */
const REDIRECT_TAILS: ReadonlySet<Operator> = new Set([">", "<", "&", "|"]);
const FD_NUMBER = /^\d+$/u;

/**
 * The words of each simple command, without redirections. Linear in the token count: the arrays are
 * local to this call and returned read-only.
 */
export function commandsWithoutRedirects(tokens: readonly Token[]): readonly (readonly string[])[] {
  const commands: (readonly string[])[] = [];
  let current: WordToken[] = [];
  let target = false;
  let afterRedirect = false;
  const close = (): void => {
    if (current.length > 0) commands.push(current.map((word) => word.value));
    current = [];
  };
  for (const token of tokens) {
    if (token.kind === "word") {
      if (!target) current.push(token);
      target = false;
      afterRedirect = false;
    } else if (afterRedirect && REDIRECT_TAILS.has(token.op)) {
      continue;
    } else if (REDIRECTS.has(token.op)) {
      const last = current[current.length - 1];
      if (last !== undefined && last.end === token.start && FD_NUMBER.test(last.value)) current.pop();
      target = true;
      afterRedirect = true;
    } else {
      close();
      target = false;
      afterRedirect = false;
    }
  }
  close();
  return commands;
}
