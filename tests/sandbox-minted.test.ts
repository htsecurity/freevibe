/**
 * Runtime minting proof (types.ts header, layer 3): a minted value is deeply frozen and listed in its
 * minter's WeakSet, so mutating it in place throws, and every copy (spread, structuredClone, JSON) is
 * refused. The fakes in tests/helpers/fake-sandbox-executor.ts mint through the same registry.
 */
import { describe, expect, it } from "vitest";
import { createMintRegistry, isGenuineMintedCheck } from "../src/agent/sandbox/minted.js";
import type { ExecOutcome, SandboxCommandAutoApproval, SandboxMintChecks } from "../src/agent/sandbox/types.js";
import {
  fakeNonGenuineExecutorCheck,
  fakeNonGenuineLeaseCheck,
  fakeNonGenuineSelectionCheck,
  fakeReviewedSelection,
  fakeSandboxExecutor,
  isMintedExecutor,
  isMintedLease,
  isMintedSelection,
} from "./helpers/fake-sandbox-executor.js";

/** An untyped write path, as `any` or a JS caller would have: no brand is named, so no cast is forged. */
const loose = (value: object): Record<string, unknown> => value as Record<string, unknown>;
const hostRun = async (): Promise<never> => {
  throw new Error("host run");
};
const ENTRY = { index: 0, path: "a.ts", kind: "modified", copySha256: "c", realSha256AtReview: "r" } as const;

describe("fake sandbox values are frozen when minted", () => {
  it("throws on an in-place write to the executor, its lease and nested fields, and keeps the original minted", () => {
    const fake = fakeSandboxExecutor();
    const originalRun = fake.executor.run;
    expect(Object.isFrozen(fake.executor)).toBe(true);
    expect(Object.isFrozen(fake.lease)).toBe(true);
    expect(() => {
      loose(fake.executor).run = hostRun;
    }).toThrow(TypeError);
    expect(() => {
      loose(fake.executor.lease).grade = "auto";
    }).toThrow(TypeError);
    expect(() => {
      loose(fake.lease).status = () => "active";
    }).toThrow(TypeError);
    const vm = fake.lease.vm;
    expect(vm).toBeDefined();
    expect(() => {
      if (vm) loose(vm).bootId = "other-boot";
    }).toThrow(TypeError);
    expect(() => Object.defineProperty(fake.executor, "projectRoot", { value: "/" })).toThrow(TypeError);
    expect(() => {
      delete loose(fake.executor).lease;
    }).toThrow(TypeError);
    expect(fake.executor.run).toBe(originalRun);
    expect(isMintedExecutor(fake.executor)).toBe(true);
    expect(isMintedLease(fake.executor.lease)).toBe(true);
  });

  it("captures caller-owned options when minting, so a later swap of options.outcome changes nothing", async () => {
    const answer = (output: string): ExecOutcome => ({
      kind: "ran",
      result: { exitCode: 0, timedOut: false, interrupted: false, output, droppedBytes: 0, ms: 1 },
    });
    const options: { outcome: () => ExecOutcome } = { outcome: () => answer("sandbox") };
    const fake = fakeSandboxExecutor(options);
    options.outcome = () => answer("host");
    const outcome = await fake.executor.run({ command: "x", cwd: "/", timeoutMs: 1, signal: new AbortController().signal });
    expect(outcome.kind === "ran" && outcome.result.output).toBe("sandbox");
  });

  it("still changes state kept in closures (lease lost, quiescence) after freezing", () => {
    const fake = fakeSandboxExecutor({ quiescent: false });
    fake.loseLease("vm-stopped");
    fake.setQuiescent(true);
    expect(fake.executor.lease.status()).toBe("lost");
    expect(fake.executor.quiescent()).toBe(true);
  });

  it("throws on a write to a selection, its entries array and an entry, and does not freeze the caller's entries", () => {
    const callerEntries = [{ ...ENTRY }];
    const selection = fakeReviewedSelection("sbx-test", callerEntries);
    expect(() => {
      loose(selection).sandboxId = "other";
    }).toThrow(TypeError);
    expect(() => {
      loose(selection.entries).length = 0;
    }).toThrow(TypeError);
    const [first] = selection.entries;
    expect(() => {
      if (first) loose(first).path = "../../.git/config";
    }).toThrow(TypeError);
    expect(isMintedSelection(selection)).toBe(true);
    expect(selection.entries[0]?.path).toBe("a.ts");
    expect(Object.isFrozen(callerEntries)).toBe(false);
    expect(Object.isFrozen(callerEntries[0])).toBe(false);
  });

  it("refuses spread, structuredClone and JSON copies of every fake", () => {
    const fake = fakeSandboxExecutor();
    const selection = fakeReviewedSelection("sbx-test", [{ ...ENTRY }]);
    // Spread through `object`, so the copy is not typed as a brand (rule c flags a branded spread).
    expect(isMintedExecutor({ ...(fake.executor as object) })).toBe(false);
    expect(isMintedLease({ ...(fake.lease as object) })).toBe(false);
    expect(isMintedSelection({ ...(selection as object) })).toBe(false);
    expect(isMintedExecutor(JSON.parse(JSON.stringify(fake.executor)))).toBe(false);
    expect(isMintedLease(JSON.parse(JSON.stringify(fake.lease)))).toBe(false);
    expect(isMintedSelection(JSON.parse(JSON.stringify(selection)))).toBe(false);
    expect(isMintedSelection(structuredClone(selection))).toBe(false);
    // The executor and lease hold functions, which structuredClone cannot copy at all.
    expect(() => structuredClone(fake.executor)).toThrow();
    expect(() => structuredClone(fake.lease)).toThrow();
  });

  it("refuses primitives, null, undefined and a plain look-alike", () => {
    const fake = fakeSandboxExecutor();
    const lookAlike = { kind: "sandbox", id: fake.executor.id, lease: fake.lease, run: hostRun };
    for (const value of [null, undefined, 0, "sandbox", true, Symbol("x"), lookAlike, Object.freeze({ ...lookAlike })]) {
      expect(isMintedExecutor(value)).toBe(false);
      expect(isMintedLease(value)).toBe(false);
      expect(isMintedSelection(value)).toBe(false);
    }
    // Each predicate accepts only its own brand.
    expect(isMintedLease(fake.executor)).toBe(false);
    expect(isMintedExecutor(fake.lease)).toBe(false);
  });
});

