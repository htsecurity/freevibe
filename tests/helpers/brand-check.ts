/**
 * Type-aware brand forgery detector, shared by tests/sandbox-arch.test.ts (rule c, the three sandbox
 * brands) and tests/safe-text.test.ts (SafeText). It builds a ts.Program from tsconfig.json, so
 * aliases, namespaces, `import()` types, `any` and generics are seen as the compiler sees them.
 *
 * A brand is recognised by its property key's declaration (`declare const sandboxLeaseBrand: unique
 * symbol` in its home file), never by a type name, so renaming a type cannot hide a cast.
 * `unresolvedBrands()` proves every key still resolves; otherwise the scan would pass on nothing.
 * MintedCheck (src/agent/sandbox/types.ts) is a brand like the others: only minted.ts may assert one
 * (and the fake helper, for its sanctioned non-genuine checks).
 * Its alias is a conditional type (MintedCheck<any> is refused), so brand keys are also read through
 * both branches of a conditional type.
 *
 * A direct createMintRegistry() call (resolved to minted.ts, type argument not `any`) is where a
 * MintedCheck legitimately comes from, so the generic-call finding for its MintedCheck is not
 * reported (T itself still is). Which files may call it is decided by the registry allow-list
 * (tests/sandbox-arch.test.ts), not here. A real check laundered into an always-true function of its
 * type (Object.assign, a Proxy, a generic helper, a type guard) is not detected: the nominal type
 * refuses stub predicates, and the factories that receive checks assert isGenuineMintedCheck.
 *
 * Each finding says whether its brand sits at the top of the type or only inside properties of
 * another branded type (`nestedIn`): a SandboxExecutor's `lease` property is nested, while
 * `SandboxExecutor & SandboxLease` carries the lease itself.
 *
 * The detector reports raw findings for every file; callers filter by scope and minting files.
 */
import { relative, resolve } from "node:path";
import ts from "typescript";

export type Brand = "SandboxLease" | "ReviewedSelection" | "SandboxExecutor" | "MintedCheck" | "SafeText";

/** cast: assertion; any: an `any` value flows into a branded type; spread: a spread literal is itself branded;
 *  generic-call: a generic call returns a brand none of its inputs carried; predicate: a type guard claims a brand;
 *  trust: a reference to trustAsSafeText; ui-arg: ui()/uiFormat() called with text that is not literal or a module const. */
export type FindingRule = "cast" | "any" | "spread" | "generic-call" | "predicate" | "trust" | "ui-arg";

export interface Finding {
  /** Repo-relative, POSIX separators. */
  readonly path: string;
  readonly line: number;
  readonly rule: FindingRule;
  readonly brand: Brand;
  /**
   * Set only when the brand is reached solely through properties of types that carry these brands
   * (an executor's lease); absent when the type itself, or a path outside any branded type, carries it.
   */
  readonly nestedIn?: readonly Brand[];
}

/** A brand reached in a type; `nestedIn` as in Finding, undefined at the top. */
interface Reached {
  readonly brand: Brand;
  readonly nestedIn: readonly Brand[] | undefined;
}

type ReachMap = ReadonlyMap<Brand, readonly Brand[] | undefined>;

/** Brand key (the unique symbol) → brand and the repo file that declares it. */
const BRAND_KEYS: Readonly<Record<string, { readonly brand: Brand; readonly home: string }>> = {
  sandboxLeaseBrand: { brand: "SandboxLease", home: "src/agent/sandbox/types.ts" },
  reviewedSelectionBrand: { brand: "ReviewedSelection", home: "src/agent/sandbox/types.ts" },
  sandboxExecutorBrand: { brand: "SandboxExecutor", home: "src/agent/sandbox/types.ts" },
  mintedCheckBrand: { brand: "MintedCheck", home: "src/agent/sandbox/types.ts" },
  safeTextBrand: { brand: "SafeText", home: "src/lib/safe-text.ts" },
};
const SAFE_TEXT_HOME = "src/lib/safe-text.ts";
const MINTED_HOME = "src/agent/sandbox/minted.ts";
const REGISTRY_FACTORY = "createMintRegistry";
const MAX_DEPTH = 5;

const toPosix = (path: string): string => path.split("\\").join("/");

