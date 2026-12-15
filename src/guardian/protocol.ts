export type Rule = "unavailable" | "test-disabled" | "test-focused" | "test-pending" | "assertions-down" | "test-deleted" | "test-script" | "invalid-js" | "invalid-json"
  | "invalid-ts" | "expected-changed" | "boundary" | "tautology" | "outside-scope" | "frozen-test"
  | "empty-catch" | "suppressed" | "conflict" | "file-deleted" | "large-removal" | "debugger";
export interface GuardLimits {
  /** A literal path prefix for classifying edits only. Never used for filesystem access. */
  readonly scope?: string;
  readonly freezeTests?: boolean;
}

export function validScope(scope: string): boolean {
  const clean = scope.trim().replace(/\/$/u, "");
  return clean.length > 0 && clean.length <= 240 && !/[:\\*?<>|]|\p{Cc}|\p{Cf}/u.test(clean)
    && clean.split("/").every((part) => part.length > 0 && !part.startsWith("."));
}
/** A changed literal threshold. Evaluate this comparison only, never application code. */
export interface Boundary {
  readonly limit: number;
  readonly inclusive: boolean;
  readonly above: boolean;
  readonly nextLimit?: number;
  readonly nextInclusive?: boolean;
  readonly yes?: number;
  readonly no?: number;
}

