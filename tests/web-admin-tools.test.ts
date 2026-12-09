/**
 * Herramientas (web spec §2.6 tools): the catalog, configure previews made and held on the server (the
 * same plan as `freevibe configure`, token redacted), apply behind `confirm/configure-apply` that writes
 * exactly the held plan once and refuses a file changed since the preview, and the IDE install behind
 * `confirm/ide-apply` through the injected runner.
 */
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bundledCatalogDir, loadCatalogFrom } from "../src/catalog/load.js";
import { findTarget } from "../src/configure/registry.js";
import { toolsCatalog } from "../src/web/ops/tools.js";
import { planContext, planTarget } from "../src/configure/run.js";
import type { DetectContext } from "../src/configure/types.js";
import type { ApplyOutcomeWire, ConfigurePreview, IdePreview, ToolsCatalog } from "../src/web/protocol-admin.js";
import type { AdminGateway } from "../src/web/admin.js";
import { bootAdmin, dataOf, type AdminRig } from "./helpers/admin-plane.js";
import { GATEWAY_TOKEN } from "./helpers/app-plane.js";
import { useTempHome } from "./helpers/catalog-files.js";
import { testConfig } from "./helpers/fixtures.js";

let dir: string;
let machine: DetectContext;
let home: { cleanup: () => Promise<void> };
let rig: AdminRig | undefined;

beforeEach(async () => {
  home = await useTempHome();
  dir = await mkdtemp(join(tmpdir(), "fv-admin-tools-"));
  const userHome = join(dir, "home");
  const bin = join(dir, "bin");
  await mkdir(userHome, { recursive: true });
  await mkdir(bin, { recursive: true });
  // Linux: no /Applications lookup, so the only editor CLI is the one a test puts in bin.
  machine = { home: userHome, env: { PATH: bin, HOME: userHome }, platform: "linux" };
});
afterEach(async () => {
  await rig?.close();
  rig = undefined;
  await rm(dir, { recursive: true, force: true });
  await home.cleanup();
});

async function boot(runIdeInstall?: () => Promise<number>): Promise<AdminRig> {
  rig = await bootAdmin({ dir, admin: { machine, ...(runIdeInstall !== undefined ? { runIdeInstall } : {}) } });
  return rig;
}

async function confirmYes(target: AdminRig, path: string, body: unknown): Promise<void> {
  const opened = await target.send("POST", path, body);
  expect(opened.status).toBe(200);
  const asked = dataOf<{ status: string; promptId: string }>(opened);
  expect(asked.status).toBe("awaiting-consent");
  expect((await target.answer(asked.promptId, "yes")).status).toBe(200);
}

const outcomeOf = async (target: AdminRig, previewId: string): Promise<ApplyOutcomeWire> => dataOf<ApplyOutcomeWire>(await target.send("GET", `/app/api/tools/outcome/${previewId}`));

describe("GET /app/api/tools/catalog", () => {
  it("lists the configure targets and the editors", async () => {
    const catalog = dataOf<ToolsCatalog>(await (await boot()).send("GET", "/app/api/tools/catalog"));
    expect(catalog.targets.map((target) => target.id)).toContain("aider");
    expect(catalog.editors.map((editor) => editor.id)).toContain("code");
  });
});

describe("toolsCatalog (P39, P97)", () => {
  it("titles each group as `freevibe tools` does and names the configure target of a card", async () => {
    const catalog = toolsCatalog(await loadCatalogFrom(bundledCatalogDir()));
    const agents = catalog.groups.find((group) => group.id === "agent-cli");
    expect(agents?.title).toEqual({ en: "Coding agents (terminal)", es: "Agentes de código (terminal)" });
    expect(agents?.items.find((item) => item.id === "aider")).toMatchObject({ configurable: true, configureTarget: "aider" });
    const builders = catalog.groups.find((group) => group.id === "app-builder");
    expect(builders?.title.es).toBe("Creadores de apps");
    expect(builders?.items.every((item) => item.configureTarget === undefined)).toBe(true);
  });
});

