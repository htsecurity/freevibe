import { mkdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { canonicalPath, isInsideRoot, projectRoot, sameFile } from "../agent/fs/confine.js";
import { deniedByName } from "../agent/fs/deny.js";
import { freevibeHome, freevibeWorkRoot } from "../lib/paths.js";
import { hasInvisible } from "../lib/sanitize.js";
async function present(file) {
    try {
        await stat(file);
        return true;
    }
    catch (error) {
        if (error.code === "ENOENT")
            return false;
        throw error;
    }
}
async function nestedGit(root) {
    if (await present(path.join(root, ".git")))
        return false;
    for (let folder = path.dirname(root); folder !== root; folder = path.dirname(folder)) {
        if (await present(path.join(folder, ".git")))
            return true;
        if (folder === path.dirname(folder))
            return false;
    }
    return false;
}
async function inAppLocation(root, location, unattended) {
    const real = await canonicalPath(location);
    return [location, real].some((folder) => isInsideRoot(folder, root) || (unattended && isInsideRoot(root, folder)));
}
async function isSystemFolder(root) {
    const drive = path.parse(root).root;
    const folders = process.platform === "win32"
        ? ["Windows", "Program Files", "Program Files (x86)", "ProgramData"]
        : ["etc", "usr", "bin", "sbin", "System", "Library", "dev", "proc", "sys", "boot"];
    const locations = await Promise.all(folders.map((name) => canonicalPath(path.join(drive, name))));
    return locations.some((folder) => isInsideRoot(folder, root));
}
/**
 * The project is the home folder: the same native realpath, or the same file id. The realpath comes
 * first because sameFile refuses on a volume with no file ids (ino 0), where the home prompt must
 * still show (review W4, 2026-12-07).
 */
async function isHomeFolder(root) {
    const home = await projectRoot(homedir()).catch(() => undefined);
    return root === home || await sameFile(root, homedir());
}
export async function inspectFolder(cwd, unattended = false) {
    const root = await projectRoot(cwd);
    const refuse = (reason) => ({ root, kind: "refused", reason });
    if (root === path.parse(root).root)
        return refuse("filesystem-root");
    if (deniedByName(root) || deniedByName(path.resolve(cwd)))
        return refuse("protected-root");
    const spelled = path.resolve(cwd);
    const home = freevibeHome();
    if (isInsideRoot(home, spelled) || await inAppLocation(root, home, unattended))
        return refuse("inside-freevibe-home");
    const work = freevibeWorkRoot();
    if (isInsideRoot(work, spelled) || await inAppLocation(root, work, unattended))
        return refuse("inside-work-root");
    if (await isSystemFolder(root))
        return refuse("system-folder");
    const subfolder = await nestedGit(root);
    if (await isHomeFolder(root))
        return { root, kind: "home", subfolder };
    return { root, kind: "normal", subfolder };
}
export async function createProjectFolder(value) {
    const name = value.trim();
    if (!name || name === "." || name === ".." || /[/\\:]/u.test(name) || hasInvisible(name) || deniedByName(name)) {
        throw new Error("Choose one folder name without a path.");
    }
    const home = await projectRoot(homedir());
    const projects = path.join(home, "proyectos");
    await mkdir(projects, { recursive: true });
    const realProjects = await projectRoot(projects);
    if (realProjects !== projects)
        throw new Error("The projects folder is a symbolic link.");
    const target = path.join(realProjects, name);
    await mkdir(target);
    return await projectRoot(target);
}
