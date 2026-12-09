/**
 * `called-by-hook` (spec §15.9.2, S18): the paths the real project runs on its own at install or
 * commit time. Over-matches on purpose (A13.12 Risk 16) and fails closed by construction (S9 sec round 4):
 *  - the commands: the install scripts of every manifest (root, workspace packages from their own folder,
 *    ancestor workspace roots), its hook-manager keys (husky, simple-git-hooks, lint-staged, npm
 *    `pre-commit` / `precommit` / `pre-push`, yorkie `gitHooks`, `config.ghooks`, `prisma`, the patch files of
 *    `pnpm.patchedDependencies`, which pnpm applies to the code its hooks run), and every hook
 *    source read by its format (review-hook-commands.ts), from the root and every folder above the file;
 *  - every word of a command may name a path or a package script (review-command-model.ts); scripts are
 *    followed to a fixpoint in every manifest (`pre<name>` and `post<name>` too), cycles end on their own;
 *  - a named path counts as every file the runtimes resolve it to, and through in-project links
 *    (flags-hook-targets.ts); the folder of a code file named directly (`x`, `x.<ext>`, not a folder's
 *    index) that exists is a hook folder (R1-09: what the script loads next to it runs too);
 *  - anything a reader or the command model can't model is unmodelled: the caller flags every change.
 * Pure.
 */
