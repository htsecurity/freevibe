import { objectAt, parseObject } from "./flags-hooks.js";
import { sniffGitConfig } from "./flags-sniff.js";
export const MAX_RISKY_LINES = 20;
export const MAX_RISKY_LINE_LENGTH = 200;
const INSTALL_SCRIPTS = new Set(["preinstall", "install", "postinstall", "prepare", "preprepare", "postprepare", "prepublish", "dependencies"]);
const PACKAGE_RISKY_KEYS = ["bin", "main", "packageManager", "workspaces", "overrides", "resolutions", "husky", "simple-git-hooks", "pre-commit", "lint-staged"];
const DEPENDENCY_MAPS = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"];
/**
 * Dependency specs that don't come from the registry by version: §15.9.2's `git:`, `file:`, `link:`,
 * `npm:` aliases and URLs, plus (over-blocking) `ssh:`, `git@`, `exec:` (runs a script in yarn),
 * relative, home and absolute paths, and GitHub shorthand (`user/repo#ref`).
 */
const RISKY_SPEC = /^(git\+|git:|git@|ssh:|github:|gitlab:|bitbucket:|gist:|file:|link:|npm:|https?:|portal:|patch:|exec:|\.{0,2}\/|~\/|[A-Za-z]:[\\/])|^[\w.-]+\/[\w.-]+(#.*)?$/i;
const LOCKFILE_RISKY = /resolved|resolution|tarball|source\s*=|:\/\/|git\+/i;
const EDITOR_RISKY = /runon|command|program/i;
const GIT_ATTRIBUTE_RISKY = /filter|diff|merge|url|update/i;
const PRISMA_PROVIDER = /^\s*provider\s*=/;
/** Ignore lines that most likely hide a secret: shown first. */
const SECRET_LIKE = /env|secret|key|token|cred|passw|\.pem|\.p12|id_rsa|ssh|aws/i;
const utf8 = new TextDecoder("utf-8");
export const textOf = (content) => (content === undefined ? "" : utf8.decode(content));
const linesOf = (text) => text.split(/\r?\n/).filter((line) => line.trim() !== "");
function addedLines(base, copy) {
    const before = new Set(linesOf(base));
    return linesOf(copy).filter((line) => !before.has(line));
}
const removedLines = (base, copy) => addedLines(copy, base);
/** Stable: the lines that match come first, in their own order. */
const matchingFirst = (lines, first) => [
    ...lines.filter(first),
    ...lines.filter((line) => !first(line)),
];
function keyLine(label, before, after) {
    const was = JSON.stringify(before);
    const now = JSON.stringify(after);
    if (was === now)
        return [];
    return now === undefined ? [`- "${label}": ${was}`] : [`+ "${label}": ${now}`];
}
function nestedKeyLines(base, copy, key, label, only) {
    const before = objectAt(base[key]);
    const after = objectAt(copy[key]);
    const keys = [...new Set([...Object.keys(after), ...Object.keys(before)])].filter(only);
    return keys.flatMap((sub) => keyLine(label(sub), before[sub], after[sub]));
}
/** package.json / composer.json: install-time scripts first, then run-time keys, other scripts, pnpm settings, risky specs. */
function manifestRiskyLines(baseText, copyText) {
    const copy = parseObject(copyText);
    if (copy === undefined)
        return addedLines(baseText, copyText);
    const base = parseObject(baseText) ?? {};
    const installScripts = nestedKeyLines(base, copy, "scripts", (sub) => sub, (sub) => INSTALL_SCRIPTS.has(sub));
    const topLevel = PACKAGE_RISKY_KEYS.flatMap((key) => keyLine(key, base[key], copy[key]));
    const otherScripts = nestedKeyLines(base, copy, "scripts", (sub) => sub, (sub) => !INSTALL_SCRIPTS.has(sub));
    const pnpm = nestedKeyLines(base, copy, "pnpm", (sub) => `pnpm.${sub}`, () => true);
    const specs = DEPENDENCY_MAPS.flatMap((map) => {
        const before = objectAt(base[map]);
        return Object.entries(objectAt(copy[map])).flatMap(([name, spec]) => typeof spec === "string" && RISKY_SPEC.test(spec) && before[name] !== spec ? [`+ "${map}.${name}": ${JSON.stringify(spec)}`] : []);
    });
    return [...installScripts, ...topLevel, ...otherScripts, ...pnpm, ...specs];
}
/** Removed lines, and added negations (`!.env`), which un-ignore just as well; secret-like ones first. */
function ignoreFileLines(base, copy) {
    const removed = removedLines(base, copy).map((line) => `- ${line}`);
    const negations = addedLines(base, copy).filter((line) => line.trimStart().startsWith("!")).map((line) => `+ ${line}`);
    return matchingFirst([...removed, ...negations], (line) => SECRET_LIKE.test(line));
}
export function riskyLinesFor(flag, input) {
    const { base, copy, key } = input;
    const baseName = key.split("/").pop() ?? "";
    switch (flag) {
        case "package-manifest":
            return baseName === "package.json" || baseName === "composer.json" ? manifestRiskyLines(base, copy) : [];
        case "lockfile":
            return addedLines(base, copy).filter((line) => LOCKFILE_RISKY.test(line));
        case "editor-autorun":
            return addedLines(base, copy).filter((line) => EDITOR_RISKY.test(line));
        case "git-adjacent":
            return [...sniffGitConfig(copy).lines, ...addedLines(base, copy).filter((line) => baseName.startsWith(".git") && GIT_ATTRIBUTE_RISKY.test(line))];
        case "ignore-file":
            return ignoreFileLines(base, copy);
        case "called-by-hook":
            return input.hooks.get(key) ?? [];
        case "tool-config":
            return key.endsWith("prisma/schema.prisma") ? addedLines(base, copy).filter((line) => PRISMA_PROVIDER.test(line)) : [];
        default:
            return [];
    }
}
/** At most MAX_RISKY_LINES lines, each at most MAX_RISKY_LINE_LENGTH; a cut ends with `… +N`. */
export function capLines(lines) {
    const unique = [...new Set(lines)];
    const kept = unique.length > MAX_RISKY_LINES ? [...unique.slice(0, MAX_RISKY_LINES - 1), `… +${unique.length - (MAX_RISKY_LINES - 1)}`] : unique;
    return kept.map((line) => (line.length > MAX_RISKY_LINE_LENGTH ? `${line.substring(0, MAX_RISKY_LINE_LENGTH - 1)}…` : line));
}
