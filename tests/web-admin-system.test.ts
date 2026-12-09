/**
 * Sistema and onboarding (web spec §5.6, §5.7): estado, diagnóstico (labels cleaned and redacted), the
 * activity log view, "Recargar claves", "Apagar freevibe" (asks `confirm/shutdown`, audits, then schedules
 * the injected stop after answering; never before a yes) and the onboarding facts.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuditLineWire, DoctorSectionWire, OnboardingState, ReloadResult, SystemStatus } from "../src/web/protocol-admin.js";
import type { Provider } from "../src/catalog/schema.js";
import type { DoctorSection } from "../src/commands/doctor.js";
import type { AdminGateway } from "../src/web/admin.js";
import { adminCatalog, bootAdmin, dataOf, type AdminRig, type AdminRigOptions } from "./helpers/admin-plane.js";
import { GATEWAY_TOKEN } from "./helpers/app-plane.js";
import { useTempHome } from "./helpers/catalog-files.js";

let dir: string;
let home: { cleanup: () => Promise<void> };
let rig: AdminRig | undefined;

beforeEach(async () => {
  home = await useTempHome();
  dir = await mkdtemp(join(tmpdir(), "fv-admin-system-"));
});
afterEach(async () => {
  await rig?.close();
  rig = undefined;
  await rm(dir, { recursive: true, force: true });
  await home.cleanup();
});

async function boot(options: Omit<AdminRigOptions, "dir"> = {}): Promise<AdminRig> {
  rig = await bootAdmin({ dir, ...options, admin: { ollama: () => Promise.resolve({ running: false, error: "off" }), ...options.admin } });
  return rig;
}

describe("Sistema", () => {
  it("status counts providers and reports the version", async () => {
    const status = dataOf<SystemStatus>(await (await boot()).send("GET", "/app/api/system/status"));
    expect(status).toMatchObject({ version: "test", providersReady: 0 });
    expect(status.providersTotal).toBeGreaterThan(3);
  });

  it("doctor strips terminal colours and redacts the gateway token", async () => {
    const doctor = (): Promise<readonly DoctorSection[]> =>
      Promise.resolve([{ title: { es: "freevibe", en: "freevibe" }, checks: [{ status: "warn", label: `\u001b[33mtoken ${GATEWAY_TOKEN}\u001b[0m`, fix: "freevibe doctor" }] }]);
    const response = await (await boot({ admin: { doctor } })).send("GET", "/app/api/system/doctor");
    const sections = dataOf<readonly DoctorSectionWire[]>(response);
    expect(sections[0]?.checks[0]?.label.es).not.toContain("\u001b");
    expect(response.text).not.toContain(GATEWAY_TOKEN);
  });

  it("doctor answers every check in both languages, so the page shows its own (D28)", async () => {
    const doctor = (): Promise<readonly DoctorSection[]> => Promise.resolve([{
      title: { es: "Tu ordenador", en: "Your computer" },
      checks: [
        { status: "warn", label: "git aún no tiene user.name", labelText: { es: "git aún no tiene user.name", en: "git has no user.name yet" }, fix: "x", fixText: { es: 'git config --global user.name "Tu Nombre"', en: 'git config --global user.name "Your Name"' } },
        { status: "ok", label: "npm /usr/bin/npm" },
      ],
    }]);
    const sections = dataOf<readonly DoctorSectionWire[]>(await (await boot({ admin: { doctor } })).send("GET", "/app/api/system/doctor"));
    expect(sections[0]?.checks[0]).toEqual({ status: "warn", label: { es: "git aún no tiene user.name", en: "git has no user.name yet" }, fix: { es: 'git config --global user.name "Tu Nombre"', en: 'git config --global user.name "Your Name"' } });
    expect(sections[0]?.checks[1]?.label).toEqual({ es: "npm /usr/bin/npm", en: "npm /usr/bin/npm" });
  });

  it("the gateway line follows the daemon answering the page, not a probe of the configured port", async () => {
    const doctor = (): Promise<readonly DoctorSection[]> => Promise.resolve([{
      title: { es: "freevibe", en: "freevibe" },
      checks: [{ status: "info", id: "gateway", label: "El gateway no está funcionando", labelText: { es: "El gateway no está funcionando", en: "Gateway not running" }, fix: "freevibe start" }],
    }]);
    const gateway = { port: 4381, baseUrl: "http://127.0.0.1:4381/v1", usage: undefined, cooldowns: undefined, reload: () => undefined } as unknown as AdminGateway;
    const sections = dataOf<readonly DoctorSectionWire[]>(await (await boot({ admin: { doctor, gateway: () => gateway } })).send("GET", "/app/api/system/doctor"));
    const line = sections[0]?.checks[0];
    expect(line?.status).toBe("ok");
    expect(line?.label.es).toContain("4381");
    expect(line?.label.en).toContain("running");
    expect(line?.fix).toBeUndefined();
  });

  it("the activity log lists the newest audit lines first", async () => {
    const target = await boot();
    await target.send("PUT", "/app/api/settings", { autoAdvisor: true });
    await target.rig.plane.flush();
    const lines = dataOf<readonly AuditLineWire[]>(await target.send("GET", "/app/api/system/audit"));
    expect(lines[0]).toMatchObject({ event: "settings.change", fields: { fields: "autoAdvisor" } });
    expect(lines.map((line) => line.event)).toContain("auth.exchange");
  });

  it("Recargar claves runs the restart fan-out", async () => {
    const restartProjects = vi.fn(() => Promise.resolve("after-turn" as const));
    const response = await (await boot({ admin: { restartProjects } })).send("POST", "/app/api/system/reload", {});
    expect(dataOf<ReloadResult>(response)).toEqual({ restart: "after-turn" });
    expect(restartProjects).toHaveBeenCalledTimes(1);
  });

  it("Apagar asks first; only a yes audits and then stops, after the answer", async () => {
    const shutdown = vi.fn();
    const target = await boot({ admin: { shutdown } });
    const opened = await target.send("POST", "/app/api/system/shutdown", {});
    const asked = dataOf<{ status: string; promptId: string; prompt: { kind: string } }>(opened);
    expect(asked.prompt.kind).toBe("confirm/shutdown");
    expect(shutdown).not.toHaveBeenCalled();
    expect((await target.answer(asked.promptId, "yes")).status).toBe(200);
    expect(shutdown).not.toHaveBeenCalled();
    expect(await target.auditText()).toContain('"shutdown"');
    await vi.waitFor(() => expect(shutdown).toHaveBeenCalledTimes(1), { timeout: 2_000 });
  });

  it("a plane without a stop hook refuses Apagar", async () => {
    expect((await (await boot()).send("POST", "/app/api/system/shutdown", {})).status).toBe(409);
  });
});

describe("onboarding facts (§5.7)", () => {
  it("asks for the language first and reports OpenRouter and Ollama", async () => {
    const target = await boot({ admin: { ollama: () => Promise.resolve({ running: true, models: [{ name: "qwen3-coder:30b", sizeBytes: undefined, parameterSize: undefined }] }) } });
    const state = dataOf<OnboardingState>(await target.send("GET", "/app/api/onboarding"));
    expect(state).toMatchObject({ needsLanguage: true, onboarded: false, providersReady: 0, openrouter: { connected: false }, ollama: { running: true, otherUser: false }, recentProjects: [] });
    await target.send("PUT", "/app/api/settings", { webOnboarded: true });
    expect(dataOf<OnboardingState>(await target.send("GET", "/app/api/onboarding")).onboarded).toBe(true);
  });

  // The bundled Kilo has a keyEnv and keyOptional: it runs with no key, and one only raises its limits.
  function withKeyless(quotas: Provider["quotas"] = []): ReturnType<typeof adminCatalog> {
    const catalog = adminCatalog();
    const alpha = catalog.providers.find((provider) => provider.id === "alpha") as Provider;
    const kilo: Provider = { ...alpha, id: "kilo", name: "Kilo", keyEnv: "KILO_API_KEY", keyOptional: true, rank: 8, privacy: { ...alpha.privacy, trainsOnFreeTier: "yes" }, quotas };
    return { ...catalog, providers: [...catalog.providers, kilo] };
  }

  it("offers a keyless provider that takes an optional key (TUI firstRunPrompt rule) and does not count it as a key", async () => {
    const target = await boot({ catalog: withKeyless() });
    const state = dataOf<OnboardingState>(await target.send("GET", "/app/api/onboarding"));
    expect(state.keyless).toEqual({ provider: "kilo", name: "Kilo", shared: false, mayTrain: true });
    expect(state.providersReady).toBe(1);
    expect(state.keysReady).toBe(0);
  });

  it("the keyless card carries the hourly limit and whether the network shares it (the TUI trust card's facts)", async () => {
    const hour: Provider["quotas"][number] = { id: "free-per-hour", unit: "requests", limit: 200, window: "hour", reset: { kind: "unspecified" }, scope: "ip", counter: "shared", keyState: "without-key", basis: "official-docs", sources: ["https://example.com/q"], verifiedAt: "2026-12-04", confidence: "high" };
    const target = await boot({ catalog: withKeyless([hour]) });
    expect(dataOf<OnboardingState>(await target.send("GET", "/app/api/onboarding")).keyless).toEqual({ provider: "kilo", name: "Kilo", hourly: 200, shared: true, mayTrain: true });
    await target.close();
    const perKey = await boot({ catalog: withKeyless([{ ...hour, scope: "key" }]) });
    expect(dataOf<OnboardingState>(await perKey.send("GET", "/app/api/onboarding")).keyless).toMatchObject({ hourly: 200, shared: false });
  });

  it("counts a saved key as ready with a key", async () => {
    const target = await boot({ catalog: withKeyless(), keys: { ALPHA_API_KEY: { value: "sk-alpha-0123456789", source: "file" } } });
    expect(dataOf<OnboardingState>(await target.send("GET", "/app/api/onboarding")).keysReady).toBe(1);
  });
});