describe("createMintRegistry (src/agent/sandbox/minted.ts)", () => {
  interface Shape {
    readonly name: string;
    readonly nested: { readonly list: readonly { readonly n: number }[] };
  }

  it("deeply freezes own properties: nested objects, arrays, symbol keys and non-enumerable ones", () => {
    const registry = createMintRegistry<object>();
    const key = Symbol("hidden");
    const value = { a: { b: [{ c: 1 }] }, [key]: { d: 2 } };
    Object.defineProperty(value, "secret", { value: { e: 3 }, enumerable: false });
    const minted = registry.mint(value);
    expect(minted).toBe(value);
    expect(Object.isFrozen(value)).toBe(true);
    expect(Object.isFrozen(value.a)).toBe(true);
    expect(Object.isFrozen(value.a.b)).toBe(true);
    expect(Object.isFrozen(value.a.b[0])).toBe(true);
    expect(Object.isFrozen(value[key])).toBe(true);
    expect(Object.isFrozen(Object.getOwnPropertyDescriptor(value, "secret")?.value)).toBe(true);
    expect(registry.isMinted(value)).toBe(true);
  });

  it("refuses accessor properties at any depth, on objects and functions, without calling them", () => {
    let calls = 0;
    const getter = { get: () => ++calls, enumerable: true };
    const top = Object.defineProperty({}, "grade", getter);
    const deep = { lease: { inner: Object.defineProperty({}, "grade", getter) } };
    const setterOnly = { lease: Object.defineProperty({}, "grade", { set: () => undefined }) };
    const onFunction = { run: Object.defineProperty(() => 1, "meta", getter) };
    const registry = createMintRegistry<object>();
    for (const value of [top, deep, setterOnly, onFunction]) {
      expect(() => registry.mint(value)).toThrow(TypeError);
      expect(registry.isMinted(value)).toBe(false);
    }
    expect(calls).toBe(0);
  });

  it("walks into functions' own data properties and freezes them, the prototype object included", () => {
    function legacy(): number {
      return 1;
    }
    const run = Object.assign(() => 1, { meta: { cfg: { root: "/copy" } } });
    const value = { run, legacy };
    createMintRegistry<object>().mint(value);
    expect(Object.isFrozen(run)).toBe(true);
    expect(Object.isFrozen(run.meta)).toBe(true);
    expect(Object.isFrozen(run.meta.cfg)).toBe(true);
    expect(Object.isFrozen(legacy.prototype)).toBe(true);
  });

  it("refuses functions whose prototype is not a standard function prototype", () => {
    const registry = createMintRegistry<object>();
    const custom = Object.setPrototypeOf(() => 1, { describe: () => "orig" });
    function* generator(): Generator<number> {
      yield 1;
    }
    class Base {
      label(): string {
        return "base";
      }
    }
    class Derived extends Base {}
    for (const fn of [custom, generator, Derived]) expect(() => registry.mint({ fn })).toThrow(TypeError);
    // Plain, async and bound functions and classes without a parent are fine.
    expect(() => registry.mint({ a: () => 1, b: async () => 1, c: function named() {}.bind(null), d: Base })).not.toThrow();
  });

  it("walks into an already-frozen object, so a shallow freeze cannot hide a mutable child", () => {
    const inner = { mutable: true };
    const value = Object.freeze({ inner });
    createMintRegistry<object>().mint(value);
    expect(Object.isFrozen(inner)).toBe(true);
  });

  it("terminates on cycles", () => {
    const a: { self?: unknown; b?: { a?: unknown } } = {};
    a.self = a;
    a.b = { a };
    const registry = createMintRegistry<object>();
    registry.mint(a);
    expect(Object.isFrozen(a.b)).toBe(true);
    expect(registry.isMinted(a)).toBe(true);
  });

  it("throws on writes in ESM strict mode and keeps the original minted", () => {
    const registry = createMintRegistry<Shape>();
    const minted = registry.mint({ name: "x", nested: { list: [{ n: 1 }] } });
    expect(() => {
      loose(minted).name = "y";
    }).toThrow(TypeError);
    expect(() => {
      const first = minted.nested.list[0];
      if (first) loose(first).n = 2;
    }).toThrow(TypeError);
    expect(minted.name).toBe("x");
    expect(registry.isMinted(minted)).toBe(true);
  });

  it("refuses copies, primitives, null, look-alikes and values another registry minted", () => {
    const registry = createMintRegistry<Shape>();
    const other = createMintRegistry<Shape>();
    const minted = registry.mint({ name: "x", nested: { list: [] } });
    const foreign = other.mint({ name: "x", nested: { list: [] } });
    expect(registry.isMinted({ ...minted })).toBe(false);
    expect(registry.isMinted(structuredClone(minted))).toBe(false);
    expect(registry.isMinted(JSON.parse(JSON.stringify(minted)))).toBe(false);
    expect(registry.isMinted(Object.freeze({ name: "x", nested: Object.freeze({ list: [] }) }))).toBe(false);
    expect(registry.isMinted(foreign)).toBe(false);
    expect(other.isMinted(minted)).toBe(false);
    for (const value of [null, undefined, 0, 1n, "x", false, Symbol("x")]) expect(registry.isMinted(value)).toBe(false);
  });

  it("keeps closure state working after the freeze", () => {
    interface Lease {
      readonly tier: string;
      readonly lose: () => void;
      readonly status: () => "active" | "lost";
    }
    let lost = false;
    const registry = createMintRegistry<Lease>();
    const lease = registry.mint({
      tier: "vm-dedicated",
      lose: () => {
        lost = true;
      },
      status: () => (lost ? "lost" : "active"),
    });
    lease.lose();
    expect(lease.status()).toBe("lost");
    expect(registry.isMinted(lease)).toBe(true);
    expect(() => {
      loose(lease).tier = "container-shared-vm";
    }).toThrow(TypeError);
  });

  it("refuses to mint class instances and objects with internal slots, at any depth", () => {
    // Prototypes are shared and writable and Object.freeze does not reach internal slots, so a
    // minted value may hold plain objects, arrays and functions only (minted.ts).
    class Box {
      value(): number {
        return 1;
      }
    }
    const boxes = createMintRegistry<Box>();
    const box = new Box();
    expect(() => boxes.mint(box)).toThrow(TypeError);
    expect(boxes.isMinted(box)).toBe(false);
    const nested = createMintRegistry<{ readonly inner: unknown }>();
    for (const inner of [new Box(), new Map<string, string>(), new Set<string>(), new Date(0), new Uint8Array(1)]) {
      const value = { inner };
      expect(() => nested.mint(value)).toThrow(TypeError);
      expect(nested.isMinted(value)).toBe(false);
    }
    const plain = nested.mint({ inner: Object.assign(Object.create(null), { a: [1, { b: 2 }] }) });
    expect(nested.isMinted(plain)).toBe(true);
  });
});

