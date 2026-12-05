/**
 * Runtime minting proof for the sandbox brands (types.ts header, layer 1).
 *
 * Threat model (types.ts header): this file defends against ACCIDENTAL fail-open wiring by a later
 * slice and against anything deserialised from model or tool output; it does not stop DELIBERATE
 * forgery by code in src/, which could import child_process anyway. The static rules around it
 * (eslint cast ban, tests/sandbox-arch.test.ts) are defence in depth, not a boundary.
 *
 * Each minting module (probe.ts, executor.ts, review-view.ts; tests/helpers/fake-sandbox-executor.ts
 * for tests) calls createMintRegistry() once, binds the result to a module-level const it never
 * exports, and exports only `isMinted` as its MintedCheck. There is no exported register function:
 * only the minter holds its registry's mint. Only those four files and tests/sandbox-minted.test.ts
 * may import createMintRegistry (arch rule r); every other file may import isGenuineMintedCheck and
 * the types. A minter exports only `isMinted` plus producers that build the value from their own
 * evidence (a probe's results, a human review), never a function that mints an object its caller
 * supplies (arch rule g checks the syntactic part; review covers the rest).
 *
 * `mint` first validates the whole value, then deep-freezes it and records it in a WeakSet, so a
 * refused value is left exactly as the caller had it. `isMinted` is true only for that exact object
 * while it is frozen, so in-place writes throw (ESM is strict mode) and every copy (spread,
 * structuredClone, JSON round-trip, a look-alike) is refused. `isMinted` never throws.
 *
 * The walk covers own properties only (string and symbol keys, enumerable or not), recursively
 * through objects, arrays and functions (a function's own data properties, its `prototype` object
 * included). Already-frozen objects are walked anyway, so a shallow-frozen child cannot hide a
 * mutable grandchild; a visited set stops cycles.
 *
 * Consequences for minters (mint throws a TypeError, at any depth, for each of these):
 * - Objects must have Object.prototype, Array.prototype or null as prototype (no class instances),
 *   and Array.prototype only for a real array. Prototypes are shared and writable, so behaviour that
 *   depended on them could change after minting.
 * - No internal-slot objects whatever their prototype (Map, Set, WeakMap, Date, RegExp, Promise,
 *   ArrayBuffer, typed arrays, DataView, boxed primitives, arguments objects, iterators):
 *   Object.freeze does not reach internal slots, so `Map.prototype.set.call(m, …)` could still change
 *   one after minting, and freezing a typed array throws half-way.
 * - Functions must have Function.prototype or the async function prototype (no generators, no
 *   subclass constructors, no function with a custom prototype), for the same reason.
 * - No accessor properties. A getter could answer differently after minting; methods are data
 *   properties holding functions, so nothing legitimate is lost.
 * - No proxies (node:util types.isProxy) and no module namespace objects: a proxy's handler can
 *   invent fields, fake its prototype or swap behaviour after minting, and a namespace cannot freeze.
 * - Methods are own-property closures. State that must change after minting (a lease turning lost,
 *   quiescence) lives in those closures, never in own properties.
 *
 * The built-ins this file relies on are captured once when it loads, so patching them later (for
 * example WeakSet.prototype.has, Object.isFrozen or Reflect.ownKeys) changes nothing here. Code that
 * can patch built-ins before this module loads already controls the process and is out of scope.
 *
 * isGenuineMintedCheck is the runtime half of MintedCheck's nominal type: true only for an isMinted
 * that createMintRegistry() made (each is frozen and recorded in a captured WeakSet). The types cannot
 * stop a real check being laundered into an always-true function of its type (Object.assign, a Proxy,
 * bind, a generic, a type guard), and no static rule looks for that, so CreateSandboxCommandAutoApproval
 * and CreateApplyChanges implementations assert it on every injected check (types.ts), and S4 and S22
 * test that with the fake helper's non-genuine checks. It does not tell registries apart; the
 * allow-list (rule r) is what keeps a non-minter from making a genuine check of its own.
 *
 * This file holds the one assertion that attaches the MintedCheck brand to a working check (types.ts;
 * the fake helper casts only never-true, non-genuine test checks); it mints no sandbox brand itself,
 * so it is in no sandbox minter allow-list.
 */
import { types } from "node:util";
import type { IsAny, MintedCheck } from "./types.js";

