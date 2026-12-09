/**
 * Keys from the web (web spec §9.2, §9.3, D19, SC-12, SC-22): T-SEC-KEY (a submitted key never appears
 * in an answer, a log line, the audit log or an error, even when the provider echoes it or a handler
 * throws with it), the 3-attempt dialog rule, 6 verifications a minute per session, the consentId of
 * "Conectar OpenRouter y activar" (single use, bound, only after a save) and Quitar clave.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FetchLike } from "../src/gateway/upstream.js";
import type { OwnerCheck } from "../src/lib/loopback-owner.js";
import type { ModelConsentStore } from "../src/web/admin.js";
import { adminCatalog, bootAdmin, dataOf, errorOf, type AdminRig, type AdminRigOptions } from "./helpers/admin-plane.js";
import { bootPlane, signIn, appHeaders } from "./helpers/app-plane.js";
import { jsonResponse, useTempHome } from "./helpers/catalog-files.js";
import { testConfig } from "./helpers/fixtures.js";
import { rawRequest } from "./helpers/raw-http.js";

const SECRET = "fvtest-secret-KEY-0123456789abcdef";
const CONSENT = "C".repeat(22);

let dir: string;
let home: { cleanup: () => Promise<void> };
let rig: AdminRig | undefined;

beforeEach(async () => {
  home = await useTempHome();
  dir = await mkdtemp(join(tmpdir(), "fv-admin-keys-"));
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

/** A provider that echoes the key it was sent in its refusal (the worst case for SC-12). */
const echoing: FetchLike = async (_url, init) => {
  const auth = new Headers(init.headers).get("authorization") ?? "";
  return new Response(`{"error":"bad key ${auth} / ${SECRET}"}`, { status: 401, headers: { "content-type": "application/json" } });
};

const accepting: FetchLike = async (url) =>
  url.endsWith("/key") ? jsonResponse({ data: { limit: null, usage: 0, is_free_tier: true } }) : jsonResponse({ data: [{ id: "m" }] });

const keyBody = (env: string, value = SECRET, extra: Record<string, unknown> = {}): Record<string, unknown> => ({ values: { [env]: value }, ...extra });

function expectNoSecret(...texts: readonly string[]): void {
  for (const text of texts) {
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain(SECRET.slice(8, 30));
  }
}

describe("T-SEC-KEY: the key never leaves through an answer, log, audit or error", () => {
  it("a rejected key that the provider echoes: 422 with the redacted reason, nothing saved, nothing leaked", async () => {
    const target = await boot({ fetchImpl: echoing });
    const response = await target.send("POST", "/app/api/providers/openrouter/key", keyBody("OPENROUTER_API_KEY"));
    expect(response.status).toBe(422);
    const error = errorOf(response);
    expect(error.code).toBe("rejected");
    expect(error.detail).toMatchObject({ verdict: "rejected", attemptsLeft: 2 });
    expect(error.message.es).toContain("No la he guardado");
    expect(target.saved).toEqual([]);
    expectNoSecret(response.text, target.logs.join("\n"), await target.auditText());
  });

  it("a key store that throws with the key in its message: 500 and the log line are redacted", async () => {
    const target = await boot({
      fetchImpl: accepting,
      keyStore: { save: () => Promise.reject(new Error(`could not write ${SECRET} to keys.env`)) },
    });
    const response = await target.send("POST", "/app/api/providers/openrouter/key", keyBody("OPENROUTER_API_KEY"));
    expect(response.status).toBe(500);
    expect(target.logs.length).toBeGreaterThan(0);
    expectNoSecret(response.text, target.logs.join("\n"), await target.auditText());
  });

  it("a verifier whose fetch throws with the key: unreachable, saved (the TUI rule), answer clean", async () => {
    const target = await boot({ fetchImpl: () => Promise.reject(new Error(`connect ECONNREFUSED ${SECRET}`)) });
    const response = await target.send("POST", "/app/api/providers/alpha/key", keyBody("ALPHA_API_KEY"));
    expect(response.status).toBe(200);
    expect(dataOf<{ verdict: string; proven: boolean }>(response)).toMatchObject({ verdict: "unreachable", proven: false });
    expect(target.saved.map((item) => item.provider)).toEqual(["alpha"]);
    expectNoSecret(response.text, target.logs.join("\n"), await target.auditText());
  });

  it("an accepted OpenRouter key: saved, audited by provider id only, credit in the answer", async () => {
    const target = await boot({ fetchImpl: accepting });
    const response = await target.send("POST", "/app/api/providers/openrouter/key", keyBody("OPENROUTER_API_KEY"));
    expect(response.status).toBe(200);
    expect(dataOf<{ verdict: string; proven: boolean; restart: string }>(response)).toMatchObject({ verdict: "ok", proven: true, restart: "now" });
    expect(target.saved).toEqual([{ provider: "openrouter", values: { OPENROUTER_API_KEY: SECRET } }]);
    const audit = await target.auditText();
    expect(audit).toContain('"key.add"');
    expect(audit).toContain("openrouter");
    expectNoSecret(response.text, audit, target.logs.join("\n"));
  });

  it("a malformed request with the key is refused without echoing it", async () => {
    const target = await boot({ fetchImpl: accepting });
    const wrongName = await target.send("POST", "/app/api/providers/alpha/key", keyBody("BETA_API_KEY"));
    const lineBreak = await target.send("POST", "/app/api/providers/alpha/key", keyBody("ALPHA_API_KEY", `${SECRET}\nX=1`));
    const local = await target.send("POST", "/app/api/providers/local/key", keyBody("LOCAL_API_KEY"));
    const unknown = await target.send("POST", "/app/api/providers/nope/key", keyBody("NOPE_API_KEY"));
    expect([wrongName.status, lineBreak.status, local.status, unknown.status]).toEqual([400, 400, 409, 404]);
    expectNoSecret(wrongName.text, lineBreak.text, local.text, unknown.text, target.logs.join("\n"));
    expect(target.saved).toEqual([]);
  });
});