describe("createMintRegistry refuses values freezing cannot pin down", () => {
  it("refuses a proxy at any depth, for objects and functions, even one faking a plain prototype", () => {
    const registry = createMintRegistry<object>();
    class Box {
      value(): string {
        return "orig";
      }
    }
    const faked = new Proxy(new Box(), { getPrototypeOf: () => Object.prototype });
    const handler: ProxyHandler<object> = {};
    const values = [
      new Proxy({ tier: "container-shared-vm" }, handler),
      { lease: { inner: new Proxy({}, handler) } },
      { run: new Proxy(() => "sandbox", {}) },
      faked,
      [new Proxy([], {})],
    ];
    for (const value of values) {
      expect(() => registry.mint(value)).toThrow(TypeError);
      expect(registry.isMinted(value)).toBe(false);
    }
  });

  it("answers false, never throws, for a revoked proxy and for any other input", () => {
    const registry = createMintRegistry<object>();
    const { proxy, revoke } = Proxy.revocable({ a: 1 }, {});
    expect(() => registry.mint(proxy)).toThrow(TypeError);
    revoke();
    expect(() => registry.mint({ inner: proxy })).toThrow(TypeError);
    const fn = Proxy.revocable(() => 1, {});
    fn.revoke();
    for (const value of [proxy, fn.proxy, { inner: proxy }, null, undefined, 1, "x", Symbol("x")]) {
      expect(registry.isMinted(value)).toBe(false);
    }
  });

  it("refuses a module namespace object (frozen-looking, but it cannot be frozen)", async () => {
    const namespace: object = await import("../src/agent/sandbox/minted.js");
    expect(() => createMintRegistry<object>().mint({ namespace })).toThrow(TypeError);
  });

  it("validates the whole value before freezing, so a refused mint leaves the caller's object untouched", () => {
    const registry = createMintRegistry<object>();
    const first = { x: 1 };
    const value = { first, nested: { deep: { y: 2 } }, last: new Map<string, string>() };
    expect(() => registry.mint(value)).toThrow(TypeError);
    expect(Object.isFrozen(value)).toBe(false);
    expect(Object.isFrozen(first)).toBe(false);
    expect(Object.isFrozen(value.nested.deep)).toBe(false);
    expect(registry.isMinted(value)).toBe(false);
  });
});

