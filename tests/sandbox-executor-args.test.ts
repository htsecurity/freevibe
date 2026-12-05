import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { containerArguments, verifyContainer } from "../src/agent/sandbox/container-args.js";
import { containerInspectOutputSchema, imageInspectOutputSchema } from "../src/agent/sandbox/engine/inspect-schema.js";

const fromFixture = async (file: string): Promise<unknown> => JSON.parse(await readFile(new URL(`./fixtures/sandbox-engine/${file}`, import.meta.url), "utf8"));

it("uses literal environment and mounts and verifies Docker's effective hardening before attach", async () => {
  const [container] = containerInspectOutputSchema.parse(await fromFixture("container-inspect.json"));
  const [image] = imageInspectOutputSchema.parse(await fromFixture("image-inspect-loaded.json"));
  if (!container || !image) throw new Error("Missing recorded Docker fixture");
  const args = containerArguments({
    id: "s1", name: "fv-s1-1", imageId: image.Id, workspace: "/w/.freevibe-work/s1/ws",
    runDir: "/w/.freevibe-work/s1/run", relativeCwd: "", command: "true", timeoutMs: 120_000,
  });
  expect(args.argv).toEqual(expect.arrayContaining(["--network", "none", "--pull", "never", "FREEVIBE_CMD=true"]));
  expect(verifyContainer(container, image, args)).toBe(true);
  expect(verifyContainer({ ...container, HostConfig: { ...container.HostConfig, NetworkMode: "host" } }, image, args)).toBe(false);
  expect(verifyContainer({ ...container, Config: { ...container.Config, Env: [...(container.Config.Env ?? []), "ANOTHER_KEY=unexpected"] } }, image, args)).toBe(false);
});
