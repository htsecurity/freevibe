import { readdir } from "node:fs/promises";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { joinSafe, trustAsSafeText, ui, uiFormat } from "../src/lib/safe-text.js";
import { getLang, setLang } from "../src/lib/lang.js";
import { BrandChecker, loadProgram, type Finding } from "./helpers/brand-check.js";

const REPO = fileURLToPath(new URL("..", import.meta.url));
const SRC = join(REPO, "src");
const TS_EXT = /\.(?:[cm]?ts|tsx)$/;
const PROGRAM_TIMEOUT_MS = 60_000;
/** The only files allowed to mint SafeText without sanitizing (spec §7.10). */
const MINTERS = new Set(["src/lib/safe-text.ts", "src/lib/sanitize.ts", "src/tui/theme.ts"]);

/**
 * SafeText forgeries in src outside the minting files: casts (aliases and `<T>x` included), `any`
 * flowing into SafeText, generic helpers, type guards, any reference to trustAsSafeText, and ui() or
 * uiFormat() called with text that is not a literal or a module-level const.
 */
function offenders(findings: readonly Finding[]): string[] {
  return findings
    .filter((f) => f.brand === "SafeText" && f.path.startsWith("src/") && !MINTERS.has(f.path))
    .map((f) => `${f.path}:${f.line} ${f.rule}`);
}

/** Every line ending in `// FORGE` must be flagged, and no other line. Lives in memory at src/zz-safe-corpus.ts. */
const SAFE_CORPUS = `import type { SafeText } from "./lib/safe-text.js";
import { trustAsSafeText, ui, uiFormat } from "./lib/safe-text.js"; // FORGE
declare const x: unknown;
declare const raw: string;
declare const real: SafeText;
type S = SafeText;
const MESSAGES = { title: { en: "Usage", es: "Uso" } } as const;
function cast<V>(v: unknown): V { return v as V; }
export const s1 = <SafeText>(x as string); // FORGE
export const s2 = x as  SafeText; // FORGE
export const s3 = "\\u001b[2J" as S; // FORGE
export const s4: SafeText = JSON.parse("1"); // FORGE
export const s5 = ui({ en: String(x), es: String(x) }); // FORGE
export const s6 = trustAsSafeText(raw); // FORGE
export const s7 = raw as SafeText; // FORGE
export const s8 = cast<SafeText>(raw); // FORGE
export function s9(v: string): v is SafeText { return v.length > 0; } // FORGE
export const s10 = ui(MESSAGES.title as { en: string; es: string } & typeof x); // FORGE
export const s11 = raw as never as SafeText; // FORGE
export const s12: SafeText = raw as never; // FORGE
export const ok1 = ui({ en: "Usage", es: "Uso" });
export const ok2 = ui(MESSAGES.title);
export const ok3 = uiFormat({ en: "{n} left", es: "quedan {n}" }, { n: 3 });
export const ok4 = real as string;
export const ok5 = real as SafeText;
`;

async function sourceFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const nested = await Promise.all(
    entries.map((entry) => {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) return sourceFiles(path);
      return Promise.resolve(TS_EXT.test(entry.name) && !entry.name.endsWith(".d.ts") ? [path] : []);
    }),
  );
  return nested.flat();
}

describe("SafeText", () => {
  const lang = getLang();
  afterEach(() => setLang(lang));

  let checker: BrandChecker | undefined;
  let findings: readonly Finding[] = [];
  beforeAll(() => {
    checker = new BrandChecker(loadProgram(REPO), REPO);
    const current = checker;
    findings = current.sourceFiles().flatMap((file) => current.findings(file));
  }, PROGRAM_TIMEOUT_MS);

  it("is only minted without sanitizing in the allowed files", () => {
    expect(checker?.unresolvedBrands()).toEqual([]);
    expect(offenders(findings)).toEqual([]);
    // The minting file itself is seen, so the detector is not matching nothing.
    expect(findings.some((f) => f.path === "src/lib/safe-text.ts" && f.rule === "cast" && f.brand === "SafeText")).toBe(true);
  });

  it("type-checks every .ts, .mts, .cts and .tsx file under src", async () => {
    const inProgram = new Set(checker?.sourceFiles().map((file) => checker?.repoPath(file.fileName)));
    const missing = (await sourceFiles(SRC)).map((file) => relative(REPO, file).split("\\").join("/")).filter((path) => !inProgram.has(path));
    expect(missing).toEqual([]);
  });

  it("flags exactly the forgery lines of the corpus", () => {
    const absolute = join(REPO, "src/zz-safe-corpus.ts");
    const program = loadProgram(REPO, new Map([[absolute, SAFE_CORPUS]]), true);
    const file = program.getSourceFile(absolute);
    expect(file).toBeDefined();
    if (!file) return;
    const diagnostics = [...program.getSyntacticDiagnostics(file), ...program.getSemanticDiagnostics(file)];
    expect(diagnostics.map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n"))).toEqual([]);
    const lines = [...new Set(offenders(new BrandChecker(program, REPO).findings(file)).map((o) => Number(o.split(" ")[0]?.split(":")[1])))];
    const expected = SAFE_CORPUS.split("\n").flatMap((line, index) => (line.endsWith("// FORGE") ? [index + 1] : []));
    expect(lines.sort((a, b) => a - b)).toEqual(expected);
  }, PROGRAM_TIMEOUT_MS);

  it("translates and fills our own strings", () => {
    setLang("es");
    expect(ui({ en: "Usage", es: "Uso" })).toBe("Uso");
    const count = trustAsSafeText("41");
    expect(uiFormat({ en: "{n} requests", es: "{n} peticiones" }, { n: count })).toBe("41 peticiones");
    expect(uiFormat({ en: "{missing} left", es: "quedan {missing}" }, {})).toBe("quedan {missing}");
  });

  it("joins safe parts", () => {
    expect(joinSafe([trustAsSafeText("a"), trustAsSafeText("b")], trustAsSafeText(" · "))).toBe("a · b");
  });
});