import { z } from "zod";
import { foldName } from "../../fs/deny.js";
import { canonicalKey } from "../canonical.js";
import { readCommandText, readScriptLines } from "./review-command-model.js";
import { CODE_FILE, directTargets, expandTarget, globPattern, linkMap, nameable, projectRel, throughLinks } from "./flags-hook-targets.js";
import { packageMap, packageTargets } from "./flags-hook-packages.js";
import { hookTextCommands } from "./review-hook-commands.js";
export const INSTALL_SCRIPTS = ["preinstall", "install", "postinstall", "prepare", "preprepare", "postprepare", "prepublish", "dependencies", "pnpm:devPreinstall"];
/** Manifest keys whose strings are hook commands or script names (a path into nested keys is `a.b`). */
export const HOOK_CONFIG_KEYS = ["husky", "simple-git-hooks", "pre-commit", "precommit", "pre-push", "prepush", "lint-staged", "gitHooks", "config.ghooks", "prisma", "pnpm.patchedDependencies"];
const jsonObject = z.record(z.string(), z.unknown());
/** A JSON object; npm (json-parse-even-better-errors) skips a leading UTF-8 BOM, so this does too. */
export function parseObject(text) {
    if (text === null || text === undefined)
        return undefined;
    try {
        const parsed = jsonObject.safeParse(JSON.parse(text.replace(/^\uFEFF/u, "")));
        return parsed.success ? parsed.data : undefined;
    }
    catch {
        return undefined;
    }
}
export const objectAt = (value) => {
    const parsed = jsonObject.safeParse(value);
    return parsed.success ? parsed.data : {};
};
export function stringsIn(value) {
    if (typeof value === "string")
        return [value];
    if (Array.isArray(value))
        return value.flatMap(stringsIn);
    return value !== null && typeof value === "object" ? Object.values(objectAt(value)).flatMap(stringsIn) : [];
}
const valueAt = (manifest, dotted) => dotted.split(".").reduce((value, key) => objectAt(value)[key], manifest);
const folderOf = (rel) => (rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "");
const manifestFolder = (rel) => folderOf(rel);
function manifestCommands(text, rel) {
    const manifest = parseObject(text) ?? {};
    const scripts = objectAt(manifest["scripts"]);
    const folders = [manifestFolder(rel)];
    const fromScripts = INSTALL_SCRIPTS.flatMap((name) => stringsIn(scripts[name]).map((command) => ({ source: name, command, folders, origin: rel })));
    const fromConfigs = HOOK_CONFIG_KEYS.flatMap((key) => stringsIn(valueAt(manifest, key)).map((command) => ({ source: key, command, folders, origin: rel })));
    return [...fromScripts, ...fromConfigs];
}
function scriptsOf(text, rel) {
    const scripts = objectAt(parseObject(text)?.["scripts"]);
    return Object.entries(scripts).flatMap(([name, command]) => (typeof command === "string" ? [{ name, command, folder: manifestFolder(rel), manifest: rel }] : []));
}
/** The root and every folder above the file: lint-staged runs a config's tasks in its own folder, husky hooks often `cd` into one. */
function ancestorFolders(file) {
    const parts = file.split("/").slice(0, -1);
    return ["", ...parts.map((_part, index) => parts.slice(0, index + 1).join("/"))];
}
function hookFileCommands(hookFiles) {
    const commands = [];
    const unmodelled = [];
    for (const file of hookFiles) {
        const read = hookTextCommands(file);
        if (read === undefined) {
            unmodelled.push(file.path);
            continue;
        }
        const folders = [...ancestorFolders(file.path), ...read.roots];
        const displayed = fileCommands(file.path, read.commands, folders, read.script === true).map((command, index) => {
            const display = read.displays?.[index];
            return display === undefined ? command : { ...command, display };
        });
        commands.push(...displayed);
    }
    return { commands, unmodelled };
}
/** A hook file's commands; a script's lines are read in order, or as one text when a line can't stand alone. */
function fileCommands(origin, texts, folders, script) {
    const lines = script ? readScriptLines(texts, folders) : undefined;
    if (script && lines === undefined)
        return [{ source: origin, command: texts.join("\n"), folders, origin }];
    return texts.map((command, index) => {
        const reading = lines?.[index];
        return { source: origin, command, folders, origin, ...(reading !== undefined ? { reading } : {}) };
    });
}
const MANIFEST_LABEL = "package.json";
/** Every manifest the tables read, with the label of the root one. */
function manifests(files) {
    return [
        ...(files.packageJson === null ? [] : [{ path: MANIFEST_LABEL, text: files.packageJson }]),
        ...files.workspaceManifests,
        ...(files.ancestorManifests ?? []),
    ];
}
const read = (hook) => ({ hook, reading: hook.reading ?? readCommandText(hook.command, hook.folders) });
/**
 * npm's fixed aliases and the lifecycle scripts a command runs besides `<name>`, `pre<name>` and
 * `post<name>` (S9R2-07): `npm t`, `npm it`, `npm restart` (restart, or stop and start), `npm publish`
 * and `npm pack` (prepublishOnly, prepack, prepare, postpack), `npm version`. Install aliases need no row:
 * every manifest's install scripts are read anyway.
 */
const SCRIPT_ALIASES = {
    t: ["test"],
    tst: ["test"],
    it: ["test"],
    cit: ["test"],
    sit: ["test"],
    "install-test": ["test"],
    "install-ci-test": ["test"],
    "clean-install-test": ["test"],
    restart: ["restart", "stop", "start"],
    publish: ["prepublishOnly", "prepack", "prepare", "postpack", "publish"],
    pack: ["prepack", "prepare", "postpack"],
    version: ["version"],
};
/** A word's script names: itself, npm's aliases, and each part of a `project:target` word (nx, turbo). */
function scriptNames(word) {
    const parts = word.includes(":") ? word.split(":").filter((part) => part !== "") : [];
    return [word, ...(SCRIPT_ALIASES[word] ?? []), ...parts];
}
/** The scripts a reading names (exact names, globs), with npm's `pre` and `post` scripts around each. */
function namedScripts(reading, scripts) {
    const names = new Set(reading.scriptWords.flatMap(scriptNames).flatMap((word) => [word, `pre${word}`, `post${word}`]));
    const globs = reading.scriptGlobs.map(globPattern);
    const named = scripts.filter((script) => names.has(script.name) || globs.some((glob) => glob.test(script.name)));
    const around = new Set(named.flatMap((script) => [`pre${script.name}`, `post${script.name}`]));
    return [...named, ...scripts.filter((script) => around.has(script.name))];
}
/**
 * Commands a script hands to a runner that reads them from elsewhere in its manifest (S9R2-09): wireit's
 * `wireit.<name>` entry (every string: `command`, `dependencies`…), and run-script-os's `<name>:<os>` scripts.
 */