/**
 * Builds the program a tsconfig describes (tsconfig.json by default); `overlay` adds or replaces
 * in-memory files (absolute path → text), package.json included, and `onlyOverlay` roots the program
 * at the overlay alone.
 */
export function loadProgram(repo: string, overlay: ReadonlyMap<string, string> = new Map(), onlyOverlay = false, configName = "tsconfig.json"): ts.Program {
  const configPath = resolve(repo, configName);
  const config = ts.readConfigFile(configPath, (path) => ts.sys.readFile(path));
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, repo, undefined, configPath);
  const host = ts.createCompilerHost(parsed.options, true);
  const baseGetSourceFile = host.getSourceFile.bind(host);
  const baseFileExists = host.fileExists.bind(host);
  const baseReadFile = host.readFile.bind(host);
  const virtual = (path: string): string | undefined => overlay.get(resolve(path));
  host.fileExists = (path) => virtual(path) !== undefined || baseFileExists(path);
  host.readFile = (path) => virtual(path) ?? baseReadFile(path);
  host.getSourceFile = (path, language, onError, create) => {
    const text = virtual(path);
    return text === undefined ? baseGetSourceFile(path, language, onError, create) : ts.createSourceFile(path, text, language, true);
  };
  const roots = onlyOverlay ? [...overlay.keys()] : [...parsed.fileNames, ...overlay.keys()];
  return ts.createProgram({ rootNames: roots, options: parsed.options, host });
}

export class BrandChecker {
  private readonly program: ts.Program;
  private readonly repo: string;
  private readonly checker: ts.TypeChecker;
  private readonly cache = new Map<ts.Type, ReachMap>();

  constructor(program: ts.Program, repo: string) {
    this.program = program;
    this.repo = repo;
    this.checker = program.getTypeChecker();
  }

  repoPath(fileName: string): string {
    return toPosix(relative(this.repo, fileName));
  }

  /** Repo source files of the program (no lib, no node_modules, no .d.ts). */
  sourceFiles(): readonly ts.SourceFile[] {
    return this.program.getSourceFiles().filter((file) => !this.isExternal(file) && !file.isDeclarationFile);
  }

  /** Brands whose exported type no longer carries its key (empty when all of them resolve). */
  unresolvedBrands(): Brand[] {
    const missing: Brand[] = [];
    for (const { brand, home } of Object.values(BRAND_KEYS)) {
      const file = this.program.getSourceFile(resolve(this.repo, home));
      const moduleSymbol = file && this.checker.getSymbolAtLocation(file);
      const exported = moduleSymbol && this.checker.getExportsOfModule(moduleSymbol).find((s) => s.name === brand);
      const type = exported && this.checker.getDeclaredTypeOfSymbol(exported);
      if (!type || !this.direct(type).includes(brand)) missing.push(brand);
    }
    return missing;
  }

  findings(file: ts.SourceFile): Finding[] {
    const found = new Map<string, Finding>();
    const add = (node: ts.Node, rule: FindingRule, reached: readonly Reached[]): void => {
      const line = file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1;
      for (const { brand, nestedIn } of reached) {
        const key = `${line}:${rule}:${brand}`;
        const merged = mergeNesting(found.has(key), found.get(key)?.nestedIn, nestedIn);
        found.set(key, { path: this.repoPath(file.fileName), line, rule, brand, ...(merged ? { nestedIn: merged } : {}) });
      }
    };
    const visit = (node: ts.Node): void => {
      this.checkNode(node, add);
      ts.forEachChild(node, visit);
    };
    visit(file);
    return [...found.values()];
  }

