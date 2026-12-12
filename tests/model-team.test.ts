/**
 * One model for everything unless the model team is on (spec 2026-12-11, Task 1): the start model is a
 * free, tool-using, concrete model (never a provider-side router, never paid), the upgrade of a customised
 * 0.5 app.json keeps the team on and owes one notice, and routes other than Privado need the team.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { allowedWithoutTeam, catalogFreeRefs, singleModelRoles, teamOn } from "../src/agent/orchestrator/model-team.js";
import { singleStartModel, type RoleState } from "../src/agent/orchestrator/session-roles.js";
import { migrateModelTeam, readAppState, trustProject, updateAppState, type AppState } from "../src/app/app-state.js";
import { loadCatalog } from "../src/catalog/load.js";
import type { TargetContext } from "../src/gateway/targets.js";
import { freevibePaths } from "../src/lib/paths.js";
import type { LiveModelInfo } from "../src/providers/live-catalog.js";
import { testCatalog, testConfig } from "./helpers/fixtures.js";
import { createTempProject } from "./helpers/temp-project.js";

function live(ref: string, options: { readonly coding?: number; readonly supportsTools?: boolean; readonly free?: boolean } = {}): LiveModelInfo {
  const [providerId = "", ...rest] = ref.split("/");
  const modelId = rest.join("/");
  const free = options.free ?? true;
  const coding = options.coding ?? 40;
  return {
    ref, providerId, providerName: providerId, modelId, displayName: modelId,
    inputPer1M: free ? 0 : 3, outputPer1M: free ? 0 : 15, isFree: free, contextLength: 200_000, supportsTools: options.supportsTools ?? true, isChinese: false,
    quality: coding, speed: 50, keyState: "key", vendor: modelId.split("/")[0] ?? providerId, general: coding, coding, confidence: 1, capabilitySource: "measured",
    isNew: false, expiresSoon: false, superseded: false, eligible: true, reasoning: true,
  };
}
const paid = (ref: string): LiveModelInfo => live(ref, { coding: 90, free: false });

const runtime: TargetContext = { catalog: testCatalog({ alpha: "http://127.0.0.1:9/v1", beta: "http://127.0.0.1:9/v1" }), config: testConfig(), keys: {} };
const STATE: RoleState = { roleModels: {}, tierPreference: "balanced", effort: "medium" };
const input = { runtime, liveModels: [] as readonly LiveModelInfo[], state: STATE };

const BASE: AppState = {
  trustedFolders: {}, privacyAck: false, projectModels: {}, mode: "ask", ui: "auto", thinking: false, tierPreference: "balanced",
  effort: "medium", autoAdvisor: true, autoSubtasks: true, sandboxNetwork: "online", roleModels: {}, spanishOffered: false, modelTeam: false,
};
/** What the schema makes of `raw` before the migration (every default filled in). */
const parsed = (raw: Partial<AppState>): AppState => ({ ...BASE, ...raw });

describe("the single start model", () => {
  it("never starts on a provider-side router, even when it ranks first", () => {
    expect(singleStartModel({ ...input, liveModels: [live("kilo/kilo-auto/free", { coding: 90 }), live("kilo/acme/free-a:free", { coding: 20 })], catalogFree: [] })).toEqual({ ref: "kilo/acme/free-a:free", live: true });
  });

  it("never starts on a paid model", () => {
    expect(singleStartModel({ ...input, liveModels: [paid("openrouter/acme/p"), live("kilo/acme/f:free")], catalogFree: [] })?.ref).toBe("kilo/acme/f:free");
  });

  it("never starts on a model without tools, nor on what the catalog scoring returns when it is a router", () => {
    expect(singleStartModel({ ...input, liveModels: [live("kilo/acme/chat:free", { coding: 90, supportsTools: false }), live("kilo/acme/f:free")], catalogFree: [] })?.ref).toBe("kilo/acme/f:free");
    expect(singleStartModel({ ...input, liveModels: [], catalogFree: ["kilo/kilo-auto/free"] })).toBeUndefined();
  });

  it("ignores a saved coder role: that is a team setting", () => {
    expect(singleStartModel({ ...input, state: { ...STATE, roleModels: { coder: "openrouter/acme/p" } }, liveModels: [paid("openrouter/acme/p"), live("kilo/acme/f:free")], catalogFree: [] })).toEqual({ ref: "kilo/acme/f:free", live: true });
  });

  it("a usable live model is never dropped for the catalog fallback, even when the optimizer forms no team", () => {
    for (const coding of [1, 5, 40]) {
      expect(singleStartModel({ ...input, liveModels: [live("kilo/acme/weak:free", { coding, supportsTools: true })], catalogFree: ["kilo/acme/fixed:free"] })).toEqual({ ref: "kilo/acme/weak:free", live: true });
    }
    // A live model with too small a profile for the optimizer: still the start model, never the catalog one.
    const tiny = { ...live("kilo/acme/tiny:free", { coding: 1 }), contextLength: 4_096, quality: 1, general: 1, confidence: 0 };
    expect(singleStartModel({ ...input, liveModels: [tiny], catalogFree: [] })).toEqual({ ref: "kilo/acme/tiny:free", live: true });
  });

  it("falls back to the first fixed free catalog model when discovery found nothing", () => {
    expect(singleStartModel({ ...input, liveModels: [], catalogFree: ["kilo/kilo-auto/free", "kilo/acme/fixed:free"] })).toEqual({ ref: "kilo/acme/fixed:free", live: false });
  });

  it("catalogFreeRefs lists the keyless catalog's free models", async () => {
    const testCtx: TargetContext = { catalog: await loadCatalog(), config: testConfig(), keys: {} };
    const refs = catalogFreeRefs(testCtx);
    expect(refs.length).toBeGreaterThan(0);
    expect(refs.every((ref) => ref.startsWith("kilo/"))).toBe(true);
    expect(refs).toContain("kilo/kilo-auto/free");
  });

  it("catalogFreeRefs leaves out local providers, whose models are never picked by themselves", () => {
    const base = testCatalog({ alpha: "http://127.0.0.1:9/v1", beta: "http://127.0.0.1:9/v1" });
    const catalog = { ...base, providers: base.providers.map((p) => (p.id === "local" ? { ...p, models: [{ id: "qwen:free", tags: ["coder", "tools"] }] } : p)) };
    const ctx = { catalog, config: testConfig({ localModel: "qwen:free" }), keys: {} } as unknown as TargetContext;
    expect(catalogFreeRefs(ctx)).not.toContain("local/qwen:free");
  });
});

