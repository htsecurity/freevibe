/**
 * The image guard on every persistent sandbox open (audit 5.3): `docker save` plus a sha256 of the whole
 * image ran each time. With a kept archive (`<sha256>.tar`, owner-only, one link) nothing is saved or
 * hashed; loadTarball re-hashes the archive before it is ever used. Fake docker binary, no VM.
 */
import { chmod, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createDockerCli } from "../src/agent/sandbox/engine/docker-cli.js";
import { IMAGE_PIN } from "../src/agent/sandbox/gate.js";
import { createHostSpawnerForTests } from "../src/agent/sandbox/host-spawn.js";
import { keepImageArchive } from "../src/agent/sandbox/session.js";
import { allBinariesIn, createFakeBin, type FakeBinFolder, type FakeReply } from "./helpers/fake-docker.js";

const SOCKET = "unix:///var/run/docker.sock" as const;
const KEPT = `${"a".repeat(64)}.tar`;

let fake: FakeBinFolder;
let home: string;
let savedHome: string | undefined;

beforeEach(async () => {
  fake = await createFakeBin();
  home = join(await realpath(await mkdtemp(join(tmpdir(), "fv-img-home-"))), "fvhome");
  await mkdir(home);
  savedHome = process.env.FREEVIBE_HOME;
  process.env.FREEVIBE_HOME = home;
});

afterEach(async () => {
  if (savedHome === undefined) Reflect.deleteProperty(process.env, "FREEVIBE_HOME");
  else process.env.FREEVIBE_HOME = savedHome;
  await fake.cleanup();
  await rm(join(home, ".."), { recursive: true, force: true });
});

async function docker(replies: readonly FakeReply[]): Promise<ReturnType<typeof createDockerCli>> {
  const file = await fake.write("docker", replies);
  return createDockerCli(createHostSpawnerForTests({ binaryFolders: allBinariesIn(fake.dir) }), file, SOCKET);
}

const imageDir = (): string => join(home, "sandboxes", "image");

/** `docker image inspect` of the pinned image (the recorded fixture, as the engine client tests use it). */
async function inspectReply(): Promise<FakeReply> {
  const loaded = JSON.parse(await readFile(new URL("./fixtures/sandbox-engine/image-inspect-loaded.json", import.meta.url), "utf8")) as { Id: string }[];
  return { match: ["inspect"], stdout: JSON.stringify([{ ...loaded[0], Id: IMAGE_PIN.acceptedIds[0] }]) };
}

describe("keepImageArchive", () => {
  it.skipIf(process.platform === "win32")("a kept archive is reused: no docker call, no save, no hashing", async () => {
    await mkdir(imageDir(), { recursive: true, mode: 0o700 });
    await chmod(imageDir(), 0o700);
    await writeFile(join(imageDir(), KEPT), "tar-bytes", { mode: 0o600 });
    const result = await keepImageArchive(await docker([]));
    expect(result).toEqual({ ok: true, value: join(imageDir(), KEPT) });
    expect(await fake.calls()).toEqual([]);
  });

  it.skipIf(process.platform === "win32")("with no archive yet, the pinned image is saved", async () => {
    const real = await docker([await inspectReply()]);
    const cli = { ...real, save: async (reference: string, outPath: string) => (await writeFile(outPath, "tar-bytes"), real.save(reference, outPath)) };
    const result = await keepImageArchive(cli);
    expect(result.ok).toBe(true);
    expect((await fake.calls()).some((call) => call.argv[2] === "save")).toBe(true);
    expect((await readdir(imageDir())).filter((name) => name.endsWith(".tar"))).toHaveLength(1);
  });

  it.skipIf(process.platform === "win32")("an archive another user could write is not trusted: saved again", async () => {
    await mkdir(imageDir(), { recursive: true, mode: 0o700 });
    await chmod(imageDir(), 0o700);
    await writeFile(join(imageDir(), KEPT), "tar-bytes", { mode: 0o666 });
    await chmod(join(imageDir(), KEPT), 0o666);
    const real = await docker([await inspectReply()]);
    const cli = { ...real, save: async (reference: string, outPath: string) => (await writeFile(outPath, "tar-bytes-2"), real.save(reference, outPath)) };
    expect((await keepImageArchive(cli)).ok).toBe(true);
    expect((await fake.calls()).some((call) => call.argv[2] === "save")).toBe(true);
  });
});