describe("D19: three attempts per dialog, six verifications a minute", () => {
  it("the third rejection leaves 0 attempts; a fourth is refused before any request", async () => {
    const fetchImpl = vi.fn(echoing);
    const target = await boot({ fetchImpl });
    const left: unknown[] = [];
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const response = await target.send("POST", "/app/api/providers/alpha/key", keyBody("ALPHA_API_KEY"));
      left.push(errorOf(response).detail?.attemptsLeft);
    }
    expect(left).toEqual([2, 1, 0]);
    const calls = fetchImpl.mock.calls.length;
    const fourth = await target.send("POST", "/app/api/providers/alpha/key", keyBody("ALPHA_API_KEY"));
    expect(fourth.status).toBe(429);
    expect(fetchImpl.mock.calls.length).toBe(calls);
  });

  it("concurrent saves in one series reach the verifier at most 3 times; the rest are refused 429", async () => {
    const slowReject = vi.fn<FetchLike>(async () => {
      await new Promise((resolve) => setTimeout(resolve, 150));
      return new Response("{}", { status: 401 });
    });
    const target = await boot({ fetchImpl: slowReject });
    const results = await Promise.all([0, 1, 2, 3, 4, 5].map((n) => target.send("POST", "/app/api/providers/alpha/key", keyBody("ALPHA_API_KEY", `${SECRET}${n}`))));
    expect(results.filter((result) => result.status === 422)).toHaveLength(3);
    expect(results.filter((result) => result.status === 429)).toHaveLength(3);
    expect(slowReject.mock.calls.length).toBeLessThanOrEqual(6);
    expect(new Set(results.filter((result) => result.status === 422).map((result) => errorOf(result).detail?.attemptsLeft))).toEqual(new Set([2, 1, 0]));
  });

  it("an attempt refused before the verifier (bad format, 6/min) does not count against the 3", async () => {
    const fetchImpl = vi.fn(echoing);
    const target = await boot({ fetchImpl, keyStore: { save: () => Promise.reject(new Error("disk full")) } });
    expect((await target.send("POST", "/app/api/providers/alpha/key", keyBody("ALPHA_API_KEY", "x"))).status).toBe(400);
    const first = await target.send("POST", "/app/api/providers/alpha/key", keyBody("ALPHA_API_KEY"));
    expect(errorOf(first).detail?.attemptsLeft).toBe(2);
  });

  it("a seventh verification within a minute is refused, across providers", async () => {
    const fetchImpl = vi.fn(echoing);
    const target = await boot({ fetchImpl });
    const statuses: number[] = [];
    for (const [id, env] of [["openrouter", "OPENROUTER_API_KEY"], ["alpha", "ALPHA_API_KEY"], ["beta", "BETA_API_KEY"]] as const) {
      for (let attempt = 0; attempt < 2; attempt += 1) statuses.push((await target.send("POST", `/app/api/providers/${id}/key`, keyBody(env))).status);
    }
    expect(statuses).toEqual([422, 422, 422, 422, 422, 422]);
    const calls = fetchImpl.mock.calls.length;
    const seventh = await target.send("POST", "/app/api/providers/gamma/key", keyBody("GAMMA_API_KEY"));
    expect(seventh.status).toBe(429);
    expect(errorOf(seventh).code).toBe("rate-limit");
    expect(fetchImpl.mock.calls.length).toBe(calls);
  });
});

