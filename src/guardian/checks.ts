import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import type { Rule } from "./protocol.js";

// Fixed program, no shell. stdin contains source data, never a path or code to execute.
// Node versions predating stripTypeScriptTypes report partial coverage rather than a false pass.
const TS_PARSER = [
  'const parse = require("node:module").stripTypeScriptTypes;',
  'if (!parse) process.exit(2);',
  'const text = require("node:fs").readFileSync(0, "utf8");',
  'try { parse(text, { mode: "transform" }); }',
  'catch (e) { process.exit(e.code === "ERR_INVALID_TYPESCRIPT_SYNTAX" ? 1 : 2); }',
].join("\n");

interface Parsed { valid: boolean; line?: number }
function parseSource(source: string, typescript: boolean, commonJs: boolean): Promise<Parsed | undefined> {
  const args = typescript ? ["--no-warnings", "-e", TS_PARSER] : ["--check", commonJs ? "--input-type=commonjs" : "--input-type=module"];
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, {
      cwd: tmpdir(), env: {}, stdio: ["pipe", "ignore", "pipe"], timeout: 3000, windowsHide: true,
    });
    let syntax = false;
    let line: number | undefined;
    child.stderr.on("data", (chunk: Buffer) => {
      const text = chunk.toString();
      if (text.includes("SyntaxError")) syntax = true;
      const n = /^\[stdin\]:(\d+)/u.exec(text)?.[1];
      if (n) line = Number(n);
    });
    child.once("error", () => resolve(undefined));
    child.once("close", (code) => {
      if (code === 0) resolve({ valid: true });
      else if (code === 1 && (typescript || syntax)) resolve({ valid: false, line });
      else resolve(undefined);
    });
    child.stdin.on("error", () => undefined);
    child.stdin.end(source);
  });
}

export async function syntaxCheck(path: string, before: string | undefined, after: string, flag: (rule: Rule, line?: number) => void): Promise<boolean> {
  const ts = /\.[cm]?ts$/iu.test(path);
  const cjs = path.endsWith(".cjs");
  const parsed = await parseSource(after, ts, cjs);
  if (!parsed) return false;
  if (!parsed.valid) {
    const old = before === undefined ? { valid: true } : await parseSource(before, ts, cjs);
    if (!old) return false;
    if (old.valid) flag(ts ? "invalid-ts" : "invalid-js", parsed.line);
  }
  return true;
}
