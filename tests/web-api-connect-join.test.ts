/**
 * The serve wiring of "Conectar OpenRouter y activar" (web spec §8.4 step 5; J2 of the join): the plane gives
 * S8's key route S7's consent store and a switch through the hub. A consentId is single use, bound to
 * {pid, ref} and expires after 10 minutes; a project no longer live answers "unavailable"; nothing else
 * switches. Real hub and embedded gateways on a scripted upstream; the verifier is a fake ($0).
 */
import { afterEach, describe, expect, it } from "vitest";
import { startEmbeddedGateway } from "../src/agent/gateway/embedded.js";
import type { FetchLike } from "../src/gateway/upstream.js";
import type { Runtime } from "../src/lib/runtime.js";
import type { KeyStore } from "../src/web/admin.js";
import { createModelConsentStore, MODEL_CONSENT_TTL_MS, type ModelConsents } from "../src/web/model-consents.js";
import { adminCatalog, OPENROUTER_BASE } from "./helpers/admin-plane.js";
import { keysFor, testConfig } from "./helpers/fixtures.js";
import { jsonOf } from "./helpers/raw-http.js";
import { apiRig, type ApiRig } from "./helpers/web-api.js";
import { MODEL } from "./helpers/web-hub.js";

const GOOD = "fvtest-api-GOOD-key-0123456789abcdef";
const REF = "openrouter/anthropic/claude-sonnet-4.6";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

interface Rig {
  readonly api: ApiRig;
  readonly consents: ModelConsents;
  readonly advance: (ms: number) => void;
}

async function rig(): Promise<Rig> {
  let now = Date.now();
  const consents = createModelConsentStore({ clock: () => now });
  const runtime = (): Promise<Runtime> => Promise.resolve({ catalog: adminCatalog(), config: testConfig(), keys: keysFor("ALPHA_API_KEY") });
  // The projects' gateways read OpenRouter's key as saved (the key store here keeps nothing; no turn runs).
  const saved = (): Promise<Runtime> => Promise.resolve({ catalog: adminCatalog(), config: testConfig(), keys: keysFor("ALPHA_API_KEY", "OPENROUTER_API_KEY") });
  const keyStore: KeyStore = {
    save: async () => undefined, remove: async () => ({ removed: [], fromEnv: [] }), saveCustom: async () => undefined, removeCustom: async () => undefined,
    storedNames: () => Promise.resolve(new Set(["ALPHA_API_KEY"])),
  };
  const verifier: FetchLike = async (url) => {
    if (url !== `${OPENROUTER_BASE}/key`) throw new Error(`unscripted fetch: ${url}`);
    return new Response(JSON.stringify({ data: { limit: null, usage: 0 } }), { status: 200, headers: { "content-type": "application/json" } });
  };
  const api = await apiRig({
    hub: { gatewayFactory: () => startEmbeddedGateway({ load: saved, usagePath: false }) },
    plane: { modelConsents: consents, admin: { runtime, keyStore, fetchImpl: verifier, shells: () => Promise.resolve([]) } },
  });
  cleanup.push(api.close);
  return { api, consents, advance: (ms) => { now += ms; } };
}

async function saveWith(api: ApiRig, consentId: string): Promise<string | undefined> {
  const response = await api.send("POST", "/app/api/providers/openrouter/key", { values: { OPENROUTER_API_KEY: GOOD }, consentId });
  expect(response.status).toBe(200);
  return (jsonOf(response).data as { consent?: string }).consent;
}

async function modelOf(api: ApiRig, pid: string): Promise<string | undefined> {
  return (jsonOf(await api.get(`/app/api/projects/${pid}/state`)).data as { snapshot?: { model?: string } }).snapshot?.model;
}

describe("Conectar OpenRouter y activar through serve's wiring (J2)", () => {
  it("switches exactly the bound project to exactly the bound model, once", async () => {
    const { api, consents } = await rig();
    const pid = await api.openTrusted("proyectos/uno");
    const other = await api.openTrusted("proyectos/dos");
    const id = consents.create(pid, REF);
    expect(await saveWith(api, id)).toBe("switched");
    // D21: a project still busy (here: settling after its open) switches once its activity and restart end.
    await expect.poll(() => modelOf(api, pid)).toBe(REF);
    expect(await modelOf(api, other)).toBe(MODEL);
    expect(await saveWith(api, id)).toBe("expired");
  });

  it("an expired consentId switches nothing", async () => {
    const { api, consents, advance } = await rig();
    const pid = await api.openTrusted("proyectos/uno");
    const id = consents.create(pid, REF);
    advance(MODEL_CONSENT_TTL_MS + 1);
    expect(await saveWith(api, id)).toBe("expired");
    expect(await modelOf(api, pid)).toBe(MODEL);
  });

  it("a project closed since the card answers unavailable, and the key stays saved", async () => {
    const { api, consents } = await rig();
    const pid = await api.openTrusted("proyectos/uno");
    const id = consents.create(pid, REF);
    expect((await api.send("DELETE", `/app/api/projects/${pid}`)).status).toBe(200);
    expect(await saveWith(api, id)).toBe("unavailable");
  });
});
