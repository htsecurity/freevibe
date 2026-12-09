import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { containerArguments, verifyContainer } from "../src/agent/sandbox/container-args.js";
import { containerInspectOutputSchema, imageInspectOutputSchema } from "../src/agent/sandbox/engine/inspect-schema.js";
import { diffSandboxWorkspace } from "../src/agent/sandbox/manager.js";
import { reviewedApply } from "./helpers/quiet-copy.js";

const fromFixture = async (file: string): Promise<unknown> =>
  JSON.parse(await readFile(new URL(`./fixtures/sandbox-engine/${file}`, import.meta.url), "utf8"));

describe("persistent online sandbox & workspace sync", () => {
  it("supports bridge network mode with DNS while verifying all other hardening invariants", async () => {
    const [container] = containerInspectOutputSchema.parse(await fromFixture("container-inspect.json"));
    const [image] = imageInspectOutputSchema.parse(await fromFixture("image-inspect-loaded.json"));
    if (!container || !image) throw new Error("Missing fixture");

    const args = containerArguments({
      id: "s1",
      name: "fv-s1-1",
      imageId: image.Id,
      workspace: "/w/.freevibe-work/s1/ws",
      runDir: "/w/.freevibe-work/s1/run",
      relativeCwd: "",
      command: "npm install",
      timeoutMs: 120_000,
      network: "bridge",
    });

    expect(args.networkMode).toBe("bridge");
    expect(args.argv).toEqual(expect.arrayContaining(["--network", "bridge", "--dns", "1.1.1.1"]));
    const onlineContainer = {
      ...container,
      Config: {
        ...container.Config,
        Env: (container.Config.Env ?? []).map((row) => (row.startsWith("FREEVIBE_CMD=") ? "FREEVIBE_CMD=npm install" : row)),
      },
      HostConfig: { ...container.HostConfig, NetworkMode: "bridge" },
    };
    expect(verifyContainer(onlineContainer, image, args)).toBe(true);
    expect(verifyContainer({ ...onlineContainer, HostConfig: { ...onlineContainer.HostConfig, NetworkMode: "none" } }, image, args)).toBe(false);
  });

  it("diffs and safely applies changes from sandbox workspace back to the real project while skipping .env and symlinks", async () => {
    const base = await mkdtemp(join(tmpdir(), "fv-sb-sync-"));
    const hostDir = join(base, "host");
    const sbDir = join(base, "sandbox");
    await mkdir(join(hostDir, "src"), { recursive: true });
    await mkdir(join(sbDir, "src"), { recursive: true });
    await writeFile(join(hostDir, "src", "app.ts"), "export const v = 1;\n");
    await writeFile(join(sbDir, "src", "app.ts"), "export const v = 2;\n");
    await writeFile(join(sbDir, "src", "new.ts"), "export const added = true;\n");
    await writeFile(join(sbDir, ".env"), "SECRET=bad\n");
    await symlink("/etc/passwd", join(sbDir, "link.txt"));

    try {
      const diffs = await diffSandboxWorkspace(hostDir, sbDir);
      expect(diffs.map((d) => `${d.kind}:${d.path}`)).toEqual(["modified:src/app.ts", "added:src/new.ts"]);

      const applied = await reviewedApply(hostDir, sbDir);
      expect(applied.applied).toEqual(["src/app.ts", "src/new.ts"]);
      expect(await readFile(join(hostDir, "src", "app.ts"), "utf8")).toBe("export const v = 2;\n");
      expect(await readFile(join(hostDir, "src", "new.ts"), "utf8")).toBe("export const added = true;\n");
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });
});