describe("configure: preview, then apply the held plan", () => {
  it("the preview is the classic wizard's plan with the gateway token redacted", async () => {
    const target = await boot();
    const response = await target.send("POST", "/app/api/tools/configure/preview", { tool: "aider" });
    expect(response.status).toBe(200);
    const preview = dataOf<ConfigurePreview>(response);
    const aider = findTarget("aider");
    if (aider === undefined) throw new Error("aider target missing");
    const classic = await planTarget(aider, planContext(machine, testConfig(), "coder", false));
    expect(preview.status).toBe(classic.status);
    expect(preview.files.map((file) => file.path)).toEqual(classic.files.map((file) => file.path));
    expect(classic.files.some((file) => file.after.includes(GATEWAY_TOKEN))).toBe(true);
    expect(response.text).not.toContain(GATEWAY_TOKEN);
    expect(preview.previewId).toMatch(/^[A-Za-z0-9_-]{22}$/u);
  });

  it("apply writes the files after a yes, once, and audits the tool", async () => {
    const target = await boot();
    const { previewId, files } = dataOf<ConfigurePreview>(await target.send("POST", "/app/api/tools/configure/preview", { tool: "aider" }));
    await confirmYes(target, "/app/api/tools/configure/apply", { previewId });
    await vi.waitFor(async () => expect((await outcomeOf(target, previewId)).state).toBe("done"));
    const written = await readFile(files[0]?.path ?? "", "utf8");
    expect(written).toContain(GATEWAY_TOKEN);
    expect(await target.auditText()).toContain('"configure.apply"');
    expect((await target.send("POST", "/app/api/tools/configure/apply", { previewId })).status).toBe(404);
  });

  it("a file changed after the preview stops the write", async () => {
    const target = await boot();
    const { previewId, files } = dataOf<ConfigurePreview>(await target.send("POST", "/app/api/tools/configure/preview", { tool: "aider" }));
    const path = files[0]?.path ?? "";
    await writeFile(path, "# edited by the user meanwhile\n");
    await confirmYes(target, "/app/api/tools/configure/apply", { previewId });
    await vi.waitFor(async () => expect((await outcomeOf(target, previewId)).state).toBe("failed"));
    const outcome = await outcomeOf(target, previewId);
    expect(outcome.state === "failed" ? outcome.reason.es : "").toContain("ha cambiado");
    expect(await readFile(path, "utf8")).toBe("# edited by the user meanwhile\n");
  });

  it("an unknown tool is 404 and a forged preview id is 404", async () => {
    const target = await boot();
    expect((await target.send("POST", "/app/api/tools/configure/preview", { tool: "nope" })).status).toBe(404);
    expect((await target.send("POST", "/app/api/tools/configure/apply", { previewId: "A".repeat(22) })).status).toBe(404);
  });
});

describe("IDE: preview, then install through the editor's CLI", () => {
  it("without the editor CLI the preview only has steps and apply is refused", async () => {
    const target = await boot();
    const preview = dataOf<IdePreview>(await target.send("POST", "/app/api/tools/ide/preview", { editor: "code" }));
    expect(preview.installable).toBe(false);
    expect(preview.steps.length).toBeGreaterThan(0);
    expect(JSON.stringify(preview)).not.toContain(GATEWAY_TOKEN);
    expect((await target.send("POST", "/app/api/tools/ide/apply", { previewId: preview.previewId })).status).toBe(409);
  });

  // The fake editor CLI is a POSIX shell script; Windows looks up code.cmd via PATHEXT.
  it.skipIf(process.platform === "win32")("with the CLI, a yes runs the install once and records the outcome", async () => {
    const cli = join(dir, "bin", "code");
    await writeFile(cli, "#!/bin/sh\nexit 0\n");
    await chmod(cli, 0o755);
    const install = vi.fn(() => Promise.resolve(0));
    const target = await boot(install);
    const preview = dataOf<IdePreview>(await target.send("POST", "/app/api/tools/ide/preview", { editor: "code", extension: "kilo" }));
    expect(preview.installable).toBe(true);
    await confirmYes(target, "/app/api/tools/ide/apply", { previewId: preview.previewId });
    await vi.waitFor(async () => expect((await outcomeOf(target, preview.previewId)).state).toBe("done"));
    expect(install).toHaveBeenCalledTimes(1);
    expect(await target.auditText()).toContain('"ide.apply"');
  });
});

describe("S8-R2-02: previews point at the gateway serving the page", () => {
  const RUNNING_PORT = 4381;
  const running = { port: RUNNING_PORT, baseUrl: `http://127.0.0.1:${RUNNING_PORT}/v1`, usage: undefined, cooldowns: undefined, reload: () => undefined } as unknown as AdminGateway;

  it("the configure preview's base URL is the running gateway's port, not config.port", async () => {
    rig = await bootAdmin({ dir, config: { port: 4141 }, admin: { machine, gateway: () => running } });
    const preview = dataOf<ConfigurePreview>(await rig.send("POST", "/app/api/tools/configure/preview", { tool: "aider" }));
    const text = preview.files.map((file) => file.after).join("\n");
    expect(text).toContain(`127.0.0.1:${RUNNING_PORT}/v1`);
    expect(text).not.toContain("127.0.0.1:4141");
  });

  it("the IDE steps name the running gateway's base URL", async () => {
    rig = await bootAdmin({ dir, config: { port: 4141 }, admin: { machine, gateway: () => running } });
    const preview = dataOf<IdePreview>(await rig.send("POST", "/app/api/tools/ide/preview", { editor: "code", extension: "kilo" }));
    const steps = preview.steps.map((step) => step.en).join("\n");
    expect(steps).toContain(`127.0.0.1:${RUNNING_PORT}/v1`);
    expect(steps).not.toContain(":4141");
  });

  it("without a running gateway the plan falls back to config.port", async () => {
    rig = await bootAdmin({ dir, config: { port: 4141 }, admin: { machine } });
    const preview = dataOf<ConfigurePreview>(await rig.send("POST", "/app/api/tools/configure/preview", { tool: "aider" }));
    expect(preview.files.map((file) => file.after).join("\n")).toContain("127.0.0.1:4141/v1");
  });
});
