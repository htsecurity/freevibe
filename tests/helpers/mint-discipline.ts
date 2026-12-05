/**
 * Arch rule (g), the cheap syntactic part of the minter rule in src/agent/sandbox/minted.ts: a minting
 * file exports only `isMinted` plus producers that build the value from their own evidence, never a
 * function that mints an object its caller supplies.
 *
 * Registry privacy, checked in every minting file (the fake helper included):
 * - every createMintRegistry() call initialises a module-level, non-exported `const name` (no
 *   destructuring, no `let`, no registry made inside a function), and createMintRegistry is only ever
 *   called directly (never imported under another name, aliased, stored or passed on);
 * - every reference to that const (resolved by scope, so a parameter, a local or a property with the
 *   same name is not one) is `name.isMinted` or the callee `name.mint(…)`, so the registry and its mint
 *   are never exported, returned, destructured or passed on.
 *
 * Provenance, checked in the real minting files (probe.ts, executor.ts, review-view.ts), not in the
 * fake helper, whose fakes are built from values tests choose:
 * - each `name.mint(arg)` gets one argument that is, once `as`, `satisfies`, `!` and parentheses are
 *   stripped, an object literal, a conditional of object literals, or a const in scope initialised
 *   with one of those and referenced nowhere else (so `Object.assign(lease, raw)` cannot fill it later);
 * - while the value is built (the literal, the consts it names, and callbacks such as `.map(…)`, but
 *   not methods, whose parameters are runtime inputs): no spread whose source contains a parameter of
 *   a function around the mint call or a module-level let/var (`...raw`, `...(raw ?? {})`,
 *   `...Object(raw)`, `[...list]`, `...stash`), and no copying array method (map, filter, slice,
 *   …) on such a parameter (`ticked.map(…)`, `ticked.slice()`). A spread of an object literal, or of
 *   a conditional or `??`/`||` whose branches are literals or clean, is fine, and so are a callback's
 *   own parameters (`changes.map((c) => ({ ...c }))` over local evidence) and string methods
 *   (`id.trim()`; a string parameter's `slice` is flagged, as the rule has no types: use `substring`).
 *
 * Not checked: a parameter placed whole (`entries: ticked`, which is how an executor holds the lease it
 * was given), passed as an argument (`Array.from(ticked)`, `Object.assign({}, raw)` inline), copied
 * field by field, or a value from a private builder (`mint(build(x))` is refused outright; write the
 * literal inline). Nor is a module-level const object that an exported function mutates. Review of the
 * minting files covers those; the runtime check (frozen and in the WeakSet) still decides every trust
 * question.
 */
import ts from "typescript";

const REGISTRY_FACTORY = "createMintRegistry";
const ALLOWED_MEMBERS = new Set(["isMinted", "mint"]);

type Problem = (node: ts.Node, message: string) => void;

export interface MintDisciplineOptions {
  /** Check what mint is called with (false for the fake helper, which mints test-chosen values). */
  readonly provenance: boolean;
}