function delegated(script, reading, scripts, parsed) {
    const words = new Set(reading.scriptWords);
    const wireit = words.has("wireit") ? stringsIn(objectAt(parsed.get(script.manifest)?.["wireit"])[script.name]) : [];
    const variants = words.has("run-script-os") ? scripts.filter((other) => other.manifest === script.manifest && other.name.startsWith(`${script.name}:`)) : [];
    return { commands: wireit, scripts: variants };
}
/** The hook commands and every script they reach, to a fixpoint (a script is read once per manifest). */
function followScripts(start, scripts, manifestFiles) {
    const parsed = new Map(manifestFiles.map((manifest) => [manifest.path, parseObject(manifest.text) ?? {}]));
    const all = start.map(read);
    const seen = new Set();
    const follow = (current, script) => {
        const key = `${script.manifest}\0${script.name}`;
        if (seen.has(key))
            return;
        seen.add(key);
        const source = `${current.hook.source} → ${script.name}`;
        const next = read({ source, command: script.command, folders: [script.folder], origin: script.manifest });
        all.push(next);
        const handed = delegated(script, next.reading, scripts, parsed);
        for (const command of handed.commands)
            all.push(read({ source: `${source} (wireit)`, command, folders: [script.folder], origin: script.manifest }));
        for (const variant of handed.scripts)
            follow(next, variant);
    };
    for (let at = 0; at < all.length; at += 1) {
        const current = all[at];
        if (current === undefined)
            break;
        for (const script of namedScripts(current.reading, scripts))
            follow(current, script);
    }
    return all;
}
/** The program a word runs, as a task runner's `runBy` names it (`/usr/bin/make` → `make`). */
const runnerWord = (word) => (word.split(/[\\/]/u).pop() ?? "").toLowerCase().replace(/\.(?:exe|cmd)$/u, "");
/** Every command the hook table follows: task runners' files join once a followed command names their program (to a fixpoint). */
function activeHookFiles(files) {
    const all = manifests(files);
    const scripts = all.flatMap((manifest) => scriptsOf(manifest.text, manifest.path));
    const fromManifests = all.flatMap((manifest) => manifestCommands(manifest.text, manifest.path));
    let active = files.hookFiles.filter((file) => file.runBy === undefined);
    for (;;) {
        const fromFiles = hookFileCommands(active);
        const reads = followScripts([...fromManifests, ...fromFiles.commands], scripts, all);
        const words = new Set(reads.flatMap((entry) => entry.reading.scriptWords.map(runnerWord)));
        const joining = files.hookFiles.filter((file) => file.runBy !== undefined && !active.includes(file) && file.runBy.some((program) => words.has(program)));
        if (joining.length === 0)
            return { files: active, reads, unmodelled: fromFiles.unmodelled };
        active = [...active, ...joining];
    }
}
function mainsOf(files) {
    const entries = manifests(files).flatMap((manifest) => {
        const main = parseObject(manifest.text)?.["main"];
        const folder = projectRel(manifestFolder(manifest.path) || ".", files.root);
        return typeof main === "string" && folder !== undefined ? [[folder, main]] : [];
    });
    return new Map(entries);
}
/** The canonical keys `rels` reach through the links; marks the origin unmodelled when a link can't be placed. */
function linkedKeys(builder, platform, origin, rels) {
    const keys = new Set();
    for (const candidate of rels) {
        const linked = throughLinks(candidate, builder.links);
        if (linked.unmodelled)
            builder.unmodelled.add(origin);
        for (const target of linked.rels)
            keys.add(canonicalKey(target, platform));
    }
    return keys;
}
function addTargets(builder, platform, entry) {
    const line = `${entry.hook.source}: ${entry.hook.display ?? entry.hook.command}`;
    const rels = entry.reading.paths.flatMap((raw) => {
        const rel = projectRel(raw, builder.root);
        return rel === undefined || !nameable(rel) ? [] : [rel];
    });
    const named = entry.reading.scriptWords.map((word) => packageTargets(builder.packages, word));
    const expanded = [...rels, ...named.flatMap((target) => target.folders)].flatMap((rel) => expandTarget(rel, builder.mains));
    const direct = [...rels.flatMap(directTargets), ...named.flatMap((target) => target.files)];
    const keys = linkedKeys(builder, platform, entry.hook.origin, [...expanded, ...direct]);
    for (const key of keys)
        builder.index.set(key, [...(builder.index.get(key) ?? []), line]);
    for (const key of linkedKeys(builder, platform, entry.hook.origin, direct)) {
        const folder = folderOf(key);
        if (folder !== "" && CODE_FILE.test(key) && builder.existing.has(key) && !builder.folders.has(folder))
            builder.folders.set(folder, `${folder}/: (folder of ${line})`);
    }
    for (const raw of entry.reading.globs) {
        const rel = projectRel(raw, builder.root);
        if (rel !== undefined && rel !== "")
            builder.globs.push({ pattern: globPattern(rel), line });
    }
}
/** The hook table of the real project (module comment). */
export function hookModel(files, platform) {
    const builder = {
        root: files.root,
        mains: mainsOf(files),
        packages: packageMap(manifests(files), files.files ?? []),
        links: linkMap(files.links ?? []),
        existing: new Set((files.files ?? []).map((file) => canonicalKey(file, platform))),
        index: new Map(),
        globs: [],
        unmodelled: new Set(),
        folders: new Map(),
    };
    const active = activeHookFiles(files);
    // A hook file runs by itself: changing it changes what runs on commit or install.
    for (const file of active.files) {
        const key = canonicalKey(file.path, platform);
        builder.index.set(key, [...(builder.index.get(key) ?? []), `${file.path}: (hook file)`]);
    }
    for (const source of active.unmodelled)
        builder.unmodelled.add(source);
    for (const entry of active.reads) {
        if (entry.reading.unmodelled)
            builder.unmodelled.add(entry.hook.origin);
        addTargets(builder, platform, entry);
    }
    return {
        index: builder.index,
        globs: builder.globs,
        unmodelled: [...builder.unmodelled],
        folders: [...builder.folders].map(([folder, line]) => ({ folder, line })),
    };
}
/** The hook lines that name `key` (its canonical path), by name or by a glob. */
export function hookLinesFor(model, key, relPath) {
    const globbed = model.globs.filter((glob) => glob.pattern.test(key) || glob.pattern.test(relPath)).map((glob) => glob.line);
    return [...(model.index.get(key) ?? []), ...globbed];
}
/** `<folder>/: (hook folder)` for every hook folder the path lies below (folded, any case), and the folders of named scripts. */
export function hookFolderLines(files, relPath, model) {
    const folded = relPath.split("/").map(foldName).join("/");
    const placed = (files.hookFolders ?? []).filter((folder) => folder !== "" && folded.startsWith(`${folder}/`)).map((folder) => `${folder}/: (hook folder)`);
    const named = (model?.folders ?? []).filter((entry) => folded.startsWith(`${foldName(entry.folder)}/`) || folded.startsWith(`${entry.folder}/`)).map((entry) => entry.line);
    return [...placed, ...named];
}
export const hasStartScript = (packageJson) => typeof objectAt(parseObject(packageJson)?.["scripts"])["start"] === "string";