describe("one model for every role", () => {
  it("singleModelRoles names the one model for every role", () => {
    expect(singleModelRoles("kilo/acme/f:free")).toEqual({ architect: "kilo/acme/f:free", coder: "kilo/acme/f:free", advisor: "kilo/acme/f:free", worker: "kilo/acme/f:free", reviewer: "kilo/acme/f:free" });
  });

  it("teamOn reads the saved switch", () => {
    expect([teamOn({ modelTeam: true }), teamOn({ modelTeam: false })]).toEqual([true, false]);
  });

  it("refuses routes without the team, except Privado and the local-only route (neither leaves the machine's privacy)", () => {
    expect(["freevibe/agent", "freevibe/agent-local", "freevibe/agent-private"].map(allowedWithoutTeam)).toEqual([false, true, true]);
    expect(["freevibe/agent-fast", "freevibe/agent-reasoning"].map(allowedWithoutTeam)).toEqual([false, false]);
    // A provider-side router stays pickable by hand.
    expect(["kilo/kilo-auto/free", "alpha/alpha-coder"].map(allowedWithoutTeam)).toEqual([true, true]);
  });
});

describe("the upgrade from 0.5 (migrateModelTeam)", () => {
  it.each([
    [{ roleModels: { coder: "x/y" } }], [{ tierPreference: "best-quality" as const }], [{ tierPreference: "free-first" as const }], [{ autoAdvisor: false }], [{ autoSubtasks: false }],
    [{ projectModels: { "/p": "freevibe/agent-fast" } }],
  ])("keeps the team on for a customised 0.5 setup and owes one notice: %o", (raw) => {
    const { state, kept } = migrateModelTeam(raw, parsed(raw));
    expect([state.modelTeam, state.modelTeamNotice, kept]).toEqual([true, true, true]);
  });

  it("starts a fresh app.json single, with no notice", () => {
    expect(migrateModelTeam({}, parsed({}))).toMatchObject({ state: { modelTeam: false }, kept: false });
    expect(migrateModelTeam({}, parsed({})).state.modelTeamNotice).toBeUndefined();
  });

  it("a project model that is a concrete model is no team setting", () => {
    expect(migrateModelTeam({ projectModels: { "/p": "alpha/alpha-coder" } }, parsed({ projectModels: { "/p": "alpha/alpha-coder" } })).kept).toBe(false);
  });

  it("never migrates again once modelTeam is saved", () => {
    expect(migrateModelTeam({ modelTeam: false, roleModels: { coder: "x/y" } }, parsed({ modelTeam: false, roleModels: { coder: "x/y" } })).kept).toBe(false);
  });
});

describe("the upgrade on disk", () => {
  const cleanup: Array<() => Promise<void>> = [];
  let savedHome: string | undefined;
  beforeEach(async () => {
    savedHome = process.env.FREEVIBE_HOME;
    const home = await createTempProject();
    cleanup.push(home.cleanup);
    process.env.FREEVIBE_HOME = home.root;
  });
  afterEach(async () => {
    if (savedHome === undefined) delete process.env.FREEVIBE_HOME;
    else process.env.FREEVIBE_HOME = savedHome;
    for (const close of cleanup.splice(0).reverse()) await close();
  });

  const writeRaw = async (raw: unknown): Promise<void> => {
    const file = freevibePaths().appState;
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify(raw));
  };
  const readRaw = (): Promise<string> => readFile(freevibePaths().appState, "utf8");

  it("any save writes modelTeam, so a later autoAdvisor: false (web) cannot turn the team on", async () => {
    await writeRaw({});
    await updateAppState((s) => ({ ...s, autoAdvisor: false }));
    expect(JSON.parse(await readRaw()).modelTeam).toBe(false);
    expect((await readAppState()).modelTeamNotice).toBeUndefined();
  });

  it("when another process writes first (trust card, web, -p), the notice is still owed", async () => {
    await writeRaw({ roleModels: { coder: "x/y" } });
    await trustProject("/p");
    expect(JSON.parse(await readRaw())).toMatchObject({ modelTeam: true, modelTeamNotice: true });
  });

  it("a garbled modelTeam falls back, and the migration decides", async () => {
    await writeRaw({ modelTeam: "yes", roleModels: { coder: "x/y" } });
    expect(await readAppState()).toMatchObject({ modelTeam: true, modelTeamNotice: true });
    await writeRaw({ modelTeam: "yes" });
    expect((await readAppState()).modelTeam).toBe(false);
  });
});