  private checkNode(node: ts.Node, add: (node: ts.Node, rule: FindingRule, reached: readonly Reached[]) => void): void {
    const safeText: readonly Reached[] = [{ brand: "SafeText", nestedIn: undefined }];
    if (ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)) add(node, "cast", this.castBrands(node));
    if (ts.isTypePredicateNode(node) && node.type && hasBody(node.parent)) add(node, "predicate", this.reached(this.checker.getTypeFromTypeNode(node.type)));
    if (ts.isObjectLiteralExpression(node) && node.properties.some(ts.isSpreadAssignment)) add(node, "spread", this.spreadBrands(node));
    if (isValuePosition(node)) add(node, "any", this.anyBrands(node));
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      const registry = this.isRegistryCall(node);
      add(node, "generic-call", this.genericCallBrands(node).filter(({ brand }) => !registry || brand !== "MintedCheck"));
    }
    if (ts.isIdentifier(node) && this.resolvesTo(node, ["trustAsSafeText"]) && !isDeclarationName(node)) add(node, "trust", safeText);
    if (ts.isCallExpression(node) && this.resolvesTo(node.expression, ["ui", "uiFormat"]) && !this.isStaticLocalized(node.arguments[0])) {
      add(node, "ui-arg", safeText);
    }
  }

  private castBrands(node: ts.AsExpression | ts.TypeAssertion): readonly Reached[] {
    if (ts.isConstTypeReference(node.type)) return [];
    const target = this.checker.getTypeFromTypeNode(node.type);
    const brands = this.reached(target);
    if (brands.length === 0) return [];
    const operand = this.checker.getTypeAtLocation(node.expression);
    // `never` is assignable to everything, so `x as never as T` would otherwise pass as an upcast.
    const unchecked = (operand.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.Never)) !== 0;
    // An upcast of a value that already has the target type forges nothing.
    return !unchecked && this.checker.isTypeAssignableTo(operand, target) ? [] : brands;
  }

  private spreadBrands(node: ts.ObjectLiteralExpression): readonly Reached[] {
    const contextual = this.checker.getContextualType(node);
    const own = this.direct(this.checker.getTypeAtLocation(node));
    return unique([...own, ...(contextual ? this.direct(contextual) : [])]).map((brand) => ({ brand, nestedIn: undefined }));
  }

  /** `any`, or `never` made by an assertion (`x as never`); a never-returning call such as assertNever() is fine. */
  private anyBrands(node: ts.Expression): readonly Reached[] {
    const flags = this.checker.getTypeAtLocation(node).flags;
    let inner: ts.Expression = node;
    while (ts.isParenthesizedExpression(inner)) inner = inner.expression;
    const assertedNever = (flags & ts.TypeFlags.Never) !== 0 && (ts.isAsExpression(inner) || ts.isTypeAssertionExpression(inner));
    if ((flags & ts.TypeFlags.Any) === 0 && !assertedNever) return [];
    const contextual = this.checker.getContextualType(node);
    return contextual ? this.reached(contextual) : [];
  }

  /** A user-declared generic whose result carries a brand that neither its arguments nor its receiver carried. */
  private genericCallBrands(node: ts.CallExpression | ts.NewExpression): readonly Reached[] {
    const signature = this.checker.getResolvedSignature(node);
    const declaration = signature?.getDeclaration();
    if (!signature || !declaration?.typeParameters?.length || this.isExternal(declaration.getSourceFile())) return [];
    const brands = this.reached(signature.getReturnType());
    if (brands.length === 0) return [];
    const inputs = [...(node.arguments ?? [])];
    if (ts.isPropertyAccessExpression(node.expression)) inputs.push(node.expression.expression);
    const carried = new Set(inputs.flatMap((input) => this.carried(this.checker.getTypeAtLocation(input))));
    return brands.filter(({ brand }) => !carried.has(brand));
  }

  /** `createMintRegistry<T>()` (or `ns.createMintRegistry<T>()`) resolving to minted.ts, with T not `any`. */
  private isRegistryCall(node: ts.CallExpression | ts.NewExpression): boolean {
    if (!ts.isCallExpression(node)) return false;
    const callee = ts.isPropertyAccessExpression(node.expression) ? node.expression.name : node.expression;
    const declaration = ts.isIdentifier(callee) ? this.declarationOf(callee) : undefined;
    if (!declaration || !ts.isFunctionDeclaration(declaration) || declaration.name?.text !== REGISTRY_FACTORY) return false;
    if (this.repoPath(declaration.getSourceFile().fileName) !== MINTED_HOME) return false;
    const signature = this.checker.getResolvedSignature(node);
    const typeArguments = signature && this.checker.getTypeArgumentsForResolvedSignature(signature);
    return typeArguments !== undefined && typeArguments.every((type) => (type.flags & ts.TypeFlags.Any) === 0);
  }

  private carried(type: ts.Type): readonly Brand[] {
    const returns = type.getCallSignatures().flatMap((signature) => this.reach(signature.getReturnType()));
    return [...this.reach(type), ...returns];
  }

  /** Brands carried by the type itself (a property keyed by a brand symbol), through unions and intersections. */
  private direct(type: ts.Type): readonly Brand[] {
    if (type.isUnionOrIntersection()) return unique(type.types.flatMap((part) => this.direct(part)));
    if ((type.flags & ts.TypeFlags.Conditional) !== 0) return unique(this.branches(type).flatMap((branch) => this.direct(branch)));
    if ((type.flags & ts.TypeFlags.Object) === 0) return [];
    return unique(this.checker.getPropertiesOfType(type).flatMap((prop) => this.brandOfProperty(prop)));
  }

  /**
   * Brands reachable through properties, index signatures, type arguments and call signatures (return
   * and predicate types), depth-limited; lib types only through type arguments.
   */
  reach(type: ts.Type): readonly Brand[] {
    return [...this.reachMap(type).keys()];
  }

  private reached(type: ts.Type): readonly Reached[] {
    return [...this.reachMap(type)].map(([brand, nestedIn]) => ({ brand, nestedIn }));
  }

  private reachMap(type: ts.Type): ReachMap {
    const cached = this.cache.get(type);
    if (cached) return cached;
    const result = new Map<Brand, readonly Brand[] | undefined>();
    for (const { brand, nestedIn } of this.walk(type, MAX_DEPTH, new Map(), undefined)) {
      result.set(brand, mergeNesting(result.has(brand), result.get(brand), nestedIn));
    }
    this.cache.set(type, result);
    return result;
  }

  /**
   * `nestedIn` is the brands of the nearest branded type whose property led here (undefined at the
   * top). `seen` is per type and nesting, so a type first met inside a brand is walked again when a
   * path outside any brand reaches it.
   */
  private walk(type: ts.Type, depth: number, seen: Map<ts.Type, Set<string>>, nestedIn: readonly Brand[] | undefined): Reached[] {
    const context = nestedIn?.join(",") ?? "";
    const contexts = seen.get(type) ?? new Set<string>();
    if (depth < 0 || contexts.has(context)) return [];
    seen.set(type, contexts.add(context));
    const own = this.direct(type);
    const found: Reached[] = own.map((brand) => ({ brand, nestedIn }));
    const next = (inner: ts.Type, cost = 1, within = nestedIn): void => {
      found.push(...this.walk(inner, depth - cost, seen, within));
    };
    if (type.isUnionOrIntersection()) type.types.forEach((part) => next(part, 0));
    this.branches(type).forEach((branch) => next(branch, 0));
    (type.aliasTypeArguments ?? []).forEach((arg) => next(arg));
    if ((type.flags & ts.TypeFlags.Object) === 0) return found;
    const objectType = type as ts.ObjectType;
    if ((objectType.objectFlags & ts.ObjectFlags.Reference) !== 0) this.checker.getTypeArguments(type as ts.TypeReference).forEach((arg) => next(arg));
    if (this.isLibType(type)) return found;
    type.getCallSignatures().forEach((signature) => {
      next(signature.getReturnType());
      const predicate = this.checker.getTypePredicateOfSignature(signature);
      if (predicate?.type) next(predicate.type);
    });
    // What a branded type holds in its properties is nested in that brand.
    const inside = own.length > 0 ? own : nestedIn;
    this.checker.getPropertiesOfType(type).forEach((prop) => next(this.checker.getTypeOfSymbol(prop), 1, inside));
    this.checker.getIndexInfosOfType(type).forEach((info) => next(info.type, 1, inside));
    return found;
  }

  /** Both branches of a conditional type (MintedCheck<T> while T is generic); none for any other type. */
  private branches(type: ts.Type): readonly ts.Type[] {
    if ((type.flags & ts.TypeFlags.Conditional) === 0) return [];
    const { node } = (type as ts.ConditionalType).root;
    return [this.checker.getTypeFromTypeNode(node.trueType), this.checker.getTypeFromTypeNode(node.falseType)];
  }

  private brandOfProperty(prop: ts.Symbol): Brand[] {
    return (prop.declarations ?? []).flatMap((declaration) => {
      const name = ts.getNameOfDeclaration(declaration);
      if (!name || !ts.isComputedPropertyName(name) || !ts.isIdentifier(name.expression)) return [];
      const key = BRAND_KEYS[name.expression.text];
      return key && this.repoPath(declaration.getSourceFile().fileName) === key.home ? [key.brand] : [];
    });
  }

  private resolvesTo(node: ts.Node, names: readonly string[]): boolean {
    const declaration = this.declarationOf(node);
    if (!declaration || !ts.isFunctionDeclaration(declaration) || !declaration.name) return false;
    return names.includes(declaration.name.text) && this.repoPath(declaration.getSourceFile().fileName) === SAFE_TEXT_HOME;
  }

  private declarationOf(node: ts.Node): ts.Declaration | undefined {
    const symbol = this.checker.getSymbolAtLocation(node);
    if (!symbol) return undefined;
    const target = (symbol.flags & ts.SymbolFlags.Alias) !== 0 ? this.checker.getAliasedSymbol(symbol) : symbol;
    return target.declarations?.[0];
  }

  /** An object literal of string literals, or a reference rooted at a module-level const. */
  private isStaticLocalized(arg: ts.Expression | undefined): boolean {
    if (!arg) return false;
    let expr: ts.Expression = arg;
    while (ts.isParenthesizedExpression(expr)) expr = expr.expression;
    if (ts.isObjectLiteralExpression(expr)) {
      return expr.properties.every((prop) => ts.isPropertyAssignment(prop) && ts.isStringLiteralLike(prop.initializer));
    }
    let root: ts.Expression = expr;
    while (ts.isPropertyAccessExpression(root) || (ts.isElementAccessExpression(root) && ts.isStringLiteralLike(root.argumentExpression))) {
      root = root.expression;
    }
    const declaration = ts.isIdentifier(root) ? this.declarationOf(root) : undefined;
    return declaration !== undefined && isModuleConst(declaration);
  }

  private isExternal(file: ts.SourceFile): boolean {
    return (
      this.program.isSourceFileDefaultLibrary(file) ||
      this.program.isSourceFileFromExternalLibrary(file) ||
      toPosix(file.fileName).includes("/node_modules/")
    );
  }

  private isLibType(type: ts.Type): boolean {
    const declarations = type.getSymbol()?.declarations ?? [];
    return declarations.length > 0 && declarations.every((declaration) => this.isExternal(declaration.getSourceFile()));
  }
}