export function mintDisciplineProblems(path: string, text: string, options: MintDisciplineOptions = { provenance: true }): string[] {
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const problems: string[] = [];
  const report: Problem = (node, message) => {
    const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
    problems.push(`${path}:${line} ${message}`);
  };
  const registries = new Set<ts.Declaration>();
  const visit = (node: ts.Node): void => {
    if (isRegistryCall(node)) {
      const declaration = boundRegistry(node);
      if (declaration === undefined) report(node, `${REGISTRY_FACTORY}() must initialise a module-level, non-exported const`);
      else registries.add(declaration);
    }
    if (ts.isImportSpecifier(node) && node.propertyName?.text === REGISTRY_FACTORY && node.name.text !== REGISTRY_FACTORY) {
      report(node, `${REGISTRY_FACTORY} is imported under another name`);
    }
    if (ts.isIdentifier(node) && node.text === REGISTRY_FACTORY && !isImportName(node) && !isDirectCallee(node)) {
      report(node, `${REGISTRY_FACTORY} is used other than as a direct call`);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  checkUses(source, registries, report, options);
  return problems;
}

function isRegistryCall(node: ts.Node): node is ts.CallExpression {
  if (!ts.isCallExpression(node)) return false;
  const callee = node.expression;
  return (ts.isIdentifier(callee) && callee.text === REGISTRY_FACTORY) || (ts.isPropertyAccessExpression(callee) && callee.name.text === REGISTRY_FACTORY);
}

function isImportName(node: ts.Identifier): boolean {
  return ts.isImportSpecifier(node.parent);
}

/** `createMintRegistry(…)` or `ns.createMintRegistry(…)`: never aliased, stored or passed on. */
function isDirectCallee(node: ts.Identifier): boolean {
  const access = node.parent;
  const callee = ts.isPropertyAccessExpression(access) && access.name === node ? access : node;
  return ts.isCallExpression(callee.parent) && callee.parent.expression === callee;
}

/** The declaration the call initialises, when it is a module-level, non-exported `const name = call`. */
function boundRegistry(call: ts.CallExpression): ts.VariableDeclaration | undefined {
  const declaration = call.parent;
  if (!ts.isVariableDeclaration(declaration) || declaration.initializer !== call || !ts.isIdentifier(declaration.name)) return undefined;
  const list = declaration.parent;
  const statement = list.parent;
  if (!ts.isVariableDeclarationList(list) || (list.flags & ts.NodeFlags.Const) === 0) return undefined;
  if (!ts.isVariableStatement(statement) || !ts.isSourceFile(statement.parent)) return undefined;
  const exported = statement.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword) ?? false;
  return exported ? undefined : declaration;
}

function checkUses(source: ts.SourceFile, registries: ReadonlySet<ts.Declaration>, report: Problem, options: MintDisciplineOptions): void {
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && isReference(node)) {
      const declaration = resolve(node);
      if (declaration && registries.has(declaration) && !isDeclarationName(node, declaration)) checkUse(node, report, options);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
}

function isDeclarationName(node: ts.Identifier, declaration: ts.Declaration): boolean {
  return ts.isVariableDeclaration(declaration) && declaration.name === node;
}

function checkUse(node: ts.Identifier, report: Problem, options: MintDisciplineOptions): void {
  const access = node.parent;
  if (!ts.isPropertyAccessExpression(access) || access.expression !== node || !ALLOWED_MEMBERS.has(access.name.text)) {
    report(node, `registry ${node.text} is used other than as ${node.text}.isMinted or ${node.text}.mint(…)`);
    return;
  }
  if (access.name.text === "isMinted") return;
  const call = access.parent;
  if (!ts.isCallExpression(call) || call.expression !== access) {
    report(node, `${node.text}.mint is passed on instead of called`);
    return;
  }
  const [argument, ...extra] = call.arguments;
  if (argument === undefined || extra.length > 0) report(call, `${node.text}.mint takes exactly one argument`);
  else if (options.provenance) checkMintArgument(argument, { report, outer: outerParameters(call) });
}

/** What a provenance check needs: where to report, and the parameters of the functions around the mint call. */
interface Build {
  readonly report: Problem;
  /** Inputs from the producer's caller; a callback's own parameters (`(c) => …` inside the build) are not among them. */
  readonly outer: ReadonlySet<ts.Node>;
}

/**
 * Array methods that copy their receiver's elements (`ticked.map(…)`, `ticked.slice()`). Lookups that
 * hand out one element (find, findLast, at) are left out: that is a parameter's part placed whole,
 * which this rule does not detect anyway, and S21's probe reads `results.find(…)?.ok` naturally.
 */
const COPYING_METHODS = new Set(["map", "flatMap", "filter", "slice", "concat", "flat", "toSorted", "toReversed", "toSpliced", "with", "reduce", "reduceRight", "values", "entries"]);

function outerParameters(call: ts.Node): ReadonlySet<ts.Node> {
  const found = new Set<ts.Node>();
  for (let scope: ts.Node | undefined = call.parent; scope; scope = scope.parent) {
    if (ts.isFunctionLike(scope)) scope.parameters.forEach((parameter) => found.add(parameter));
  }
  return found;
}

function checkMintArgument(argument: ts.Expression, build: Build): void {
  const value = strip(argument);
  if (isBuiltLiteral(value)) {
    checkBuild(value, build);
    return;
  }
  const declaration = ts.isIdentifier(value) ? resolve(value) : undefined;
  const initializer = declaration && ts.isVariableDeclaration(declaration) && isConst(declaration) ? declaration.initializer : undefined;
  const built = initializer === undefined ? undefined : strip(initializer);
  if (!built || !isBuiltLiteral(built) || !declaration) {
    build.report(argument, "mint gets a value this file did not build (an object literal, a conditional of them, or a const initialised with one)");
    return;
  }
  if (referenceCount(declaration) !== 1) build.report(argument, "the const passed to mint is used elsewhere too (it could be filled in after it was built)");
  checkBuild(built, build);
}

/** An object literal, or a conditional whose branches are such literals (a two-variant lease). */
function isBuiltLiteral(node: ts.Expression): boolean {
  if (ts.isObjectLiteralExpression(node)) return true;
  return ts.isConditionalExpression(node) && isBuiltLiteral(strip(node.whenTrue)) && isBuiltLiteral(strip(node.whenFalse));
}

/** How many references in the file resolve to `declaration` (its own name excluded). */
function referenceCount(declaration: ts.Declaration): number {
  let count = 0;
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && isReference(node) && !isDeclarationName(node, declaration) && resolve(node) === declaration) count += 1;
    ts.forEachChild(node, visit);
  };
  visit(declaration.getSourceFile());
  return count;
}

