import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { GuardedReader } from "../src/agent/client/transport.js";

/**
 * A long answer must not keep its chunks alive while it is still being read: each read has to
 * leave nothing behind once its value is handed out. Checked with a real full GC (in-process,
 * through V8's flag), on WeakRefs to the chunks, while the reader, the signal and the stream are
 * all still open.
 */

setFlagsFromString("--expose-gc");
const gc = runInNewContext("gc") as () => void;

const CHUNKS = 48;
const CHUNK_BYTES = 256 * 1024;

const nextTask = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/** WeakRefs stay strong until the current job ends, so the collection runs between macrotasks. */
async function collect(): Promise<void> {
  await nextTask();
  gc();
  await nextTask();
}

/** A body that makes one fresh chunk per pull and never ends by itself. */
function endlessBody(): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({ pull: (controller) => controller.enqueue(new Uint8Array(CHUNK_BYTES)) }, { highWaterMark: 0 });
}

async function readAndForget(reader: GuardedReader, count: number): Promise<WeakRef<Uint8Array>[]> {
  const refs: WeakRef<Uint8Array>[] = [];
  for (let index = 0; index < count; index += 1) {
    const read = await reader.read();
    if (read.kind !== "data") throw new Error(`expected data, got ${read.kind}`);
    refs.push(new WeakRef(read.value));
    reader.progress();
  }
  return refs;
}

const alive = (refs: readonly WeakRef<Uint8Array>[]): number => refs.filter((ref) => ref.deref() !== undefined).length;

describe("GuardedReader memory", () => {
  it("the GC check is real: a held chunk survives, a dropped one is collected", async () => {
    const held = new Uint8Array(CHUNK_BYTES);
    const heldRef = new WeakRef(held);
    const droppedRef = new WeakRef(new Uint8Array(CHUNK_BYTES));
    await collect();
    expect(heldRef.deref()).toBe(held);
    expect(droppedRef.deref()).toBeUndefined();
  });

  it("lets every chunk already read be collected while the answer is still streaming", async () => {
    const controller = new AbortController();
    const reader = new GuardedReader(endlessBody(), controller.signal, 60_000);
    try {
      const refs = await readAndForget(reader, CHUNKS);
      await collect();
      // The last value may still sit in a register or a settled promise of the final read.
      expect(alive(refs)).toBeLessThanOrEqual(1);
      expect(controller.signal.aborted).toBe(false);
    } finally {
      reader.close();
    }
  });
});