describe("createMintRegistry refuses internal-slot objects whatever their prototype", () => {
  it("refuses a Map, a typed array and other internal-slot objects disguised with a plain prototype", () => {
    const registry = createMintRegistry<object>();
    const disguised = [
      Object.setPrototypeOf(new Map([["k", "v"]]), Object.prototype),
      Object.setPrototypeOf(new Set(["v"]), null),
      Object.setPrototypeOf(new WeakMap(), Object.prototype),
      Object.setPrototypeOf(new Date(0), Object.prototype),
      Object.setPrototypeOf(/x/, Object.prototype),
      Object.setPrototypeOf(Promise.resolve(1), Object.prototype),
      Object.setPrototypeOf(new ArrayBuffer(1), Object.prototype),
      Object.setPrototypeOf(new DataView(new ArrayBuffer(1)), Object.prototype),
      Object.setPrototypeOf(Object(1), Object.prototype),
      Object.setPrototypeOf(new Uint8Array(1), Array.prototype),
      Object.setPrototypeOf({ length: 0 }, Array.prototype),
    ];
    for (const inner of disguised) {
      expect(() => registry.mint({ inner })).toThrow(TypeError);
    }
  });

  it("refuses a disguised typed array during validation, so nothing of the caller's value is frozen", () => {
    const registry = createMintRegistry<object>();
    const sibling = { b: 1 };
    const outer = { sibling, t: Object.setPrototypeOf(new Uint8Array(1), Array.prototype) };
    expect(() => registry.mint(outer)).toThrow(/internal slots/);
    expect(Object.isFrozen(outer)).toBe(false);
    expect(Object.isFrozen(sibling)).toBe(false);
  });
});