describe("SC-24: a key is never sent to a loopback port another user of this computer owns", () => {
  const SQUAT_PORT = 11998;
  const loopbackCatalog = (): ReturnType<typeof adminCatalog> => {
    const base = adminCatalog();
    return { ...base, providers: base.providers.map((provider) => (provider.id === "alpha" ? { ...provider, baseUrl: `http://127.0.0.1:${SQUAT_PORT}/v1` } : provider)) };
  };
  const squatted: OwnerCheck = (host, port) => Promise.resolve(host === "127.0.0.1" && port === SQUAT_PORT ? "other" : "none");

  it("Conectar on a provider whose listener another user owns: 409 before any request, nothing saved, no attempt spent", async () => {
    const fetchImpl = vi.fn(accepting);
    const target = await boot({ fetchImpl, catalog: loopbackCatalog(), admin: { owner: squatted } });
    const response = await target.send("POST", "/app/api/providers/alpha/key", keyBody("ALPHA_API_KEY"));
    expect(response.status).toBe(409);
    expect(errorOf(response).code).toBe("refused");
    expect(errorOf(response).message.es).toContain("otro usuario del equipo");
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(target.saved).toEqual([]);
    expectNoSecret(response.text, target.logs.join("\n"), await target.auditText());
  });

  it("the runtime's own other-user mark refuses too, and the row says so (no Conectar)", async () => {
    const fetchImpl = vi.fn(accepting);
    const catalog = loopbackCatalog();
    const target = await boot({ fetchImpl, catalog, admin: { owner: () => Promise.resolve("none"), runtime: () => Promise.resolve({ catalog, config: testConfig(), keys: {}, otherUserLocal: new Set(["alpha"]) }) } });
    const rows = dataOf<{ id: string; otherUser?: boolean }[]>(await target.send("GET", "/app/api/providers"));
    expect(rows.find((row) => row.id === "alpha")?.otherUser).toBe(true);
    const response = await target.send("POST", "/app/api/providers/alpha/key", keyBody("ALPHA_API_KEY"));
    expect(response.status).toBe(409);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(target.saved).toEqual([]);
  });
});

describe("consentId: single use, bound to {pid, ref}, consumed only after a save", () => {
  function consentDouble(): ModelConsentStore & { live: Set<string> } {
    const live = new Set([CONSENT]);
    return { live, consume: (id) => (live.delete(id) ? { pid: "p1", ref: "openrouter/some-model" } : undefined) };
  }

  it("a saved OpenRouter key switches the bound model once; a reused id is expired", async () => {
    const consents = consentDouble();
    const switchModel = vi.fn(() => Promise.resolve(true));
    const target = await boot({ fetchImpl: accepting, admin: { modelConsents: consents, switchModel } });
    const first = await target.send("POST", "/app/api/providers/openrouter/key", keyBody("OPENROUTER_API_KEY", SECRET, { consentId: CONSENT }));
    expect(dataOf<{ consent: string }>(first).consent).toBe("switched");
    expect(switchModel).toHaveBeenCalledWith("p1", "openrouter/some-model");
    const again = await target.send("POST", "/app/api/providers/openrouter/key", keyBody("OPENROUTER_API_KEY", SECRET, { consentId: CONSENT }));
    expect(dataOf<{ consent: string }>(again).consent).toBe("expired");
    expect(switchModel).toHaveBeenCalledTimes(1);
  });

  it("a rejected key does not burn the consent", async () => {
    const consents = consentDouble();
    const target = await boot({ fetchImpl: echoing, admin: { modelConsents: consents, switchModel: () => Promise.resolve(true) } });
    const response = await target.send("POST", "/app/api/providers/openrouter/key", keyBody("OPENROUTER_API_KEY", SECRET, { consentId: CONSENT }));
    expect(response.status).toBe(422);
    expect(consents.live.has(CONSENT)).toBe(true);
  });

  it("another provider, or a daemon without the store, answers unavailable and switches nothing", async () => {
    const consents = consentDouble();
    const switchModel = vi.fn(() => Promise.resolve(true));
    const target = await boot({ fetchImpl: accepting, admin: { modelConsents: consents, switchModel } });
    const other = await target.send("POST", "/app/api/providers/alpha/key", keyBody("ALPHA_API_KEY", SECRET, { consentId: CONSENT }));
    expect(dataOf<{ consent: string }>(other).consent).toBe("unavailable");
    expect(consents.live.has(CONSENT)).toBe(true);
    expect(switchModel).not.toHaveBeenCalled();
  });
});

