/**
 * Ajustes, Privacidad, Uso y cuotas (web spec §5.6, §2.6 settings, SC-16): the settings view and patch
 * (shell only from the detected list, never `full`, field names in the audit, restart for local-model
 * fields), the privacy rows, the usage rows, and the audited, rate-limited token show (SC-18).
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrivacyRowWire, SettingsSavedView, SettingsView, ShellOption, UsageRowWire } from "../src/web/protocol-admin.js";
import { bootAdmin, dataOf, errorOf, type AdminRig, type AdminRigOptions } from "./helpers/admin-plane.js";
import { useTempHome } from "./helpers/catalog-files.js";

const SHELLS: readonly ShellOption[] = [{ path: "/bin/zsh", label: "zsh" }, { path: "/bin/bash", label: "bash" }];

let dir: string;
let home: { cleanup: () => Promise<void> };
let rig: AdminRig | undefined;

beforeEach(async () => {
  home = await useTempHome();
  dir = await mkdtemp(join(tmpdir(), "fv-admin-settings-"));
});
afterEach(async () => {
  await rig?.close();
  rig = undefined;
  await rm(dir, { recursive: true, force: true });
  await home.cleanup();
});

async function boot(options: Omit<AdminRigOptions, "dir"> = {}): Promise<AdminRig> {
  rig = await bootAdmin({ dir, ...options, admin: { shells: () => Promise.resolve(SHELLS), ...options.admin } });
  return rig;
}

describe("GET/PUT /app/api/settings", () => {
  it("reads the app.json and config.json fields the pages show", async () => {
    const target = await boot();
    const view = dataOf<SettingsView>(await target.send("GET", "/app/api/settings"));
    expect(view).toMatchObject({ lang: "es", mode: "ask", shell: "auto", webShell: true, webOnboarded: false, dashboardTokenInPage: false, thinking: false });
  });

  it("saves a patch, audits only the field names, and restarts for local-model fields", async () => {
    const reload = vi.fn(() => undefined);
    const target = await boot({ admin: { gateway: () => ({ port: 1, baseUrl: "http://127.0.0.1:1/v1", usage: { events: () => [], daily: () => [] } as never, cooldowns: { active: () => [] } as never, reload }) } });
    const plain = await target.send("PUT", "/app/api/settings", { mode: "auto-edit", webShell: false, shell: "/bin/bash" });
    expect(plain.status).toBe(200);
    expect(dataOf<SettingsSavedView>(plain)).toMatchObject({ mode: "auto-edit", webShell: false, shell: "/bin/bash", restart: "none" });
    expect(target.app()).toMatchObject({ mode: "auto-edit", webShell: false, shell: "/bin/bash" });
    expect(reload).not.toHaveBeenCalled();
    const local = await target.send("PUT", "/app/api/settings", { localNumCtx: 32_768, thinking: true });
    expect(dataOf<SettingsSavedView>(local).restart).toBe("now");
    expect(reload).toHaveBeenCalledTimes(1);
    const audit = await target.auditText();
    expect(audit).toContain('"fields":"mode,shell,webShell"');
    expect(audit).not.toContain("/bin/bash");
  });

  it("SC-16: refuses a shell that is not in the detected list; auto clears the saved one", async () => {
    const target = await boot();
    const refused = await target.send("PUT", "/app/api/settings", { shell: "/tmp/evil.sh" });
    expect(refused.status).toBe(400);
    expect(errorOf(refused).message.es).toContain("lista");
    expect(target.app().shell).toBeUndefined();
    await target.send("PUT", "/app/api/settings", { shell: "/bin/zsh" });
    expect(target.app().shell).toBe("/bin/zsh");
    await target.send("PUT", "/app/api/settings", { shell: "auto" });
    expect("shell" in target.app()).toBe(false);
    expect(dataOf<readonly ShellOption[]>(await target.send("GET", "/app/api/settings/shells"))).toEqual(SHELLS);
  });

  it("refuses mode full, unknown fields and an empty patch", async () => {
    const target = await boot();
    for (const body of [{ mode: "full" }, { colour: "red" }, {}]) expect((await target.send("PUT", "/app/api/settings", body)).status).toBe(400);
    expect(target.app().mode).toBe("ask");
  });

  it("the page-token switch is saved in config.json and reloads the gateway context", async () => {
    const reload = vi.fn(() => undefined);
    const target = await boot({ admin: { gateway: () => ({ port: 1, baseUrl: "http://127.0.0.1:1/v1", usage: { events: () => [], daily: () => [] } as never, cooldowns: { active: () => [] } as never, reload }) } });
    const saved = await target.send("PUT", "/app/api/settings", { dashboardTokenInPage: true });
    expect(dataOf<SettingsSavedView>(saved)).toMatchObject({ dashboardTokenInPage: true });
    expect(target.config().dashboardTokenInPage).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

describe("Privacidad and Uso y cuotas", () => {
  it("lists a privacy verdict per provider and a usage row per provider", async () => {
    const target = await boot();
    const privacy = dataOf<readonly PrivacyRowWire[]>(await target.send("GET", "/app/api/privacy"));
    expect(privacy.find((row) => row.provider === "local")).toMatchObject({ verdict: "local" });
    expect(privacy.find((row) => row.provider === "alpha")).toMatchObject({ verdict: "unknown", ready: false });
    const usage = dataOf<readonly UsageRowWire[]>(await target.send("GET", "/app/api/usage"));
    expect(usage.find((row) => row.provider === "alpha")).toMatchObject({ state: "no-key", today: { requests: 0 } });
    const refreshed = await target.send("POST", "/app/api/usage/refresh", {});
    expect(refreshed.status).toBe(200);
  });
});

describe("SC-18: showing the gateway key", () => {
  it("is audited each time and limited to 5 a minute", async () => {
    const target = await boot();
    const statuses: number[] = [];
    for (let attempt = 0; attempt < 6; attempt += 1) statuses.push((await target.send("POST", "/app/api/tools/connection/token", { purpose: "show" })).status);
    expect(statuses).toEqual([200, 200, 200, 200, 200, 429]);
    await target.rig.plane.flush();
    expect((await target.auditText()).match(/"token\.show"/gu)?.length).toBe(5);
  });
});
