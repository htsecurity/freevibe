/**
 * a5#8 (3): for the same saved state and live list, `-p` and the app (terminal and web) start on the same
 * coder, so the model a -p run uses is the one the app's header names. Without a key that is the optimizer's
 * pick among the keyless pool, never a router (a router is not `eligible`).
 *
 * a6#1 was tried here and withdrawn: starting on the pool's free router did not answer faster. Measured
 * 2026-12-10 about 07:00 with a scratch HOME, every `kilo-auto/free` request was served by the same
 * model the optimizer picks (usage log `served`), with the same 2 s / 25-50 s spread.
 */
import { describe, expect, it } from "vitest";
import { appStartCoder, headlessRoles, headlessSessionModel, type RoleState } from "../src/agent/orchestrator/session-roles.js";
import { loadCatalog } from "../src/catalog/load.js";
import type { Runtime } from "../src/lib/runtime.js";
import type { LiveModelInfo } from "../src/providers/live-catalog.js";
import { testConfig } from "./helpers/fixtures.js";

function keyless(ref: string, coding: number, extra: Partial<Pick<LiveModelInfo, "eligible" | "contextLength">> = {}): LiveModelInfo {
  const [providerId = "", ...rest] = ref.split("/");
  const modelId = rest.join("/");
  return {
    ref, providerId, providerName: providerId, modelId, displayName: modelId,
    inputPer1M: 0, outputPer1M: 0, isFree: true, contextLength: 1_000_000, supportsTools: true, isChinese: false,
    quality: coding, speed: 50, keyState: "keyless", vendor: modelId.split("/")[0] ?? providerId, general: coding, coding, confidence: 1, capabilitySource: "measured",
    isNew: false, expiresSoon: false, superseded: false, eligible: true, reasoning: true,
    ...extra,
  };
}

const BEST = keyless("kilo/meta/muse-ember-1.1:free", 62);
const POOL = [BEST, keyless("kilo/recursive/flint-v1.1:free", 41), keyless("kilo/kilo-auto/free", 8, { eligible: false, contextLength: 256_000 })];
const STATE: RoleState = { roleModels: {}, tierPreference: "balanced", effort: "medium" };

describe("start coder without a key (a5#8)", () => {
  it.each(["balanced", "free-first", "best-quality"] as const)("-p and the app agree for the same state and live list (%s)", async (tierPreference) => {
    const runtime = { catalog: await loadCatalog(), config: testConfig(), keys: {} } as unknown as Runtime;
    const input = { runtime, liveModels: POOL, state: { ...STATE, tierPreference } };
    const headless = headlessSessionModel({ ...input, projectModel: undefined });
    expect(headless).toBeDefined();
    expect(appStartCoder({ ...input, coder: headlessRoles(input).coder })).toBe(headless);
    expect(headless).toBe(BEST.ref);
  });

  it("with no live list (discovery failed), -p still starts on the catalog's free coder, not on the session alias whose first model may be gone", async () => {
    const runtime = { catalog: await loadCatalog(), config: testConfig(), keys: {} } as unknown as Runtime;
    const input = { runtime, liveModels: [], state: STATE };
    const coder = headlessRoles(input).coder;
    expect(coder).toBeDefined();
    expect(headlessSessionModel({ ...input, projectModel: undefined })).toBe(coder);
    expect(appStartCoder({ ...input, coder })).toBe(coder);
  });
});