/**
 * Walks the value as it is built: the literal, callbacks it calls, and the initialisers of consts it
 * names. Methods (functions held as property values, or consts holding a function) are skipped: they
 * run later, on their own inputs.
 */
function checkBuild(root: ts.Node, build: Build): void {
  const seen = new Set<ts.Node>();
  const visit = (node: ts.Node): void => {
    if (seen.has(node)) return;
    seen.add(node);
    if (isMethod(node)) return;
    if (ts.isSpreadAssignment(node) || (ts.isSpreadElement(node) && ts.isArrayLiteralExpression(node.parent))) checkSpreadSource(node.expression, build);
    if (isCopyOfOuterParameter(node, build)) build.report(node, "mint gets a value built by copying a parameter's elements (map, slice, …)");
    const initializer = ts.isIdentifier(node) && isReference(node) ? constInitializer(resolve(node)) : undefined;
    if (initializer && !ts.isFunctionLike(strip(initializer))) visit(initializer);
    ts.forEachChild(node, visit);
  };
  visit(root);
}

function isCopyOfOuterParameter(node: ts.Node, build: Build): boolean {
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression) || !COPYING_METHODS.has(node.expression.name.text)) return false;
  const root = rootIdentifier(node.expression.expression);
  const declaration = root && resolve(root);
  return declaration !== undefined && build.outer.has(declaration);
}

function constInitializer(declaration: ts.Declaration | undefined): ts.Expression | undefined {
  return declaration && ts.isVariableDeclaration(declaration) && isConst(declaration) ? declaration.initializer : undefined;
}

/** A function that is the value of a property, or a method declaration: behaviour, not data. */
function isMethod(node: ts.Node): boolean {
  if (ts.isMethodDeclaration(node) || ts.isGetAccessorDeclaration(node) || ts.isSetAccessorDeclaration(node)) return true;
  if (!ts.isArrowFunction(node) && !ts.isFunctionExpression(node)) return false;
  let child: ts.Node = node;
  while (ts.isParenthesizedExpression(child.parent) || ts.isAsExpression(child.parent) || ts.isSatisfiesExpression(child.parent)) child = child.parent;
  return ts.isPropertyAssignment(child.parent) && child.parent.initializer === child;
}

const SPREAD_PROBLEM = "mint gets a literal that spreads a parameter or a module-level let/var";

/** A spread source is clean when it is a literal, or every value it can evaluate to is clean. */
function checkSpreadSource(expression: ts.Expression, build: Build): void {
  const value = strip(expression);
  if (ts.isObjectLiteralExpression(value) || ts.isArrayLiteralExpression(value)) {
    if (ts.isArrayLiteralExpression(value) && value.elements.some((element) => !ts.isSpreadElement(element) && isTainted(element, build))) build.report(value, SPREAD_PROBLEM);
    return;
  }
  if (ts.isConditionalExpression(value)) {
    checkSpreadSource(value.whenTrue, build);
    checkSpreadSource(value.whenFalse, build);
    return;
  }
  if (ts.isBinaryExpression(value)) {
    const operator = value.operatorToken.kind;
    const either = operator === ts.SyntaxKind.QuestionQuestionToken || operator === ts.SyntaxKind.BarBarToken;
    if (either) checkSpreadSource(value.left, build);
    if (either || operator === ts.SyntaxKind.AmpersandAmpersandToken || operator === ts.SyntaxKind.CommaToken) {
      checkSpreadSource(value.right, build);
      return;
    }
  }
  if (isTainted(value, build)) build.report(value, SPREAD_PROBLEM);
}