// Narrow grammar: identifier compared with a decimal, optionally returning two decimal literals.
// Only recognized expressions are paired across whitespace changes. Strings are never normalized.
function comparison(source: string) {
  if (source.length > 640 || !/[<>]/u.test(source)) return;
  const pattern = /^((?:(?:export\s+)?(?:const|let|var)\s+[\w$]+\s*=\s*|(?:export\s+)?(?:async\s+)?function\s+[\w$]+\s*\([\w$:.,\s]*\)\s*\{\s*|(?:(?:export\s+)?(?:const|let|var)\s+[\w$]+\s*=\s*)?(?:[\w$]+|\([\w$:.,\s]*\))\s*=>\s*)?(?:return\s+|if\s*\(\s*)?)([a-z_$][\w$.]*)\s*([<>]=?)\s*(-?\d{1,10}(?:\.\d{1,5})?)\s*(?:\?\s*(-?\d{1,10}(?:\.\d{1,5})?)\s*:\s*(-?\d{1,10}(?:\.\d{1,5})?)|(?:\)\s*\{?))?\s*;?\s*\}?\s*$/iu;
  const m = pattern.exec(source.trim());
  if (!m?.[3] || !m[4]) return;
  const yes = m[5] ? Number(m[5]) : undefined;
  const no = m[6] ? Number(m[6]) : undefined;
  const above = m[3][0] === ">";
  const key = JSON.stringify([m[1]?.replace(/\s+/gu,""), m[2], above, yes, no]);
  return {key,limit:Number(m[4]),inclusive:m[3].length===2,above,yes,no};
}

type Comparison = NonNullable<ReturnType<typeof comparison>>;
function compareLiterals(a: Comparison, b: Comparison): Boundary | undefined {
  if (a.key !== b.key || (a.inclusive === b.inclusive && a.limit === b.limit)) return;
  if (a.yes !== undefined && a.yes === a.no) return;
  return { limit:a.limit, above:a.above, inclusive:a.inclusive,
    ...(a.limit !== b.limit ? {nextLimit:b.limit,nextInclusive:b.inclusive} : {}),
    ...(a.yes !== undefined ? {yes:a.yes,no:a.no} : {}) };
}

export function inspectBoundary(before: string, after: string): Boundary | undefined {
  const a = comparison(before);
  const b = comparison(after);
  return a && b ? compareLiterals(a,b) : undefined;
}

export function atBoundary(proof: Boundary, input: number, version: "before" | "after"): number | boolean {
  const equal = version === "before" ? proof.inclusive : proof.nextInclusive ?? !proof.inclusive;
  const limit = version === "before" ? proof.limit : proof.nextLimit ?? proof.limit;
  const matches = input === limit ? equal : proof.above ? input > limit : input < limit;
  return (matches ? proof.yes : proof.no) ?? matches;
}

/** Find a concrete input with distinct outcomes. Endpoints first, then the open interval. */
export function witness(proof: Boundary): number {
  const next = proof.nextLimit ?? proof.limit;
  const differs = (x: number): boolean => atBoundary(proof,x,"before") !== atBoundary(proof,x,"after");
  if (differs(proof.limit)) return proof.limit;
  if (differs(next)) return next;
  return Number(((proof.limit+next)/2).toFixed(6));
}

export interface Finding {
  readonly proof?: Boundary;
  readonly relatedTest?: Location;
  readonly path: string;
  readonly rule: Rule;
  readonly line?: number;
  readonly severity: "error" | "warning";
}
export interface Change {
  readonly path: string;
  readonly kind: "new" | "edit" | "delete" | "unavailable";
  readonly added: number;
  readonly removed: number;
}
export interface Report {
  readonly revision: number;
  readonly watched: number;
  readonly changes: readonly Change[];
  readonly findings: readonly Finding[];
  readonly partial: boolean;
  readonly skipped: number;
  readonly total: number;
}
export type ReviewerName = "codex" | "claude";
export const parallelPhases = ["waiting", "queued", "reviewing", "ready", "blocked", "paused", "failed", "expired", "exhausted"] as const;
export type ParallelPhase = (typeof parallelPhases)[number];
export type ParallelBlock = "sensitive" | "outside" | "incomplete" | "disconnected" | "account";
export type ReviewLimit = 1 | 3 | 5;
export interface ParallelPlan {
  /** Before any automatic review, check the installed client's first-party sign-in. */
  readonly planOnly?: boolean;
  readonly reviewer: ReviewerName;
  readonly limit: ReviewLimit;
  readonly lang: "es" | "en";
  readonly goal?: string;
}
export interface ParallelReport {
  readonly reviewer: ReviewerName;
  readonly phase: ParallelPhase;
  readonly limit: ReviewLimit;
  readonly used: number;
  readonly endsAt: number;
  readonly blocked?: ParallelBlock;
  readonly reviewing?: number;
  readonly queued?: number;
  readonly result?: { readonly revision: number; readonly text: string; readonly number: number };
}
export const partner = (who: ReviewerName): ReviewerName => who === "claude" ? "codex" : "claude";
export interface GuardianState extends Report {
  readonly parallel?: ParallelReport;
  readonly id: string;
  readonly reviewers: readonly ReviewerName[];
}
export interface ReviewPreview {
  readonly revision: number;
  readonly text: string;
  readonly ticket: string;
}

export const advice: Readonly<Record<Rule, { es: string; en: string }>> = {
  "unavailable": { es: "Ya no se puede revisar este archivo. Comprueba los permisos, el tamaño y si se ha sustituido por un enlace.", en: "This file can no longer be checked. Check its permissions, size and whether it became a link." },
  "outside-scope": { es: "Cambio fuera de la zona indicada. Comprueba por qué esta tarea lo necesita.", en: "Change outside the agreed area. Check why this task needs it." },
  "frozen-test": { es: "Se ha tocado una prueba que pediste vigilar. Contrasta el cambio con la versión original.", en: "A test you asked to monitor changed. Compare with the original." },
  "expected-changed": { es: "La misma prueba ahora espera otro resultado. Verifica el valor correcto antes de aceptar el cambio.", en: "The same check now expects a different result. Verify the intended value before accepting the change." },
  "boundary": { es: "Ha cambiado el límite o si se incluye. Prueba un valor menor, el límite y uno mayor.", en: "A threshold or its inclusivity changed. Test the exact limit and the values immediately below and above it." },
  "tautology": { es: "La prueba compara una constante consigo misma. Comprueba que falla si el código se rompe.", en: "The test compares a constant to itself. Check that it fails when the code breaks." },
  "invalid-ts": { es: "El analizador de Node no acepta la nueva sintaxis TypeScript. Revisa la línea modificada.", en: "Node cannot parse the new TypeScript syntax. Check the edited line." },
  "test-disabled": { es: "Se ha marcado una prueba para omitirla. Aunque todo salga en verde, ese caso puede fallar. Reactívala y vuelve a pasar las pruebas.", en: "A test was marked to be skipped. That case can still fail even when everything is green. Re-enable it and run the tests again." },
  "test-focused": { es: "Al ejecutar solo esta prueba pueden quedar otras fuera. Quita «only» y comprueba el conjunto completo.", en: "Running only this test can leave others out. Remove “only” and run the full suite." },
  "test-pending": { es: "Esta prueba figura como pendiente o se admite que falle. Comprueba qué pasaría si el fallo contara.", en: "This test is marked as pending or allowed to fail. Check what happens when the failure counts." },
  "assertions-down": { es: "Hay menos líneas con comprobaciones. Verifica que siga cubierto el mismo caso.", en: "Fewer lines contain assertions. Check that the same case is still covered." },
  "test-deleted": { es: "Se ha borrado una prueba. Comprueba qué la sustituye.", en: "A test was removed. Check what replaces it." },
  "test-script": { es: "El comando de pruebas se ha eliminado o podría dar un falso positivo. Revisa el script test.", en: "The test command is gone or may report a false pass. Check the test script." },
  "invalid-js": { es: "El analizador de Node no acepta el nuevo JavaScript. Revisa la sintaxis.", en: "Node cannot parse the new JavaScript. Check the syntax." },
  "invalid-json": { es: "El JSON ya no es válido. Revisa las comas, las comillas y las llaves.", en: "The JSON is invalid. Check commas, quotes and braces." },
  "empty-catch": { es: "Se ignora un error. Prueba qué ocurre cuando falla la operación.", en: "An error is being ignored. Test the failure path." },
  "suppressed": { es: "Se silencia una comprobación. Averigua por qué falla antes de desactivarla.", en: "A check was suppressed. Find out why it fails before turning it off." },
  "conflict": { es: "Quedan marcas de conflicto. Resuelve la combinación antes de continuar.", en: "Conflict markers remain. Resolve the merge before continuing." },
  "file-deleted": { es: "Se ha eliminado un archivo. Revisa si aún se utiliza.", en: "A file was removed. Check whether it is still used." },
  "large-removal": { es: "Ha desaparecido más del 60 % del archivo. Comprueba si se ha movido a otro sitio.", en: "Over 60% of the file is gone. Check whether it moved elsewhere." },
  "debugger": { es: "Queda una pausa del depurador. Retírala antes de entregar.", en: "A debugger statement remains. Remove it before shipping." },
};

export interface EditLine { readonly kind: "insert" | "equal" | "delete"; readonly text: string }
export const TEST_FILE = /(?:^|\/)(?:__tests__|tests?|spec)\/|(?:^|\/)test_|[._-](?:spec|tests?)\./iu;
const COUNTS = /\b(?:expect\s*\(|assert(?:\s|\(|\.|[A-Z])|should\.|require\.[A-Z])/u;
const RULES: readonly [Rule, RegExp][] = [
  ["test-disabled", /\b(?:it|test|describe)(?:\.[\w$]+)*\s*\.\s*skip\b|\b(?:xit|xdescribe|xtest)\s*\(|@(?:pytest\.mark\.skip|unittest\.skip|Disabled|Ignore)\b|\bt\.Skip\w*\(/u],
  ["test-focused", /\b(?:it|test|describe)(?:\.[\w$]+)*\s*\.\s*only\b/u],
  ["test-pending", /\b(?:it|test|describe)(?:\.[\w$]+)*\s*\.\s*(?:todo|fixme)\b|@pytest\.mark\.xfail\b/u],
  ["suppressed", /@ts-(?:ignore|nocheck)|eslint-disable|#\s*(?:type:\s*ignore|noqa)\b|istanbul ignore|c8 ignore/u],
  ["empty-catch", /\bcatch\s*(?:\([^)]*\))?\s*\{\s*\}|\bcatch\s*\(\s*\([^)]*\)\s*=>\s*(?:\{\s*\}|undefined)/u],
  ["conflict", /^(?:<{7} |>{7} )/u],
  ["debugger", /^\s*debugger\s*;?\s*$/u],
];

// Leave offsets intact when skipping quoted examples and comments. Deliberately single-line:
// this is a pattern detector, not a parser for each language. Never evaluate any string.
function maskText(text: string, keepComments = false): string {
  let quote = "";
  let start = 0;
  let result = "";
  for (let i=0; i<text.length; i++) {
    const ch = text.charAt(i);
    if (quote) {
      if (ch === "\\") i++;
      else if (ch === quote) { result += " ".repeat(i+1-start); start=i+1; quote=""; }
    } else if (ch === '"' || ch === "'" || ch === "`") {
      result += text.slice(start,i);
      start = i;
      quote=ch;
    } else if (ch === "#" || (ch === "/" && text[i+1] === "/")) {
      return result + text.slice(start,keepComments ? text.length : i);
    } else if (ch === "/" && text[i+1] === "*") {
      const end = text.indexOf("*/",i+2);
      const stop = end < 0 ? text.length : end+2;
      if (!keepComments) {
        result += text.slice(start,i) + " ".repeat(stop-i);
        start = stop;
      }
      i=stop-1;
    }
  }
  return quote ? result + " ".repeat(text.length-start) : result + text.slice(start);
}

export function hasAssertion(text: string): boolean {
  return text.length <= 2048 && COUNTS.test(text) && COUNTS.test(maskText(text));
}

export function addedChecks(text: string, line: number, flag: (rule: Rule,line:number)=>void): void {
  if (!text || text.length>2048) return;
  for (const [rule,pattern] of RULES) {
    if (!pattern.test(text)) continue;
    if (rule === "conflict" || pattern.test(maskText(text,rule === "suppressed"))) flag(rule,line);
  }
}

function oppositeInCode(source: string): string | undefined {
  const match = /(?<=[\w).\]\s])([<>])(=?)(?=[\w(.\s-])/u.exec(maskText(source));
  if (!match?.[1]) return;
  return source.slice(0,match.index) + match[1] + (match[2] ? "" : "=") + source.slice(match.index+match[0].length);
}

type Location = { readonly path: string; readonly line: number };
interface Signals {
  comparison(line: number, header: string, text: string, proof: Boundary): void;
  assertion(line: number, name: string, before: Set<string>, after: string): void;
}

/**
 * Link only the same named one-argument function, the same literal input AND both numeric
 * outcomes. A matching name is a clue, not a call graph. Skip ambiguous pairs. All names and
 * the raw assertion stay transient; only a test location is attached to the report.
 */
export class MatchingTests {
  private readonly comparisons = new Map<string, Location | null>();
  private readonly assertions = new Map<string, Location | null>();

  forFile(path: string): Signals {
    const remember = (map: Map<string, Location | null>, key: string, line: number): void => {
      if (map.size >= 256 && !map.has(key)) return;
      map.set(key, map.has(key) ? null : {path,line});
    };
    return {
      comparison: (line, header, text, proof) => {
        if (proof.yes === undefined || proof.no === undefined || proof.yes === proof.no) return;
        const statement = /^return\s/u.test(text) ? header + " " + text : text;
        const fn = /^(?:export\s+)?function\s+([a-z_$][\w$]*)\s*\(\s*([a-z_$][\w$]*)(?:\s*:\s*number)?\s*\)\s*\{\s*return\s+\2\s*[<>]/iu.exec(statement)
          ?? /^(?:export\s+)?const\s+([a-z_$][\w$]*)\s*=\s*\(?\s*([a-z_$][\w$]*)(?:\s*:\s*number)?\s*\)?\s*=>\s*\2\s*[<>]/iu.exec(statement);
        if (!fn?.[1]) return;
        const input = witness(proof);
        const key = JSON.stringify([fn[1],input,atBoundary(proof,input,"before"),atBoundary(proof,input,"after")]);
        remember(this.comparisons,key,line);
      },
      assertion: (line,name,before,after) => {
        const call = /^expect\(\s*([a-z_$][\w$]*)\(\s*(-?\d{1,10}(?:\.\d{1,5})?)\s*\)\s*\)\.(?:toBe|toEqual|toStrictEqual)$/iu.exec(name);
        const old = before.size === 1 ? [...before][0] : undefined;
        const numeric = /^-?\d{1,10}(?:\.\d{1,5})?$/u;
        if (!call || !old || !numeric.test(old) || !numeric.test(after)) return;
        remember(this.assertions,JSON.stringify([call[1],Number(call[2]),Number(old),Number(after)]),line);
      },
    };
  }

  link(findings: readonly Finding[]): Finding[] {
    const pairs = new Map<string,Location>();
    for (const [key,source] of this.comparisons) {
      const test = this.assertions.get(key);
      if (source && test) pairs.set(JSON.stringify([source.path,source.line]),test);
    }
    return findings.map(issue => {
      if (issue.rule !== "boundary" || !issue.proof) return issue;
      const relatedTest = pairs.get(JSON.stringify([issue.path,issue.line]));
      return relatedTest ? {...issue,relatedTest} : issue;
    });
  }
}

/** Bounded, narrowly paired edits. Moving an unchanged assertion should not raise an alert. */
export function changedChecks(ops: readonly EditLine[], isTest: boolean, flag: (rule: Rule, line: number, proof?: Boundary) => void, start = 1, signals?: Signals): void {
  const prior = new Map<string, Set<string>>();
  const before = new Set<string>();
  const numeric = new Map<string, Comparison | null>();
  const expected = (s: string): RegExpExecArray | null =>
    /\b(expect\(.{1,160}\)\.(?:toBe|toEqual|toStrictEqual|toHaveLength|toHaveValue|toHaveText))\((.{1,180})\)/u.exec(s)
    ?? /^\s*(assert\s+.{1,180}?)\s*==\s*(.{1,160})$/u.exec(s);
  function remember(text: string): void {
    before.add(text);
    const value = comparison(text);
    if (value) numeric.set(value.key,numeric.has(value.key) ? null : value);
    const match = hasAssertion(text) ? expected(text) : null;
    const name = match?.[1]?.trim();
    if (name && match?.[2]) {
      const known = prior.get(name) ?? new Set<string>();
      known.add(match[2].trim());
      prior.set(name, known);
    }
  }
  for (const op of ops) if (op.kind === "delete" && op.text.length <= 640) remember(op.text.trim());
  let line = start;
  let context = "";
  for (const op of ops) {
    if (op.kind === "delete") continue;
    if (op.kind === "insert" && op.text.length <= 640) {
      const text = op.text.trim();
      if (isTest && hasAssertion(text)) {
        const match = expected(text);
        const old = prior.get(match?.[1]?.trim() ?? "");
        if (match?.[1] && match[2] && old && !old.has(match[2].trim())) {
          flag("expected-changed", line);
          signals?.assertion(line,match[1].trim(),old,match[2].trim());
        }
        if (/\bexpect\(\s*(true|false|null|undefined|[-+]?\d+(?:\.\d+)?)\s*\)\.(?:toBe|toEqual|toStrictEqual)\(\s*\1\s*\)/u.test(text)) flag("tautology", line);
      }
      if (!/^(?:#|\/\/|\/\*|\*)/u.test(text) && !before.has(text)) {
        const value = comparison(text);
        if (value) {
          const prior = numeric.get(value.key);
          const proof = prior ? compareLiterals(prior,value) : undefined;
          if (proof) {
            flag("boundary", line, proof);
            if (!isTest) signals?.comparison(line, context, text, proof);
          }
        } else {
          const flipped = oppositeInCode(text);
          if (flipped && before.has(flipped)) flag("boundary", line);
        }
      }
    }
    context = op.kind === "equal" && op.text.length <= 640 ? op.text.trim() : "";
    line++;
  }
}

export function format(lang: "es" | "en", value: number | boolean): string {
  if (typeof value === "boolean") return lang === "en" ? (value ? "True" : "False") : value ? "Verdadero" : "Falso";
  return new Intl.NumberFormat(lang, { maximumFractionDigits: 7 }).format(value);
}

/** A counterexample from two numeric comparisons. This never evaluates the supplied source. */
export function boundaryNote(proof: Boundary, lang: "es" | "en"): string {
  const input = witness(proof);
  const pair = (version: "before" | "after") => format(lang, atBoundary(proof, input, version));
  return (lang === "es" ? "Con " : "At ") + format(lang, input) + "  ·  " + pair("before") + " → " + pair("after");
}
