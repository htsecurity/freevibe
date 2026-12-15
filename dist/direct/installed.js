import { constants } from "node:fs";
import { access, lstat, open, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { posix, win32 } from "node:path";
import { isInsideRoot } from "../agent/fs/confine.js";
import { isAcpAgent } from "./acp-types.js";
const windowsRoot = (path) => !!path && /^[a-z]:[\\/]/iu.test(path) && !/[;\r\n]/u.test(path);
/** Only known installation folders. No shell wrappers, current directory, package managers or PATH lookup. */
export function clientFolders(tool, layout) {
    const { platform, arch, home, local, roaming } = layout;
    if (tool !== "codex" && tool !== "claude" && !isAcpAgent(tool))
        return [];
    const windows = platform === "win32";
    const { join } = windows ? win32 : posix;
    if (windows ? !windowsRoot(home) : !posix.isAbsolute(home))
        return [];
    const dirs = [join(home, ".local", "bin")];
    const bundled = tool === "grok" || tool === "agy";
    if (platform === "darwin" && bundled)
        dirs.unshift(join(home, "Library", "Application Support", "Freevibe", "Clients", "bin"));
    if (tool === "grok")
        dirs.push(join(home, ".grok", "bin"));
    if (tool === "opencode")
        dirs.unshift(join(home, ".opencode", "bin"));
    if (!windows) {
        dirs.push("/opt/homebrew/bin", "/usr/local/bin", "/usr/bin");
        // The signed 2.x desktop distribution ships its own full CLI in Resources.
        if (platform === "darwin" && tool === "opencode") {
            for (const base of [join(home, "Applications"), "/Applications"])
                dirs.push(join(base, "OpenCode.app", "Contents", "Resources"));
        }
        if (platform === "darwin" && arch === "arm64" && (tool === "codex" || tool === "claude"))
            dirs.push(join(home, "Library", "Application Support", "Freevibe", "Clients", tool, "current", "bin"));
        return dirs;
    }
    if (tool === "muse" && windowsRoot(local))
        dirs.unshift(join(local, "Programs", "muse"));
    if (tool === "opencode" && windowsRoot(roaming) && (arch === "x64" || arch === "arm64")) {
        const modules = join(roaming, "npm", "node_modules");
        const cli = join(modules, "@opencode", "cli");
        dirs.push(join(cli, "bin"));
        for (const root of [join(cli, "node_modules"), modules]) {
            dirs.push(join(root, "@opencode", "cli-windows-" + arch, "bin"));
            if (arch === "x64")
                dirs.push(join(root, "@opencode", "cli-windows-x64-baseline", "bin"));
        }
    }
    if (tool === "opencode" && windowsRoot(local)) {
        dirs.push(join(local, "Microsoft", "WinGet", "Links"));
        // NSIS per-user installations put the stable channel under its application ID.
        dirs.push(join(local, "Programs", "ai.opencode.desktop", "resources"));
    }
    if (windowsRoot(local) && bundled) {
        if (tool === "agy")
            dirs.unshift(join(local, "agy", "bin"));
        dirs.push(join(local, "Freevibe", "Clients", "bin"));
    }
    if (tool === "codex" && windowsRoot(roaming) && (arch === "x64" || arch === "arm64")) {
        // Official npm packages ship the native binary in an optional platform package.
        // The dependency can be nested or hoisted. Launch codex.exe directly, never codex.cmd.
        const pkg = "@openai/codex-win32-" + arch;
        const triple = (arch === "arm64" ? "aarch64" : "x86_64") + "-pc-windows-msvc";
        const modules = join(roaming, "npm", "node_modules");
        const root = join(modules, "@openai", "codex");
        for (const dir of [join(root, "node_modules", pkg), join(modules, pkg), root]) {
            dirs.push(join(dir, "vendor", triple, "bin"), join(dir, "vendor", triple, "codex"));
        }
    }
    if (windowsRoot(local) && arch === "x64" && (tool === "codex" || tool === "claude"))
        dirs.push(join(local, "Freevibe", "Clients", tool, "current", "bin"));
    return dirs;
}
/** Mirrors the active release marker in Meta's installer. A command shim is not a binary. */
export function museReleaseName(value, windows) {
    const version = value.trim();
    if (value.length > 80 || !/^\d+\.\d+\.\d+-R\d+(?:\.\d+)?$/u.test(version))
        return;
    return "muse-bin-" + version + (windows ? ".exe" : "");
}
async function museBinary(dir, project) {
    const windows = process.platform === "win32";
    const { join } = windows ? win32 : posix;
    const folder = await realpath(dir);
    if (project && isInsideRoot(project, folder))
        return;
    const marker = join(folder, ".muse-version");
    const info = await lstat(marker).catch((err) => {
        if (err.code !== "ENOENT")
            throw err;
        return undefined;
    });
    if (!info)
        return join(folder, windows ? "muse.exe" : "muse");
    if (!info.isFile() || info.size > 80)
        return;
    const file = await open(marker, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
    try {
        if (!(await file.stat()).isFile())
            return;
        const bytes = Buffer.alloc(81);
        const { bytesRead } = await file.read(bytes);
        const name = museReleaseName(bytes.toString("utf8", 0, bytesRead), windows);
        if (name)
            return join(folder, name);
    }
    finally {
        await file.close();
    }
}
/** Do not trust a project-local candidate even when its link points to a file outside. */
export async function installedClient(tool, project) {
    const platform = process.platform;
    const { join, basename } = platform === "win32" ? win32 : posix;
    const folders = clientFolders(tool, {
        platform, arch: process.arch, home: homedir(), local: process.env.LOCALAPPDATA, roaming: process.env.APPDATA,
    });
    for (const dir of folders) {
        if (project && isInsideRoot(project, dir))
            continue;
        try {
            const binary = tool === "opencode" && basename(dir).toLowerCase() === "resources" ? "opencode-cli" : tool;
            const candidate = tool === "muse" ? await museBinary(dir, project)
                : join(dir, platform === "win32" ? binary + ".exe" : binary);
            if (!candidate || project && isInsideRoot(project, candidate))
                continue;
            const file = await realpath(candidate);
            if (project && isInsideRoot(project, file))
                continue;
            if (platform === "win32" && (!windowsRoot(file) || !/\.exe$/iu.test(file)))
                continue;
            if (!(await stat(file)).isFile())
                continue;
            await access(file, constants.X_OK);
            return file;
        }
        catch { /* Continue with known install locations only. */ }
    }
    return undefined;
}
/** Keep Win32 temp and OS locations for the official clients. No provider or shell configuration. */
export function windowsClientEnv(env, engine, executable, temp) {
    const root = windowsRoot(env.SystemRoot) ? env.SystemRoot : "C:\\Windows";
    const dirs = [win32.dirname(engine), win32.dirname(executable), win32.join(root, "System32"), root].filter(windowsRoot);
    return {
        SystemRoot: root, PATH: [...new Set(dirs)].join(";"),
        ...(windowsRoot(env.LOCALAPPDATA) ? { LOCALAPPDATA: env.LOCALAPPDATA } : {}),
        ...(windowsRoot(env.APPDATA) ? { APPDATA: env.APPDATA } : {}),
        ...(windowsRoot(temp) ? { TEMP: temp, TMP: temp } : {}),
    };
}