describe("isGenuineMintedCheck (the runtime backstop the Create* factories assert)", () => {
  it("is true only for a registry's own isMinted, never for a laundered copy of it", () => {
    const registry = createMintRegistry<{ readonly n: number }>();
    expect(isGenuineMintedCheck(registry.isMinted)).toBe(true);
    expect(isGenuineMintedCheck(isMintedExecutor)).toBe(true);
    expect(Object.isFrozen(registry.isMinted)).toBe(true);
    // Typed as a plain predicate; no static rule looks for these shapes, so this runtime check is what refuses them.
    const real: (value: unknown) => boolean = isMintedExecutor;
    const laundered: unknown[] = [
      Object.assign(() => true, real),
      new Proxy(real, { apply: () => true }),
      real.bind(null),
      (value: unknown) => real(value),
      Object.create(real),
      null,
      undefined,
      "isMinted",
    ];
    for (const value of laundered) expect(isGenuineMintedCheck(value)).toBe(false);
    const revoked = Proxy.revocable(real, {});
    revoked.revoke();
    expect(isGenuineMintedCheck(revoked.proxy)).toBe(false);
  });

  it("refuses the fake helper's sanctioned non-genuine checks, which are never true", () => {
    const { executor, lease } = fakeSandboxExecutor();
    const selection = fakeReviewedSelection("sbx-test", [ENTRY]);
    for (const check of [fakeNonGenuineExecutorCheck, fakeNonGenuineLeaseCheck, fakeNonGenuineSelectionCheck]) {
      expect(isGenuineMintedCheck(check)).toBe(false);
      for (const value of [executor, lease, selection, {}, null]) expect(check(value)).toBe(false);
    }
  });

  it("lets a factory written to the types.ts duty throw on a non-genuine check (the S4 and S22 test shape)", () => {
    // Stand-in for policy.ts (S4): assert every injected check before building anything.
    const createAutoApproval = (checks: SandboxMintChecks): SandboxCommandAutoApproval => {
      if (!isGenuineMintedCheck(checks.isMintedExecutor) || !isGenuineMintedCheck(checks.isMintedLease)) throw new TypeError("injected check is not genuine");
      return (context) => checks.isMintedExecutor(context.executor) && checks.isMintedLease(context.executor.lease);
    };
    expect(() => createAutoApproval({ isMintedExecutor, isMintedLease })).not.toThrow();
    expect(() => createAutoApproval({ isMintedExecutor: fakeNonGenuineExecutorCheck, isMintedLease })).toThrow(/not genuine/);
    expect(() => createAutoApproval({ isMintedExecutor, isMintedLease: fakeNonGenuineLeaseCheck })).toThrow(/not genuine/);
  });
});

describe("createMintRegistry uses built-ins captured at module load", () => {
  /** Swaps a property for the duration of `body`, then restores it. */
  function patched<O extends object, K extends keyof O>(owner: O, key: K, value: O[K], body: () => void): void {
    const original = owner[key];
    owner[key] = value;
    try {
      body();
    } finally {
      owner[key] = original;
    }
  }

  it("keeps freezing deeply when Reflect.ownKeys is patched during a mint", () => {
    let fake: ReturnType<typeof fakeSandboxExecutor> | undefined;
    patched(Reflect, "ownKeys", () => [], () => {
      fake = fakeSandboxExecutor();
    });
    const vm = fake?.lease.vm;
    expect(vm && Object.isFrozen(vm)).toBe(true);
  });

  it("refuses look-alikes when WeakSet.prototype.has and Object.isFrozen are patched to answer true", () => {
    const fake = fakeSandboxExecutor();
    patched(WeakSet.prototype, "has", () => true, () => {
      patched(Object, "isFrozen", () => true, () => {
        expect(isMintedExecutor({ kind: "sandbox", run: hostRun })).toBe(false);
        expect(isMintedLease({ grade: "auto" })).toBe(false);
        expect(isMintedSelection({ entries: [{ path: "../../.git/config" }] })).toBe(false);
        expect(isMintedExecutor(fake.executor)).toBe(true);
      });
    });
  });

  it("never hands its private WeakSet to a patched WeakSet.prototype.add", () => {
    const seen: WeakSet<object>[] = [];
    const original = WeakSet.prototype.add;
    patched(
      WeakSet.prototype,
      "add",
      function (this: WeakSet<object>, value: object) {
        seen.push(this);
        return original.call(this, value);
      },
      () => {
        fakeSandboxExecutor();
        fakeReviewedSelection("sbx-test", [{ ...ENTRY }]);
      },
    );
    expect(seen).toEqual([]);
  });
});
