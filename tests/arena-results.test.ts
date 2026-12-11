import { createHash } from "node:crypto";
import { lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { createHostExecutor } from "../src/agent/exec/host-executor.js";
import { cloneSnapshot, snapshotProject } from "../src/arena/copy.js";
import { loadLaneDiffs, startArena, type ArenaHandle } from "../src/arena/index.js";
import { copyChanges, runCheck } from "../src/arena/results.js";
import { ALPHA, arenaRig, BETA, LIVE, scripted, type ArenaRig } from "./helpers/arena-fixtures.js";

/** The sha256 the scan keeps for an added or modified text file. */
const HASH = expect.stringMatching(/^[0-9a-f]{64}$/u);

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

async function rig(files: Readonly<Record<string, string>> = {}): Promise<ArenaRig> {
  const made = await arenaRig(files);
  cleanup.push(made.close);
  return made;
}

async function start(made: ArenaRig, spec: Record<string, unknown>): Promise<ArenaHandle> {
  const started = await startArena({ projectRoot: made.project.root, ...spec }, { gateway: made.gateway, liveModels: LIVE, lang: "en", throttleMs: 20 });
  if (!started.ok) throw new Error(`arena refused: ${started.error.code}`);
  return started.handle;
}

/** Every file under `root` (ignored ones included) → sha256. */
async function treeHashes(root: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = join(entry.parentPath, entry.name);
    out[file.slice(root.length + 1)] = createHash("sha256").update(await readFile(file)).digest("hex");
  }
  return out;
}

const SOURCE = {
  "a.txt": "a\n",
  "src/util.js": "export const x = 1;\n",
  ".gitignore": "secret.log\n",
  "secret.log": "do not copy\n",
  ".env": "TOKEN=private\n",
  "node_modules/pkg/index.js": "module.exports = 1;\n",
  "dist/old.js": "old\n",
};

it("never touches the source project, copies it with the sandbox's rules, and lists what changed against the copy's start", async () => {
  const made = await rig(SOURCE);
  const before = await treeHashes(made.project.root);
  made.beta.setHandler(scripted([
    { tool: "read_file", args: { path: "a.txt" } },
    { tool: "edit_file", args: { path: "a.txt", old_string: "a", new_string: "b\nc" } },
    { tool: "write_file", args: { path: "dist/index.html", content: "<h1>built</h1>\n" } },
    { tool: "write_file", args: { path: made.project.path("a.txt"), content: "pwned\n" } },
    { tool: "write_file", args: { path: "../project/a.txt", content: "pwned\n" } },
    { tool: "run_command", args: { command: "rm -rf ../project", why: "clean" } },
    { text: "Done." },
  ]));
  const handle = await start(made, { task: "Change a.txt and build a page.", models: [BETA] });
  const result = await handle.done;
  expect(await treeHashes(made.project.root)).toEqual(before);
  const lane = result.lanes[0];
  expect(lane?.copyPath.startsWith(join(made.copiesRoot, result.runId))).toBe(true);
  const copy = lane?.copyPath ?? "";
  // The copy holds the project minus .env (deny list), .gitignored files, node_modules and build output.
  expect(await readFile(join(copy, "src/util.js"), "utf8")).toBe(SOURCE["src/util.js"]);
  for (const missing of [".env", "secret.log", "node_modules", "dist/old.js"]) {
    await expect(lstat(join(copy, missing))).rejects.toMatchObject({ code: "ENOENT" });
  }
  expect(lane?.files).toEqual([
    { path: "a.txt", change: "modified", added: 2, removed: 1, binary: false, sha256: HASH },
    { path: "dist/index.html", change: "added", added: 1, removed: 0, binary: false, sha256: HASH },
  ]);
  expect(lane?.reportedFiles.map((file) => file.path).sort()).toEqual(["a.txt", "dist/index.html"]);
  expect(lane?.refused).toContain("rm -rf ../project");
  expect(lane?.preview).toBe("dist/index.html");
  const diffs = await loadLaneDiffs(result.runId, 1);
  expect(diffs.map((diff) => diff.path)).toEqual(["a.txt", "dist/index.html"]);
  expect(diffs[0]?.lines.filter((line) => line.kind === "add").map((line) => line.text)).toEqual(["b", "c"]);
});

it("an arena without a project starts every lane from an empty folder", async () => {
  const made = await rig({ "a.txt": "a\n" });
  made.alpha.setHandler(scripted([{ tool: "write_file", args: { path: "hello.txt", content: "hi\n" } }, { text: "Done." }]));
  const started = await startArena({ task: "Write hello.", models: [ALPHA] }, { gateway: made.gateway, liveModels: LIVE, lang: "en" });
  if (!started.ok) throw new Error("refused");
  const result = await started.handle.done;
  expect(await readdir(result.lanes[0]?.copyPath ?? "")).toEqual(["hello.txt"]);
  expect(result.lanes[0]?.files).toEqual([{ path: "hello.txt", change: "added", added: 1, removed: 0, binary: false, sha256: HASH }]);
});