describe("Quitar clave (§9.3)", () => {
  const fileKey = { value: SECRET, source: "file" as const };

  it("asks confirm/key-remove; only a yes removes the stored key and audits it", async () => {
    const target = await boot({ keys: { ALPHA_API_KEY: fileKey } });
    const opened = await target.send("DELETE", "/app/api/providers/alpha/key", {});
    expect(opened.status).toBe(200);
    const asked = dataOf<{ status: string; promptId: string; prompt: { kind: string } }>(opened);
    expect(asked).toMatchObject({ status: "awaiting-consent", prompt: { kind: "confirm/key-remove" } });
    expect(target.removed).toEqual([]);
    expect((await target.answer(asked.promptId, "yes")).status).toBe(200);
    expect(target.removed).toEqual(["alpha"]);
    expect(await target.auditText()).toContain('"key.remove"');
    expectNoSecret(opened.text, await target.auditText());
  });

  it("a confirmed removal that fails answers 500 (never 'closed'), logs it and leaks no error text", async () => {
    const target = await boot({ keys: { ALPHA_API_KEY: fileKey }, keyStore: { remove: () => Promise.reject(new Error(`EACCES keys.env ${SECRET}`)) } });
    // The stored key reaches the log only through this contrived error; the answer must never carry it.
    const asked = dataOf<{ promptId: string }>(await target.send("DELETE", "/app/api/providers/alpha/key", {}));
    await new Promise((resolve) => setTimeout(resolve, 900));
    const answered = await target.answer(asked.promptId, "yes");
    expect(answered.status).toBe(500);
    expect(errorOf(answered).code).toBe("internal");
    expect(answered.text).not.toContain("EACCES");
    expect(target.logs.join("\n")).toContain("EACCES");
    expect(await target.auditText()).not.toContain('"key.remove"');
    expectNoSecret(answered.text);
  });

  it("a key in both keys.env and the environment: the row offers Quitar clave and the stored copy is removed (§9.3)", async () => {
    const target = await boot({ keys: { ALPHA_API_KEY: { value: SECRET, source: "env" } }, keyStore: { storedNames: () => Promise.resolve(new Set(["ALPHA_API_KEY"])) } });
    const rows = dataOf<{ id: string; keySource: string; keyInFile?: boolean }[]>(await target.send("GET", "/app/api/providers"));
    expect(rows.find((row) => row.id === "alpha")).toMatchObject({ keySource: "env", keyInFile: true });
    expect(rows.find((row) => row.id === "beta")?.keyInFile).toBeUndefined();
    const asked = dataOf<{ promptId: string }>(await target.send("DELETE", "/app/api/providers/alpha/key", {}));
    await new Promise((resolve) => setTimeout(resolve, 900));
    expect((await target.answer(asked.promptId, "yes")).status).toBe(200);
    expect(target.removed).toEqual(["alpha"]);
  });

  it("refuses when nothing is stored, or when the key only comes from the environment", async () => {
    const target = await boot({ keys: { BETA_API_KEY: { value: SECRET, source: "env" } } });
    expect((await target.send("DELETE", "/app/api/providers/alpha/key", {})).status).toBe(409);
    const fromEnv = await target.send("DELETE", "/app/api/providers/beta/key", {});
    expect(fromEnv.status).toBe(409);
    expect(errorOf(fromEnv).message.es).toContain("variable de entorno");
  });
});

describe("a plane without admin services", () => {
  it("answers 404 for the key route", async () => {
    const plain = await bootPlane(join(dir, "audit.jsonl"));
    try {
      const session = await signIn(plain);
      const response = await rawRequest(plain.port, {
        method: "POST",
        path: "/app/api/providers/alpha/key",
        headers: { ...appHeaders(plain, session), "content-type": "application/json" },
        body: JSON.stringify(keyBody("ALPHA_API_KEY")),
      });
      expect(response.status).toBe(404);
      expectNoSecret(response.text);
    } finally {
      await plain.close();
    }
  });
});
