export const SHAPE_FLAGS = new Set(["git-hook-name", "dot-path", "script", "project-config"]);
/** githooks(5) names, matched exactly at any depth. */
export const GIT_HOOK_NAMES = new Set([
    "applypatch-msg", "pre-applypatch", "post-applypatch", "pre-commit", "pre-merge-commit", "prepare-commit-msg", "commit-msg",
    "post-commit", "pre-rebase", "post-checkout", "post-merge", "pre-push", "pre-receive", "update", "proc-receive", "post-receive",
    "post-update", "reference-transaction", "push-to-checkout", "pre-auto-gc", "post-rewrite", "sendemail-validate",
    "fsmonitor-watchman", "post-index-change", "p4-changelist", "p4-prepare-changelist", "p4-post-changelist", "p4-pre-submit",
]);
const SCRIPT_EXTENSIONS = new Set(["sh", "bash", "zsh", "fish", "ksh", "ps1", "psm1", "bat", "cmd", "vbs"]);
const CONFIG_EXTENSIONS = new Set(["json", "jsonc", "json5", "yaml", "yml", "toml", "ini", "cfg", "conf", "xml", "properties"]);
/** Package-manifest names (canonical, lower case) that make their folder a project folder. */
export const MANIFEST_NAMES = new Set([
    "package.json", "package.yaml", "package.yml", "package.json5", "pyproject.toml", "setup.py", "setup.cfg", "pipfile", "gemfile",
    "cargo.toml", "go.mod", "composer.json",
]);
const KEEP_FILES = new Set([".gitkeep", ".keep"]);
const lower = (segment) => segment.toLowerCase();
function extensionOf(base) {
    const dot = base.lastIndexOf(".");
    return dot <= 0 ? "" : lower(base.slice(dot + 1));
}
/** `#!` at the start, after an optional UTF-8 BOM. */
function startsWithShebang(content) {
    if (content === undefined)
        return false;
    const from = content[0] === 0xef && content[1] === 0xbb && content[2] === 0xbf ? 3 : 0;
    return content[from] === 0x23 && content[from + 1] === 0x21;
}
export function shapeFlags(input) {
    const { segments, content } = input;
    const base = lower(segments[segments.length - 1] ?? "");
    const extension = extensionOf(base);
    const folder = segments.slice(0, -1).join("/");
    const emptyKeep = KEEP_FILES.has(base) && segments.length > 0 && segments.slice(0, -1).every((segment) => !segment.startsWith(".")) && (content?.length ?? 0) === 0;
    const manifestFolder = () => [...input.childrenOf(folder)].some((name) => MANIFEST_NAMES.has(lower(name)));
    const rows = [
        ["git-hook-name", () => GIT_HOOK_NAMES.has(base)],
        ["dot-path", () => !emptyKeep && segments.some((segment) => segment.startsWith("."))],
        ["script", () => SCRIPT_EXTENSIONS.has(extension) || startsWithShebang(content)],
        ["project-config", () => CONFIG_EXTENSIONS.has(extension) && (folder === "" || manifestFolder())],
    ];
    return rows.filter(([, holds]) => holds()).map(([flag]) => flag);
}
