import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ParallelReview, PAIR_DURATION, PAIR_LEASE } from "../src/guardian/parallel.js";
import type { Scan } from "../src/guardian/monitor.js";
import type { ParallelPlan } from "../src/guardian/protocol.js";

function change(revision: number, patch: string, extra: Partial<Scan> = {}): Scan {
  return { revision, watched: 2, skipped: 0, total: patch ? 1 : 0, partial: false, changes: [], findings: [],
    patch, truncated: false, ...extra };
}
function deferred() {
  let reply!: (s: string) => void;
  let fail!: (e: Error) => void;
  const promise = new Promise<string>((resolve, reject) => { reply = resolve; fail = reject; });
  return { promise, reply, fail };
}

describe("parallel review is bounded and does not block the author", () => {
  let scan: Scan;
  let session: boolean;
  let allowed: boolean;
  let work: ParallelReview;
  const calls: Array<ReturnType<typeof deferred> & { text: string; signal: AbortSignal }> = [];
  const start = (plan: Partial<ParallelPlan> = {}) => new ParallelReview({
    reviewer: "claude", limit: 3, lang: "es", goal: "Entrega gratuita", ...plan,
  }, {
    read: async () => scan,
    canSend: async () => allowed,
    connected: () => session,
    redact: s => s.replaceAll("PRIVATE", "[redacted]"),
    review: (text, signal) => {
      const job = { text, signal, ...deferred() };
      calls.push(job);
      return job.promise;
    },
  }, scan);
  beforeEach(() => {
    vi.useFakeTimers();
    session = allowed = true;
    scan = change(0, "");
    calls.length = 0;
    work = start();
  });
  afterEach(() => { work.close(); vi.useRealTimers(); });
  const advance = (n: number) => vi.advanceTimersByTimeAsync(n);
  const started = async () => {
    scan = change(1, "A.json\n+1 first");
    await advance(6_000);
    expect(calls).toHaveLength(1);
    expect(work.status()).toMatchObject({ phase: "reviewing", reviewing: 1, used: 1 });
  };
  it("observes saves in the background, coalesces them and sends even with zero local findings", async () => {
    await advance(5_000);
    expect(calls).toHaveLength(0);
    scan = change(1, "draft");
    await advance(4_000);
    scan = change(2, "edited");
    await advance(3_000);
    expect(calls).toHaveLength(0);
    expect(work.status()).toMatchObject({ phase: "queued", queued: 2 });
    await advance(2_000);
    expect(calls[0]?.text).toContain("Entrega gratuita");
    expect(calls[0]?.text).toContain("edited");
    expect(calls[0]?.text).not.toContain("draft");
    calls[0]?.reply("done PRIVATE");
    await advance(0);
    expect(work.status().result?.text).toBe("done [redacted]");
    scan = change(3, "edited");
    await advance(20_000);
    expect(work.status()).toMatchObject({ phase: "ready", result: { revision: 3 } });
    expect(calls).toHaveLength(1);
  });

  it("keeps reading during a model call, labels the old response and picks only the latest edits", async () => {
    await started();
    scan = change(2, "skip me");
    await advance(2_000);
    scan = change(3, "take me");
    await advance(8_000);
    expect(work.snapshot.revision).toBe(3);
    expect(work.status()).toMatchObject({ reviewing: 1, queued: 3 });
    expect(calls).toHaveLength(1);
    calls[0]?.reply("old");
    await advance(0);
    expect(work.status()).toMatchObject({ phase: "queued", result: { revision: 1, text: "old" } });
    await advance(2_000);
    expect(calls[1]?.text).toContain("take me");
    expect(calls[1]?.text).not.toContain("skip me");
    calls[1]?.reply("new");
    await advance(0);
    expect(work.status()).toMatchObject({ phase: "ready", result: { revision: 3, text: "new", number: 2 } });
    scan = change(4, "A.json\n+1 first");
    await advance(6_000);
    expect(work.status().result).toEqual({ revision: 4, number: 1, text: "old" });
    expect(calls).toHaveLength(2);
  });

  it("does not starve under continuous edits, respects the interval and the approved hard cap", async () => {
    for(let i=1;i<=29;i++){
      scan = change(i,"change "+i);
      await advance(2_000);
      calls.at(-1)?.reply("ok");
      if(i===10) expect(calls).toHaveLength(0);
      if(i===11) expect(calls).toHaveLength(1);
    }
    await advance(16_000);
    expect(calls).toHaveLength(3);
    calls.at(-1)?.reply("done");
    scan = change(60,"after limit");
    await advance(0);
    await work.scan();
    expect(work.status().phase).toBe("exhausted");
    expect(work.resume()).toBe(false);
    expect(calls).toHaveLength(3);
  });

  it("does not spend on a reverted change, a truncated sample, hidden secrets or out-of-scope edits", async () => {
    scan = change(1, "unstable");
    await advance(2_000);
    scan = change(2, "");
    await advance(8_000);
    expect(work.status().phase).toBe("waiting");
    for (const [next,why] of [
      [change(3, "partial", {truncated:true}),"incomplete"],
      [change(4, "PRIVATE"),"sensitive"],
      [change(5, "x\n+1 [redacted]"),"sensitive"],
      [change(6, "outside", {findings:[{rule:"outside-scope",path:"other.js",severity:"warning"}]}),"outside"],
    ] as const) {
      scan = next;
      await advance(8_000);
      expect(work.status()).toMatchObject({phase:"blocked", blocked:why});
    }
    expect(calls).toHaveLength(0);
    scan = change(7,"safe");
    await advance(6_000);
    expect(calls).toHaveLength(1);
  });

  it("drops queued work on a name-only or line-ending change and uses no attempts",async()=>{
    scan=change(1,"real edit");
    await advance(2_000);
    expect(work.status().phase).toBe("queued");
    scan=change(2,'\n"cart.js"\n',{changes:[{path:"cart.js",kind:"edit",added:0,removed:0}]});
    await advance(30_000);
    expect(calls).toHaveLength(0);
    expect(work.status()).toMatchObject({phase:"waiting",used:0});
  });

  it("lets a user pause immediately, rejects late replies and resumes within the remaining allowance", async () => {
    await started();
    work.pause();
    expect(calls[0]?.signal.aborted).toBe(true);
    calls[0]?.reply("must not surface");
    await advance(12_000);
    expect(work.status().result).toBeUndefined();
    expect(work.status()).toMatchObject({phase:"paused",used:1});
    scan = change(2,"new");
    expect(work.resume()).toBe(true);
    await advance(6_000);
    expect(calls).toHaveLength(2);
    work.close();
    expect(calls[1]?.signal.aborted).toBe(true);
    calls[1]?.reply("closed");
    await advance(0);
    expect(work.status().result).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("suspends on failure without retrying or guessing that a partial answer was successful", async () => {
    await started();
    calls[0]?.fail(new Error("provider"));
    await advance(30_000);
    expect(work.status()).toMatchObject({phase:"failed",used:1});
    expect(calls).toHaveLength(1);
    allowed = false;
    expect(work.resume()).toBe(true);
    await advance(6_000);
    expect(calls).toHaveLength(1);
    expect(work.status().phase).toBe("failed");
  });

  it("requires a fresh browser lease and a live session, independent of the model timeout", async () => {
    await started();
    session=false;
    await advance(2_000);
    expect(calls[0]?.signal.aborted).toBe(true);
    expect(work.status()).toMatchObject({phase:"paused",blocked:"disconnected"});
    expect(work.resume()).toBe(false);
    work.close();
    session=true;
    work=start();
    await advance(PAIR_LEASE);
    expect(work.status().phase).toBe("paused");
    work.pulse();
    expect(work.status().phase).toBe("paused");
    await advance(PAIR_DURATION);
    expect(work.resume()).toBe(false);
    expect(work.status().phase).toBe("expired");
  });

  it("expires even with a continuously connected client", async () => {
    for(let i=0;i<30;i++){
      await advance(60_000);
      work.pulse();
    }
    expect(work.status().phase).toBe("expired");
    expect(calls).toHaveLength(0);
  });
});