/** True when any reference inside `node` is an outer parameter or a module-level let/var, following local consts. */
function isTainted(node: ts.Node, build: Build, seen: Set<ts.Node> = new Set()): boolean {
  if (seen.has(node)) return false;
  seen.add(node);
  if (ts.isIdentifier(node) && isReference(node)) {
    const declaration = resolve(node);
    if ((declaration && build.outer.has(declaration)) || isModuleMutable(declaration)) return true;
    const initializer = constInitializer(declaration);
    if (initializer) return isTainted(initializer, build, seen);
  }
  return ts.forEachChild(node, (child) => (isTainted(child, build, seen) ? true : undefined)) ?? false;
}

function isModuleMutable(declaration: ts.Declaration | undefined): boolean {
  if (!declaration || !ts.isVariableDeclaration(declaration) || isConst(declaration)) return false;
  const statement = declaration.parent.parent;
  return ts.isVariableStatement(statement) && ts.isSourceFile(statement.parent);
}

/** An identifier that refers to a binding, not a property or member name (`o.leases`, `{ leases: 1 }`, `leases: number`). */
function isReference(node: ts.Identifier): boolean {
  const parent = node.parent;
  if (ts.isPropertyAccessExpression(parent)) return parent.expression === node;
  if (ts.isQualifiedName(parent)) return parent.left === node;
  const named =
    ts.isPropertyAssignment(parent) ||
    ts.isPropertySignature(parent) ||
    ts.isPropertyDeclaration(parent) ||
    ts.isMethodDeclaration(parent) ||
    ts.isMethodSignature(parent) ||
    ts.isGetAccessorDeclaration(parent) ||
    ts.isSetAccessorDeclaration(parent) ||
    ts.isEnumMember(parent);
  if (named) return parent.name !== node;
  if (ts.isBindingElement(parent) && parent.propertyName === node) return false;
  // `export { local }` and `export { local as name }` refer to the local binding.
  if (ts.isExportSpecifier(parent)) return (parent.propertyName ?? parent.name) === node;
  return !ts.isImportSpecifier(parent);
}

function strip(expression: ts.Expression): ts.Expression {
  let current = expression;
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isTypeAssertionExpression(current) ||
    ts.isSatisfiesExpression(current) ||
    ts.isNonNullExpression(current)
  ) {
    current = current.expression;
  }
  return current;
}

function rootIdentifier(expression: ts.Expression): ts.Identifier | undefined {
  let current = strip(expression);
  while (ts.isPropertyAccessExpression(current) || ts.isElementAccessExpression(current)) current = strip(current.expression);
  return ts.isIdentifier(current) ? current : undefined;
}

function isConst(declaration: ts.VariableDeclaration): boolean {
  return ts.isVariableDeclarationList(declaration.parent) && (declaration.parent.flags & ts.NodeFlags.Const) !== 0;
}

/**
 * The nearest declaration of `name` in its enclosing scopes: a parameter (destructured ones included)
 * of an enclosing function, or a variable declared directly in an enclosing block or the file.
 */
function resolve(name: ts.Identifier): ts.Declaration | undefined {
  for (let scope: ts.Node | undefined = name.parent; scope; scope = scope.parent) {
    if (ts.isFunctionLike(scope)) {
      const parameter = scope.parameters.flatMap((p) => bindings(p.name, p, true)).find((b) => b.name === name.text);
      if (parameter) return parameter.declaration;
    }
    if (ts.isBlock(scope) || ts.isSourceFile(scope)) {
      const local = scope.statements.filter(ts.isVariableStatement).flatMap((statement) =>
        statement.declarationList.declarations.flatMap((declaration) => bindings(declaration.name, declaration, false)),
      );
      const found = local.find((b) => b.name === name.text);
      if (found) return found.declaration;
    }
  }
  return undefined;
}

interface Binding {
  readonly name: string;
  readonly declaration: ts.Declaration;
}

/**
 * Names a binding pattern introduces. Every name of a parameter maps to the parameter; a destructured
 * local maps to its BindingElement (never to the declaration, whose initializer is not its value).
 */
function bindings(name: ts.BindingName, declaration: ts.Declaration, isParameter: boolean): Binding[] {
  if (ts.isIdentifier(name)) return [{ name: name.text, declaration }];
  return name.elements.flatMap((element) => {
    if (!ts.isBindingElement(element)) return [];
    return bindings(element.name, isParameter ? declaration : element, isParameter);
  });
}