it.skipIf(process.platform === "win32")("runs the check command in each copy after its lane: pass in one, fail in the other", async () => {
  const made = await rig();
  made.alpha.setHandler(scripted([{ tool: "write_file", args: { path: "ok.txt", content: "ok\n" } }, { text: "Done." }]));
  made.beta.setHandler(scripted([{ text: "Done." }]));
  const handle = await start(made, { task: "Create ok.txt.", models: [ALPHA, BETA], check: "test -f ok.txt && echo checked" });
  const [alpha, beta] = (await handle.done).lanes;
  expect(alpha?.check).toMatchObject({ command: "test -f ok.txt && echo checked", status: "passed", exitCode: 0 });
  expect(alpha?.check?.outputTail).toContain("checked");
  expect(beta?.check).toMatchObject({ status: "failed", exitCode: 1 });
});

it.skipIf(process.platform === "win32")("a check command that runs too long is reported as timeout", async () => {
  const made = await rig();
  const handle = await start(made, { task: "Nothing.", models: [ALPHA], check: "sleep 5", caps: { checkSeconds: 1 } });
  const [alpha] = (await handle.done).lanes;
  expect(alpha?.check?.status).toBe("timeout");
});

it("copyChanges reports added, modified and deleted files and leaves binary files without a line diff", async () => {
  const base = await realpath(await mkdtemp(join(tmpdir(), "fv-arena-diff-")));
  cleanup.push(() => rm(base, { recursive: true, force: true }));
  const source = join(base, "source");
  await mkdir(join(source, "sub"), { recursive: true });
  await writeFile(join(source, "keep.txt"), "same\n");
  await writeFile(join(source, "edit.txt"), "one\ntwo\n");
  await writeFile(join(source, "sub/gone.txt"), "bye\n");
  await writeFile(join(source, "img.bin"), Buffer.from([0, 1, 2]));
  const snap = await snapshotProject(source, join(base, "snapshot"));
  if (!snap.ok) throw new Error(snap.reason);
  const copy = join(base, "copy");
  await cloneSnapshot(join(base, "snapshot"), snap.files, copy);
  await writeFile(join(copy, "edit.txt"), "one\nTWO\nthree\n");
  await unlink(join(copy, "sub/gone.txt"));
  await writeFile(join(copy, "img.bin"), Buffer.from([0, 9, 9]));
  await mkdir(join(copy, "node_modules/x"), { recursive: true });
  await writeFile(join(copy, "node_modules/x/i.js"), "1\n");
  const changes = await copyChanges(copy, join(base, "snapshot"), snap.files);
  // Text files carry the hash of what the lane left (the AI judge reads a copy only while it matches); binary and deleted ones none.
  expect(changes.files).toEqual([
    { path: "edit.txt", change: "modified", added: 2, removed: 1, binary: false, sha256: HASH },
    { path: "img.bin", change: "modified", added: 0, removed: 0, binary: true },
    { path: "sub/gone.txt", change: "deleted", added: 0, removed: 1, binary: false },
  ]);
  expect(changes.truncated).toBe(false);
  // The source was only read.
  expect(await readFile(join(source, "sub/gone.txt"), "utf8")).toBe("bye\n");
});

it.skipIf(process.platform === "win32")("runCheck redacts secrets and strips terminal controls from the output", async () => {
  const base = await realpath(await mkdtemp(join(tmpdir(), "fv-arena-check-")));
  cleanup.push(() => rm(base, { recursive: true, force: true }));
  const executor = await createHostExecutor({ root: base, providerEnvNames: [], secretValues: [] });
  const result = await runCheck({ executor, command: "printf 'key sk-test-secret-value-123\\033[31m red\\n'", root: base, timeoutMs: 10_000, signal: new AbortController().signal, secrets: ["sk-test-secret-value-123"] });
  expect(result.status).toBe("passed");
  expect(result.outputTail).not.toContain("sk-test-secret-value-123");
  expect(result.outputTail).not.toContain("\u001b");
});

it.skipIf(process.platform === "win32")("a check stopped by the user while it runs is recorded as skipped, not failed", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "fv-arena-check-")));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  const executor = await createHostExecutor({ root, providerEnvNames: [], secretValues: [] });
  const stop = new AbortController();
  setTimeout(() => stop.abort(), 200);
  const check = await runCheck({ executor, command: "sleep 5", root, timeoutMs: 10_000, signal: stop.signal, secrets: [] });
  expect(check.status).toBe("skipped");
  expect(check.exitCode).toBeNull();
});

it.skipIf(process.platform === "win32")("never widens a file's permissions in the copies: a private file stays private, an executable stays executable", async () => {
  const base = await mkdtemp(join(tmpdir(), "arena-mode-"));
  cleanup.push(() => rm(base, { recursive: true, force: true }));
  const source = join(base, "src");
  await mkdir(source);
  await writeFile(join(source, "private.txt"), "mine\n", { mode: 0o600 });
  await writeFile(join(source, "run.sh"), "echo hi\n", { mode: 0o755 });
  await writeFile(join(source, "shared.txt"), "ours\n", { mode: 0o644 });
  const snap = await snapshotProject(source, join(base, "snapshot"));
  if (!snap.ok) throw new Error(snap.reason);
  const copy = join(base, "copy");
  await cloneSnapshot(join(base, "snapshot"), snap.files, copy);
  for (const root of [join(base, "snapshot"), copy]) {
    expect((await lstat(join(root, "private.txt"))).mode & 0o777).toBe(0o600);
    expect((await lstat(join(root, "run.sh"))).mode & 0o111).not.toBe(0);
    expect((await lstat(join(root, "run.sh"))).mode & 0o077 & ~0o055).toBe(0);
    expect((await lstat(join(root, "shared.txt"))).mode & 0o600).toBe(0o600);
  }
});
