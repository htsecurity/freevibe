/**
 * The spend meter on the wire (web spec §8.8, P74, P77): when a turn ends the project's status frame carries
 * what it spent and the cap, so the cost chip and the status line show `~$spent / $cap` (the TUI's footer
 * redraws after every turn). A priced model on a scripted upstream; no network, no paid call.
 */
import { afterEach, describe, expect, it } from "vitest";
import { clearLiveModelPrices, registerLiveModelPrice } from "../src/agent/orchestrator/pricing.js";
import type { WireFrame } from "../src/web/protocol.js";
import { apiRig } from "./helpers/web-api.js";
import { jsonOf } from "./helpers/raw-http.js";
import { MODEL, scripted } from "./helpers/web-hub.js";

const cleanup: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

const turnEnd = (frame: WireFrame): boolean => frame.e.type === "agent" && (frame.e.event as { type?: string } | undefined)?.type === "turn-end";

describe("status after a turn", () => {
  it("carries the session's spend and cap once the turn ends", async () => {
    // $1 per answer: 7 + 3 tokens at $100 000 per 1M.
    const price = { inputPer1M: 100_000, outputPer1M: 100_000, isFree: false, quality: 3, speed: 3, supportsEffort: false };
    for (const ref of [MODEL, "alpha/mock"]) registerLiveModelPrice(ref, price);
    cleanup.push(() => clearLiveModelPrices());
    const made = await apiRig({ reply: scripted([]) });
    cleanup.push(made.close);
    const pid = await made.openTrusted("proyectos/app");
    expect((await made.send("PUT", `/app/api/projects/${pid}/budget`, { usd: 5 })).status).toBe(200);
    const { lastSeq } = jsonOf(await made.get(`/app/api/projects/${pid}/state`)).data as { lastSeq: number };
    const events = made.stream(`/app/api/projects/${pid}/events`, lastSeq);
    expect((await made.send("POST", `/app/api/projects/${pid}/input`, { text: "hola", clientMsgId: "m1" })).status).toBe(202);
    const end = await events.next(turnEnd);
    const after = await events.next((frame) => frame.seq > end.seq - 1 && frame.e.type === "status" && (frame.e.status as { sessionCostUsd?: number }).sessionCostUsd === 1);
    expect(after.e.status).toMatchObject({ sessionCostUsd: 1, budgetUsd: 5 });
    events.close();
  });
});
