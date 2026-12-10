import { chmod, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { catalogToolBins, gatewayCheck, KNOWN_AGENTS, modeCheck, nodeCheck, permissionChecks, programList, recommendationCheck } from "../src/commands/doctor.js";
import { bundledCatalogDir, loadCatalogFrom } from "../src/catalog/load.js";
import { setLang } from "../src/lib/lang.js";
import { findExecutable } from "../src/providers/executables.js";
import { pickDefaultLocalModel, recommendLocalModel } from "../src/providers/ollama.js";
import { richCatalog, useTempHome } from "./helpers/catalog-files.js";

const GB = 1024 ** 3;
const { localModels } = richCatalog();

let home: string;
let cleanup: () => Promise<void>;
beforeEach(async () => {
  ({ home, cleanup } = await useTempHome());
});
afterEach(async () => {
  await cleanup();
});

describe("findExecutable", () => {
  it.skipIf(process.platform === "win32")("finds an executable on PATH and ignores non-executable files", async () => {
    const bin = join(home, "bin");
    const other = join(home, "other");
    await mkdir(bin);
    await mkdir(other);
    await writeFile(join(bin, "fakecli"), "#!/bin/sh\necho hi\n", { mode: 0o755 });
    await writeFile(join(other, "notexec"), "data", { mode: 0o644 });
    await mkdir(join(other, "adir"));
    const env = { PATH: [other, bin].join(":") };
    expect(await findExecutable("fakecli", { env })).toBe(join(bin, "fakecli"));
    expect(await findExecutable("notexec", { env })).toBeUndefined();
    expect(await findExecutable("adir", { env })).toBeUndefined();
    expect(await findExecutable("missing", { env })).toBeUndefined();
  });

  it("never resolves names with path separators", async () => {
    const env = { PATH: home };
    expect(await findExecutable("../etc/passwd", { env })).toBeUndefined();
    expect(await findExecutable("a/b", { env })).toBeUndefined();
    expect(await findExecutable("", { env })).toBeUndefined();
  });

  it("uses PATHEXT and ; on Windows", async () => {
    const bin = join(home, "winbin");
    await mkdir(bin);
    await writeFile(join(bin, "tool.cmd"), "@echo hi");
    const env = { Path: `C:\\nowhere;${bin}`, PATHEXT: ".EXE;.CMD" };
    expect(await findExecutable("tool", { env, platform: "win32" })).toBe(join(bin, "tool.cmd"));
    expect(await findExecutable("other", { env, platform: "win32" })).toBeUndefined();
  });
});

describe("local model recommendation", () => {
  it("picks the biggest catalog model that fits in RAM", () => {
    expect(recommendLocalModel(localModels, 4 * GB)).toBeUndefined();
    expect(recommendLocalModel(localModels, 8 * GB)?.id).toBe("small-coder:3b");
    expect(recommendLocalModel(localModels, 24 * GB)?.id).toBe("mid-coder:14b");
    expect(recommendLocalModel(localModels, 64 * GB)?.id).toBe("big-coder:32b");
  });

  it("pre-selects the best installed model for the RAM, then the configured one, then the first", () => {
    const installed = ["llama3.2:latest", "small-coder:3b", "big-coder:32b", "mid-coder:14b"];
    expect(pickDefaultLocalModel(installed, localModels, 24 * GB)).toBe(3);
    expect(pickDefaultLocalModel(installed, localModels, 64 * GB)).toBe(2);
    expect(pickDefaultLocalModel(["foo", "bar"], localModels, 64 * GB, "bar")).toBe(1);
    expect(pickDefaultLocalModel(["foo", "bar"], localModels, 64 * GB)).toBe(0);
    expect(pickDefaultLocalModel(["small-coder:3b", "x"], localModels, 4 * GB, "x")).toBe(1);
  });

  it("treats name and name:latest as the same model", () => {
    const mid = localModels.find((model) => model.id === "mid-coder:14b");
    if (!mid) throw new Error("fixture changed");
    expect(pickDefaultLocalModel(["other", "mid:latest"], [{ ...mid, id: "mid" }], 32 * GB)).toBe(1);
    expect(pickDefaultLocalModel(["other", "mid"], [{ ...mid, id: "mid:latest" }], 32 * GB)).toBe(1);
  });
});

describe("doctor checks", () => {
  it("Node 22 or newer is fine", () => {
    expect(nodeCheck("22.0.0")).toEqual({ status: "ok", label: "Node.js 22.0.0" });
    expect(nodeCheck("25.8.2").status).toBe("ok");
  });

  it("Node 20 and 21 run with a warning (the same policy as the launcher), and the fix is the installer", () => {
    const check = nodeCheck("20.11.1", "darwin");
    expect(check.status).toBe("warn");
    expect(check.labelText).toEqual({
      en: "Node.js 20.11.1 runs freevibe, but freevibe is tested on 22 or newer. The installer gives freevibe its own copy without touching yours (paste the line below)",
      es: "Node.js 20.11.1 ejecuta freevibe, pero freevibe está probado con la 22 o superior. El instalador le da a freevibe su propia copia sin tocar la tuya (pega la línea de abajo)",
    });
    expect(check.fix).toBe("curl -fsSL https://raw.githubusercontent.com/htsecurity/freevibe/main/install.sh | sh");
    expect(check.paste).toBe(true);
    expect(nodeCheck("21.7.3", "linux").status).toBe("warn");
  });

  it("below Node 20 fails, with the installer as the fix (nodejs.org on Windows, where it does not run)", () => {
    const check = nodeCheck("18.20.8", "linux");
    expect(check.status).toBe("fail");
    expect(check.labelText?.en).toBe("Node.js 18.20.8 is too old (freevibe needs 22 or newer). The installer gives freevibe its own copy without touching yours (paste the line below)");
    expect(check.labelText?.es).toBe("Node.js 18.20.8 es demasiado antiguo (freevibe necesita la 22 o superior). El instalador le da a freevibe su propia copia sin tocar la tuya (pega la línea de abajo)");
    expect(check.fix).toBe("curl -fsSL https://raw.githubusercontent.com/htsecurity/freevibe/main/install.sh | sh");
    const windows = nodeCheck("18.20.8", "win32");
    expect(windows.labelText?.en).toBe("Node.js 18.20.8 is too old (freevibe needs 22 or newer)");
    expect(windows.fix).toBe("https://nodejs.org/en/download");
    expect(windows.paste).toBeUndefined();
    expect(nodeCheck("20.11.1", "win32")).toEqual(expect.objectContaining({ status: "warn", fix: "https://nodejs.org/en/download" }));
  });

  it("flags loose permissions with a chmod fix", () => {
    expect(modeCheck("/x", 0o40700, 0o700).status).toBe("ok");
    const loose = modeCheck("/x/keys.env", 0o100644, 0o600);
    expect(loose.status).toBe("warn");
    expect(loose.fix).toBe('chmod 600 "/x/keys.env"');
  });

  it.skipIf(process.platform === "win32")("checks the real folder and keys file modes", async () => {
    const keys = join(home, "keys.env");
    await chmod(home, 0o700);
    await writeFile(keys, "A=1\n", { mode: 0o644 });
    await chmod(keys, 0o644);
    const checks = await permissionChecks(home, keys);
    expect(checks.map((check) => check.status)).toEqual(["ok", "warn"]);
  });

  it("suggests pulling the best model, picking it if installed, or nothing if already in use", () => {
    const best = recommendLocalModel(localModels, 24 * GB);
    expect(recommendationCheck(best, 24, [], undefined)[0]?.fix).toBe("ollama pull mid-coder:14b");
    expect(recommendationCheck(best, 24, ["mid-coder:14b"], undefined)[0]?.fix).toBe("freevibe setup");
    expect(recommendationCheck(best, 24, ["mid-coder:14b"], "mid-coder:14b")).toEqual([]);
    expect(recommendationCheck(undefined, 4, [], undefined)).toEqual([]);
  });

  it("counts any installed catalog model of the recommended tier, and says when family:latest may be it", () => {
    const tier = [...localModels, { ...localModels[1], id: "other-mid:20b", name: "Other Mid 20B", minMemoryGb: 16 }] as typeof localModels;
    const best = recommendLocalModel(tier, 24 * GB);
    const sibling = recommendationCheck(best, 24, ["other-mid:20b"], undefined, tier);
    expect(sibling[0]?.fix).toBe("freevibe setup");
    expect(sibling[0]?.label).toContain("Other Mid 20B");
    expect(recommendationCheck(best, 24, ["other-mid:20b"], "other-mid:20b", tier)).toEqual([]);
    // A smaller catalog model is not the best fit: still suggest the pull.
    expect(recommendationCheck(best, 24, ["small-coder:3b"], undefined, tier)[0]?.fix).toBe("ollama pull mid-coder:14b");
    const family = recommendationCheck(best, 24, ["mid-coder:latest"], undefined, tier)[0];
    expect(family?.fix).toBe("ollama pull mid-coder:14b");
    expect(family?.label).toContain("you have mid-coder:latest, which may already be this model");
    expect(recommendationCheck(best, 24, ["mid-coder-x:latest"], undefined, tier)[0]?.label).not.toContain("you have");
  });

  it("skips mode checks on Windows", async () => {
    expect(await permissionChecks(home, join(home, "keys.env"), "win32")).toEqual([]);
  });
});

describe("doctor's program list", () => {
  it("looks for the command a catalog tool really installs, not its catalog id", async () => {
    const catalog = await loadCatalogFrom(bundledCatalogDir());
    const bins = programList(KNOWN_AGENTS, catalog, ["agent-cli"]).map((program) => program.bin);
    for (const bin of ["copilot", "vibe", "claude"]) expect(bins).toContain(bin);
    for (const id of ["copilot-cli", "mistral-vibe", "claude-code"]) expect(bins).not.toContain(id);
    expect(catalogToolBins({ id: "mistral-vibe" })).toEqual(["vibe"]);
    expect(catalogToolBins({ id: "made-up-tool" })).toEqual(["made-up-tool"]);
  });
});

describe("the gateway line of doctor (v0.4 run-install-web 2)", () => {
  afterEach(() => { setLang("en"); });

  it("is a green check only when the running gateway is this freevibe's version", () => {
    setLang("en");
    expect(gatewayCheck("0.4.0", "0.4.0")).toMatchObject({ status: "ok", id: "gateway", label: "Gateway running (v0.4.0)" });
    expect(gatewayCheck(undefined, "0.4.0")).toMatchObject({ status: "info", id: "gateway", label: "Gateway not running", fix: "freevibe start" });
  });

  it("warns with the restart commands when the running gateway is another version, in English and Spanish", () => {
    setLang("en");
    const en = gatewayCheck("0.3.0", "0.3.4");
    expect(en.status).toBe("warn");
    expect(en.id).toBe("gateway");
    expect(en.label).toBe("The gateway that is running is v0.3.0, and this freevibe is v0.3.4. Restart it with: freevibe stop, then freevibe start");
    expect(en.labelText?.es).toBe("El gateway que está funcionando es v0.3.0 y este freevibe es v0.3.4. Reinícialo con: freevibe stop y después freevibe start");
    setLang("es");
    expect(gatewayCheck("0.3.0", "0.3.4").label).toBe(en.labelText?.es);
  });
});
