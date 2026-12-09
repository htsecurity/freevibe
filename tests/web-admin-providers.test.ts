/**
 * Proveedores (web spec §9.1, §9.4, §9.5): the rows, SC-24 (a local custom provider served by another
 * user of this computer is "unknown", never local), the custom API form with D23, name collisions and
 * SC-25 (the Comprobar probe never follows a redirect), and Probar behind `confirm/provider-test`.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FetchLike } from "../src/gateway/upstream.js";
import { updateConfigWith } from "../src/lib/config.js";
import type { OwnerCheck } from "../src/lib/loopback-owner.js";
import { loadRuntime } from "../src/lib/runtime.js";
import type { ProviderRowWire, ProviderTestRun } from "../src/web/protocol-admin.js";
import { bootAdmin, dataOf, errorOf, type AdminRig, type AdminRigOptions } from "./helpers/admin-plane.js";
import { jsonResponse, useTempHome } from "./helpers/catalog-files.js";

const SECRET = "fvtest-secret-CUSTOM-0123456789abcdef";
const LOCAL_PORT = 11999;

let dir: string;
let home: { cleanup: () => Promise<void> };
let rig: AdminRig | undefined;

beforeEach(async () => {
  home = await useTempHome();
  dir = await mkdtemp(join(tmpdir(), "fv-admin-providers-"));
});
afterEach(async () => {
  await rig?.close();
  rig = undefined;
  await rm(dir, { recursive: true, force: true });
  await home.cleanup();
});

async function boot(options: Omit<AdminRigOptions, "dir"> = {}): Promise<AdminRig> {
  rig = await bootAdmin({ dir, ...options });
  return rig;
}

const rowsOf = async (target: AdminRig): Promise<readonly ProviderRowWire[]> => dataOf<readonly ProviderRowWire[]>(await target.send("GET", "/app/api/providers"));

describe("GET /app/api/providers", () => {
  it("lists every provider with status, key source and privacy, never a key value", async () => {
    const target = await boot({ keys: { ALPHA_API_KEY: { value: SECRET, source: "file" } } });
    const rows = await rowsOf(target);
    const byId = new Map(rows.map((row) => [row.id, row]));
    expect(byId.get("alpha")).toMatchObject({ status: "connected", keySource: "file", needsKey: true });
    expect(byId.get("beta")).toMatchObject({ status: "no-key" });
    expect(byId.get("local")).toMatchObject({ kind: "local", privacy: "local" });
    expect(JSON.stringify(rows)).not.toContain(SECRET);
  });
});

describe("SC-24: a local custom provider on another user's listener", () => {
  async function bootWithOwner(answer: "other" | "me"): Promise<AdminRig> {
    await updateConfigWith((config) => ({
      ...config,
      customProviders: [{ id: "my-llm", name: "My LLM", protocol: "openai", baseUrl: `http://127.0.0.1:${LOCAL_PORT}/v1`, tier: "local", models: [{ id: "m1", label: "m1", tags: ["coder", "tools"] }] }],
    }));
    const owner: OwnerCheck = (_host, port) => Promise.resolve(port === LOCAL_PORT ? answer : "none");
    return boot({ admin: { runtime: () => loadRuntime({ owner }) } });
  }

  it("is shown as unknown privacy with the other-user note, and not running", async () => {
    const target = await bootWithOwner("other");
    const row = (await rowsOf(target)).find((item) => item.id === "my-llm");
    expect(row).toMatchObject({ custom: true, privacy: "unknown", status: "local-off" });
    expect(row?.privacyNote.es).toMatch(/otro usuario/iu);
  });

  it("is local when this user owns the listener", async () => {
    const target = await bootWithOwner("me");
    expect((await rowsOf(target)).find((item) => item.id === "my-llm")).toMatchObject({ privacy: "local" });
  });
});

describe("POST /app/api/providers/custom", () => {
  const body = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
    name: "Mi API", baseUrl: "https://api.mine.example/v1", protocol: "openai", tier: "paid", key: SECRET, models: ["mine-coder"], ...extra,
  });

  it("saves the provider and its key under <ID>_API_KEY, audits it, and never echoes the key", async () => {
    const target = await boot();
    const response = await target.send("POST", "/app/api/providers/custom", body());
    expect(response.status).toBe(200);
    expect(dataOf<{ id: string }>(response).id).toBe("mi-api");
    expect(target.config().customProviders.map((item) => item.id)).toEqual(["mi-api"]);
    expect(target.saved).toEqual([{ provider: "MI_API_API_KEY", values: { MI_API_API_KEY: SECRET } }]);
    const audit = await target.auditText();
    expect(audit).toContain('"provider.custom.add"');
    for (const text of [response.text, audit, target.logs.join("\n")]) expect(text).not.toContain(SECRET);
  });

  it("D23: a local tier must be a loopback URL", async () => {
    const target = await boot();
    const response = await target.send("POST", "/app/api/providers/custom", body({ tier: "local", baseUrl: "http://192.168.1.10:8080/v1" }));
    expect(response.status).toBe(400);
    expect(target.config().customProviders).toEqual([]);
  });

  it("refuses a name whose id a catalog provider already uses", async () => {
    const target = await boot();
    const response = await target.send("POST", "/app/api/providers/custom", body({ name: "Alpha" }));
    expect(response.status).toBe(409);
    expect(target.saved).toEqual([]);
  });

  it("S8-R2-10: refuses a name that gives another custom API's id or key variable, so neither is replaced; the same name re-saves", async () => {
    const target = await boot();
    expect((await target.send("POST", "/app/api/providers/custom", body())).status).toBe(200);
    const sameId = await target.send("POST", "/app/api/providers/custom", body({ name: "mi.api" }));
    expect(sameId.status).toBe(409);
    expect(errorOf(sameId).message.es).toBe("Ese nombre choca con tu API personalizada «Mi API». Elige otro nombre o quita esa API primero.");
    expect((await target.send("POST", "/app/api/providers/custom", body({ name: "a-b" }))).status).toBe(200);
    const sameEnv = await target.send("POST", "/app/api/providers/custom", body({ name: "a--b" }));
    expect(sameEnv.status).toBe(409);
    expect(errorOf(sameEnv).message.en).toBe("That name clashes with your custom API “a-b”. Pick another name or remove that API first.");
    expect(target.config().customProviders.map((item) => item.name)).toEqual(["Mi API", "a-b"]);
    expect(target.saved.map((item) => item.provider)).toEqual(["MI_API_API_KEY", "A_B_API_KEY"]);
    expect((await target.send("POST", "/app/api/providers/custom", body({ baseUrl: "https://api2.mine.example/v1" }))).status).toBe(200);
    expect(target.config().customProviders.find((item) => item.id === "mi-api")?.baseUrl).toBe("https://api2.mine.example/v1");
  });

  it("SC-25: Comprobar asks with redirect: error, so a redirecting API is refused and nothing is saved", async () => {
    const seen: string[] = [];
    const fetchImpl: FetchLike = async (url, init) => {
      seen.push(`${url} redirect=${String(init.redirect)}`);
      if (init.redirect !== "error") return jsonResponse({ data: [{ id: "mine-coder" }] });
      throw new TypeError("fetch failed: unexpected redirect");
    };
    const target = await boot({ fetchImpl });
    const response = await target.send("POST", "/app/api/providers/custom", body({ check: true }));
    expect(response.status).toBe(422);
    expect(errorOf(response).code).toBe("rejected");
    expect(seen).toEqual(["https://api.mine.example/v1/models redirect=error"]);
    expect(target.config().customProviders).toEqual([]);
    expect(target.saved).toEqual([]);
    expect(response.text).not.toContain(SECRET);
  });

  it("SC-24: Comprobar on a local API served by another user of this computer is refused before any request, so the key is never sent", async () => {
    const fetchImpl = vi.fn<FetchLike>(async () => jsonResponse({ data: [{ id: "mine-coder" }] }));
    const owner: OwnerCheck = (host, port) => Promise.resolve(host === "127.0.0.1" && port === LOCAL_PORT ? "other" : "none");
    const target = await boot({ fetchImpl, admin: { owner } });
    const response = await target.send("POST", "/app/api/providers/custom", body({ check: true, tier: "local", baseUrl: `http://localhost:${LOCAL_PORT}/v1` }));
    expect(response.status).toBe(409);
    expect(errorOf(response).code).toBe("refused");
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(target.config().customProviders).toEqual([]);
    expect(target.saved).toEqual([]);
    expect(response.text).not.toContain(SECRET);
  });

  it("SC-24: a paid-tier API on a loopback address gets the same owner check, so its key never reaches another user's port", async () => {
    const fetchImpl = vi.fn<FetchLike>(async () => jsonResponse({ data: [{ id: "mine-coder" }] }));
    const owner: OwnerCheck = (host, port) => Promise.resolve(host === "127.0.0.1" && port === LOCAL_PORT ? "other" : "none");
    const target = await boot({ fetchImpl, admin: { owner } });
    const response = await target.send("POST", "/app/api/providers/custom", body({ check: true, tier: "paid", baseUrl: `http://localhost:${LOCAL_PORT}/v1` }));
    expect(response.status).toBe(409);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(target.saved).toEqual([]);
    expect(response.text).not.toContain(SECRET);
  });

  it("SC-24: Comprobar on a local API this user owns still probes it", async () => {
    const seen: string[] = [];
    const fetchImpl: FetchLike = async (url) => {
      seen.push(String(url));
      return jsonResponse({ data: [{ id: "mine-coder" }] });
    };
    const owner: OwnerCheck = () => Promise.resolve("me");
    const target = await boot({ fetchImpl, admin: { owner } });
    const response = await target.send("POST", "/app/api/providers/custom", body({ check: true, tier: "local", baseUrl: `http://localhost:${LOCAL_PORT}/v1` }));
    expect(response.status).toBe(200);
    expect(seen).toEqual([`http://127.0.0.1:${LOCAL_PORT}/v1/models`]);
  });

  it("SC-22: Comprobar counts against the 6 key checks a minute; the seventh is 429 before any request", async () => {
    const fetchImpl = vi.fn<FetchLike>(async () => jsonResponse({ data: [{ id: "mine-coder" }] }));
    const target = await boot({ fetchImpl });
    const statuses: number[] = [];
    for (let attempt = 0; attempt < 6; attempt += 1) statuses.push((await target.send("POST", "/app/api/providers/custom", body({ check: true, name: `Mi API ${attempt}` }))).status);
    expect(statuses).toEqual([200, 200, 200, 200, 200, 200]);
    const calls = fetchImpl.mock.calls.length;
    const seventh = await target.send("POST", "/app/api/providers/custom", body({ check: true, name: "Mi API 7" }));
    expect(seventh.status).toBe(429);
    expect(errorOf(seventh).code).toBe("rate-limit");
    expect(fetchImpl.mock.calls.length).toBe(calls);
    expect(target.config().customProviders.map((custom) => custom.name)).not.toContain("Mi API 7");
    // Saving without Comprobar sends nothing, so it is not limited.
    expect((await target.send("POST", "/app/api/providers/custom", body({ name: "Mi API 8" }))).status).toBe(200);
  });

  it("DELETE asks first (S8-R2-04): nothing is removed until a yes, then the API and its stored key go; an unknown id is 404", async () => {
    const target = await boot();
    await target.send("POST", "/app/api/providers/custom", body());
    expect((await target.send("DELETE", "/app/api/providers/custom/nope", {})).status).toBe(404);
    const opened = await target.send("DELETE", "/app/api/providers/custom/mi-api", {});
    expect(opened.status).toBe(200);
    const asked = dataOf<{ status: string; promptId: string; prompt: { kind: string; card: { title: { es: string } } } }>(opened);
    expect(asked).toMatchObject({ status: "awaiting-consent", prompt: { kind: "confirm/key-remove" } });
    expect(asked.prompt.card.title.es).toContain("Mi API");
    expect(target.config().customProviders.map((custom) => custom.id)).toEqual(["mi-api"]);
    expect(target.removed).toEqual([]);
    expect((await target.answer(asked.promptId, "yes")).status).toBe(200);
    await vi.waitFor(() => expect(target.config().customProviders).toEqual([]));
    expect(target.removed).toEqual(["MI_API_API_KEY"]);
    expect(await target.auditText()).toContain('"provider.custom.remove"');
  });
});

describe("Probar (§9.5)", () => {
  it("runs only after confirm/provider-test, then the rows are readable and redacted", async () => {
    const fetchImpl = vi.fn<FetchLike>(async (_url, init) => {
      const auth = new Headers(init.headers).get("authorization") ?? "";
      return new Response(`denied ${auth}`, { status: 401 });
    });
    const target = await boot({ fetchImpl, keys: { ALPHA_API_KEY: { value: SECRET, source: "file" } } });
    const opened = await target.send("POST", "/app/api/providers/test", { provider: "alpha" });
    const asked = dataOf<{ status: string; promptId: string; prompt: { kind: string } }>(opened);
    expect(asked).toMatchObject({ status: "awaiting-consent", prompt: { kind: "confirm/provider-test" } });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect((await target.answer(asked.promptId, "yes")).status).toBe(200);
    await vi.waitFor(async () => expect(dataOf<ProviderTestRun>(await target.send("GET", "/app/api/providers/test")).state).toBe("done"));
    const run = await target.send("GET", "/app/api/providers/test");
    expect(dataOf<ProviderTestRun>(run).rows).toMatchObject([{ provider: "alpha", verdict: "rejected" }]);
    expect(run.text).not.toContain(SECRET);
    expect(await target.auditText()).toContain('"provider.test"');
  });

  it("S8-R2-07: a detail freevibe writes comes in both languages (whatever the daemon's), with 1 modelo in the singular", async () => {
    const fetchImpl = vi.fn<FetchLike>(async () => new Response(JSON.stringify({ data: [{ id: "alpha-coder" }] }), { status: 200, headers: { "content-type": "application/json" } }));
    const target = await boot({ fetchImpl, keys: { ALPHA_API_KEY: { value: SECRET, source: "file" } } });
    const asked = dataOf<{ promptId: string }>(await target.send("POST", "/app/api/providers/test", { provider: "alpha" }));
    await target.answer(asked.promptId, "yes");
    await vi.waitFor(async () => expect(dataOf<ProviderTestRun>(await target.send("GET", "/app/api/providers/test")).state).toBe("done"));
    const [row] = dataOf<ProviderTestRun>(await target.send("GET", "/app/api/providers/test")).rows;
    expect(row).toMatchObject({ verdict: "ok", detailText: { es: "1 modelo", en: "1 model" } });
  });
});