function unique<T>(items: readonly T[]): T[] {
  return [...new Set(items)];
}

/** Top level wins; two nested sightings keep every outer brand. `known` is false for the first sighting. */
function mergeNesting(known: boolean, before: readonly Brand[] | undefined, now: readonly Brand[] | undefined): readonly Brand[] | undefined {
  if (!known) return now;
  return before === undefined || now === undefined ? undefined : unique([...before, ...now]);
}

function hasBody(node: ts.Node): boolean {
  return ts.isFunctionLike(node) && "body" in node && node.body !== undefined;
}

function isDeclarationName(node: ts.Identifier): boolean {
  const parent = node.parent;
  return ts.isFunctionDeclaration(parent) && parent.name === node;
}

function isModuleConst(declaration: ts.Declaration): boolean {
  if (!ts.isVariableDeclaration(declaration)) return false;
  const list = declaration.parent;
  return ts.isVariableDeclarationList(list) && (list.flags & ts.NodeFlags.Const) !== 0 && ts.isSourceFile(list.parent.parent);
}

/** Expressions whose contextual type decides where a value lands: initializers, arguments, returns, assignments. */
function isValuePosition(node: ts.Node): node is ts.Expression {
  const parent = node.parent;
  if (!parent || !ts.isExpression(node)) return false;
  if (ts.isVariableDeclaration(parent) || ts.isPropertyAssignment(parent) || ts.isPropertyDeclaration(parent) || ts.isParameter(parent)) {
    return parent.initializer === node;
  }
  if (ts.isCallExpression(parent) || ts.isNewExpression(parent)) {
    const args: readonly ts.Expression[] = parent.arguments ?? [];
    return args.includes(node);
  }
  if (ts.isReturnStatement(parent) || ts.isYieldExpression(parent)) return parent.expression === node;
  if (ts.isArrowFunction(parent)) return parent.body === node;
  if (ts.isBinaryExpression(parent)) return parent.operatorToken.kind === ts.SyntaxKind.EqualsToken && parent.right === node;
  if (ts.isConditionalExpression(parent)) return parent.whenTrue === node || parent.whenFalse === node;
  return ts.isArrayLiteralExpression(parent);
}