const { apply, getOwnPropertyDescriptor, getPrototypeOf, ownKeys } = Reflect;
const { freeze, hasOwn, isFrozen } = Object;
const { isArray } = Array;
const { isModuleNamespaceObject, isProxy } = types;
/** Objects whose state lives in internal slots, which Object.freeze does not reach. */
const INTERNAL_SLOT_TESTS: readonly ((value: unknown) => boolean)[] = [
  types.isMap,
  types.isSet,
  types.isWeakMap,
  types.isWeakSet,
  types.isDate,
  types.isRegExp,
  types.isPromise,
  types.isAnyArrayBuffer,
  types.isArrayBufferView,
  types.isBoxedPrimitive,
  types.isArgumentsObject,
  types.isGeneratorObject,
  types.isMapIterator,
  types.isSetIterator,
  types.isExternal,
];
const INTERNAL_SLOT_TEST_COUNT = INTERNAL_SLOT_TESTS.length;
const SafeWeakSet = WeakSet;
const { add: weakSetAdd, has: weakSetHas } = WeakSet.prototype;
const OBJECT_PROTOTYPE = Object.prototype;
const ARRAY_PROTOTYPE = Array.prototype;
const FUNCTION_PROTOTYPE = Function.prototype;
const ASYNC_FUNCTION_PROTOTYPE = getPrototypeOf(async () => undefined);

export interface MintRegistry<T extends object> {
  /** Validates, deep-freezes and records `value`. Never export or pass this on: it is the minter's private capability. */
  readonly mint: (value: T) => T;
  /** True only for an object this registry minted, still frozen; never throws. Export this as the MintedCheck. */
  readonly isMinted: MintedCheck<T>;
}

/** What createMintRegistry<any>() returns: no isMinted and no mint, so a registry of `any` checks and mints nothing. */
export interface AnyRegistryRefused {
  readonly anyIsRefused?: never;
}

const weakAdd = (set: WeakSet<object>, value: object): void => {
  apply(weakSetAdd, set, [value]);
};
const weakHas = (set: WeakSet<object>, value: object): boolean => apply(weakSetHas, set, [value]) === true;
const isObjectLike = (value: unknown): value is object => (typeof value === "object" && value !== null) || typeof value === "function";

function hasInternalSlots(node: object): boolean {
  for (let index = 0; index < INTERNAL_SLOT_TEST_COUNT; index += 1) {
    const test = INTERNAL_SLOT_TESTS[index];
    if (test !== undefined && test(node)) return true;
  }
  return false;
}

function assertMintable(node: object): void {
  if (isProxy(node) || isModuleNamespaceObject(node)) throw new TypeError("Proxies and module namespaces cannot be minted.");
  if (hasInternalSlots(node)) throw new TypeError("Objects with internal slots (Map, Set, Date, typed arrays, …) cannot be minted.");
  const proto = getPrototypeOf(node);
  const plain =
    typeof node === "function"
      ? proto === FUNCTION_PROTOTYPE || proto === ASYNC_FUNCTION_PROTOTYPE
      : (proto === ARRAY_PROTOTYPE) === isArray(node) && (proto === OBJECT_PROTOTYPE || proto === ARRAY_PROTOTYPE || proto === null);
  if (!plain) throw new TypeError("Only plain objects, arrays and plain or async functions can be minted.");
}

/** Visits every object and function reachable through own data properties; throws on anything mint refuses. */
function walk(root: unknown, visit: (node: object) => void): void {
  const seen = new SafeWeakSet<object>();
  const step = (value: unknown): void => {
    if (!isObjectLike(value) || weakHas(seen, value)) return;
    weakAdd(seen, value);
    assertMintable(value);
    visit(value);
    const keys = ownKeys(value);
    for (let index = 0; index < keys.length; index += 1) {
      const key = keys[index];
      const descriptor = key === undefined ? undefined : getOwnPropertyDescriptor(value, key);
      if (descriptor === undefined) continue;
      if (hasOwn(descriptor, "get") || hasOwn(descriptor, "set")) throw new TypeError("Accessor properties cannot be minted.");
      step(descriptor.value);
    }
  };
  step(root);
}

const ignore = (): void => undefined;
const freezeNode = (node: object): void => {
  if (!isFrozen(node)) freeze(node);
};

/** Every isMinted createMintRegistry() made; isGenuineMintedCheck reads it. */
const genuineChecks = new SafeWeakSet<object>();

/** True only for an isMinted that createMintRegistry() made, never for a wrapper, proxy, bound copy or look-alike; never throws. */
export function isGenuineMintedCheck(value: unknown): boolean {
  return isObjectLike(value) && !isProxy(value) && weakHas(genuineChecks, value);
}

/** One registry per brand, created and held by that brand's minting module. For `any` it returns a type with nothing to use. */
export function createMintRegistry<T extends object>(): IsAny<T> extends true ? AnyRegistryRefused : MintRegistry<T>;
export function createMintRegistry<T extends object>(): MintRegistry<T> | AnyRegistryRefused {
  const minted = new SafeWeakSet<object>();
  const mint = (value: T): T => {
    walk(value, ignore);
    walk(value, freezeNode);
    weakAdd(minted, value);
    return value;
  };
  // The one assertion that attaches the MintedCheck brand (types.ts); no other file may make one.
  const isMinted = ((value: unknown): value is T =>
    isObjectLike(value) && !isProxy(value) && weakHas(minted, value) && isFrozen(value)) as MintedCheck<T>;
  freeze(isMinted);
  weakAdd(genuineChecks, isMinted);
  return { mint, isMinted };
}
