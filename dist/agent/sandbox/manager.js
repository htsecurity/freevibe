import { createHash } from "node:crypto";
import { lstat, mkdir, opendir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { freevibeHome, freevibeWorkRoot } from "../../lib/paths.js";
import { isInsideRoot } from "../fs/confine.js";
import { deniedByName } from "../fs/deny.js";
import { createColima } from "./engine/colima.js";
import { createHostSpawner } from "./host-spawn.js";
import { openSandboxSession } from "./session.js";
import { workspacePaths } from "./workspace/layout.js";
import { lstatIfPresent } from "./workspace/safe-fs.js";
const SKIP_DIRS = new Set([".git", "node_modules", ".venv", "__pycache__", ".next"]);
export function sandboxIdForProject(projectRoot) {
    const hash = createHash("sha256").update(path.resolve(projectRoot)).digest("hex").slice(0, 12);
    return `sb-${hash}`;
}
async function collectFiles(root, rel = "", out = new Map()) {
    const dir = await opendir(path.join(root, rel)).catch(() => undefined);
    if (!dir)
        return out;
    for await (const entry of dir) {
        if (SKIP_DIRS.has(entry.name))
            continue;
        const nextRel = rel ? `${rel}/${entry.name}` : entry.name;
        const full = path.join(root, nextRel);
        if (deniedByName(full) !== undefined)
            continue;
        const stat = await lstat(full).catch(() => undefined);
        if (!stat || stat.isSymbolicLink())
            continue;
        if (stat.isDirectory()) {
            await collectFiles(root, nextRel, out);
        }
        else if (stat.isFile() && stat.size <= 2 * 1024 * 1024) {
            const content = await readFile(full).catch(() => undefined);
            if (content)
                out.set(nextRel, content);
        }
    }
    return out;
}
export async function diffSandboxWorkspace(projectRoot, sandboxRoot) {
    const [hostFiles, sandboxFiles] = await Promise.all([collectFiles(projectRoot), collectFiles(sandboxRoot)]);
    const diffs = [];
    for (const [rel, buf] of sandboxFiles) {
        const orig = hostFiles.get(rel);
        if (!orig)
            diffs.push({ path: rel, kind: "added", bytes: buf.byteLength });
        else if (!orig.equals(buf))
            diffs.push({ path: rel, kind: "modified", bytes: buf.byteLength });
    }
    for (const [rel, buf] of hostFiles) {
        if (!sandboxFiles.has(rel))
            diffs.push({ path: rel, kind: "deleted", bytes: buf.byteLength });
    }
    return diffs.sort((a, b) => a.path.localeCompare(b.path));
}
export async function applySandboxWorkspace(projectRoot, sandboxRoot, onlyPaths) {
    const diffs = await diffSandboxWorkspace(projectRoot, sandboxRoot);
    const wanted = onlyPaths ? new Set(onlyPaths) : undefined;
    const applied = [];
    const skipped = [];
    for (const entry of diffs) {
        if (wanted && !wanted.has(entry.path))
            continue;
        if (entry.kind === "deleted") {
            skipped.push(entry.path);
            continue;
        }
        const dest = path.resolve(projectRoot, entry.path);
        const src = path.resolve(sandboxRoot, entry.path);
        if (!isInsideRoot(projectRoot, dest) || !isInsideRoot(sandboxRoot, src) || deniedByName(dest) !== undefined) {
            skipped.push(entry.path);
            continue;
        }
        const data = await readFile(src).catch(() => undefined);
        if (!data) {
            skipped.push(entry.path);
            continue;
        }
        await mkdir(path.dirname(dest), { recursive: true });
        await writeFile(dest, data);
        applied.push(entry.path);
    }
    return { applied, skipped };
}
export async function hasExistingSandbox(projectRoot) {
    const id = sandboxIdForProject(projectRoot);
    const paths = workspacePaths(id);
    const [manifest, parked, active] = await Promise.all([
        lstatIfPresent(paths.manifest),
        lstatIfPresent(paths.parkedWorkspace),
        lstatIfPresent(paths.workspace),
    ]);
    return Boolean(manifest && (parked?.isDirectory() || active?.isDirectory()));
}
export async function openPersistentSandbox(options) {
    const id = sandboxIdForProject(options.projectRoot);
    const paths = workspacePaths(id);
    if (options.fresh) {
        await rm(paths.activeDir, { recursive: true, force: true }).catch(() => undefined);
        await rm(paths.stateDir, { recursive: true, force: true }).catch(() => undefined);
    }
    const resume = !options.fresh && await hasExistingSandbox(options.projectRoot);
    if (resume && (await lstatIfPresent(paths.workspace))?.isDirectory() && !(await lstatIfPresent(paths.parkedWorkspace))) {
        await mkdir(paths.parkedDir, { recursive: true, mode: 0o700 });
        await rename(paths.workspace, paths.parkedWorkspace).catch(() => undefined);
        await rm(paths.activeDir, { recursive: true, force: true }).catch(() => undefined);
    }
    return openSandboxSession({
        projectRoot: options.projectRoot,
        id,
        gatewayPort: options.gatewayPort,
        signal: options.signal,
        resume,
        keepVmAlive: true,
        prepareImage: true,
        network: options.network ?? "bridge",
        emit: options.emit,
    });
}
/**
 * The project's sandbox copy on disk, open or not: the active copy, else the parked one. `undefined`
 * when there is no copy (nothing to lose on a reset).
 */
export async function existingSandboxCopy(projectRoot) {
    const paths = workspacePaths(sandboxIdForProject(projectRoot));
    for (const candidate of [paths.workspace, paths.parkedWorkspace]) {
        if ((await lstatIfPresent(candidate))?.isDirectory())
            return candidate;
    }
    return undefined;
}
export async function resetProjectSandbox(projectRoot) {
    const id = sandboxIdForProject(projectRoot);
    const paths = workspacePaths(id);
    await rm(paths.activeDir, { recursive: true, force: true }).catch(() => undefined);
    await rm(paths.stateDir, { recursive: true, force: true }).catch(() => undefined);
}
export async function sandboxVmStatus() {
    const colimaHome = path.join(freevibeHome(), "colima");
    const info = await lstatIfPresent(colimaHome);
    if (!info || !info.isDirectory()) {
        return { colimaHome, status: "not-initialized", workRoot: freevibeWorkRoot() };
    }
    const spawner = createHostSpawner({ projectRoots: [freevibeHome()] });
    const colima = createColima(spawner);
    const res = await colima.status().catch(() => undefined);
    return {
        colimaHome,
        status: res?.ok ? res.value : "unavailable",
        workRoot: freevibeWorkRoot(),
    };
}
export async function stopPersistentSandboxVm() {
    const spawner = createHostSpawner({ projectRoots: [homedir()] });
    const colima = createColima(spawner);
    const res = await colima.stop();
    return res.ok;
}
