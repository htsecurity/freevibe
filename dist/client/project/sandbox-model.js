const isRecord = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const localizedOf = (value) => isRecord(value) && typeof value.es === "string" && typeof value.en === "string" ? { es: value.es, en: value.en } : undefined;
export const FAILURE_KINDS = [
    "no-engine", "engine-stopped", "remote-engine", "image-missing", "image-mismatch", "unsupported-arch", "probe",
    "unattended-unavailable", "lost", "folder", "copy-too-large", "copy-changed", "disk-space", "busy", "vm-busy",
];
const isFailureKind = (value) => typeof value === "string" && FAILURE_KINDS.includes(value);
function lastOf(value) {
    if (!isRecord(value))
        return undefined;
    if (value.status === "entered" && (value.network === "online" || value.network === "offline"))
        return { status: "entered", network: value.network };
    if (value.status === "cancelled")
        return { status: "cancelled" };
    const text = localizedOf(value.text);
    if (text === undefined)
        return undefined;
    if (value.status === "failed" && isFailureKind(value.kind))
        return { status: "failed", kind: value.kind, text };
    if (value.status === "in-use")
        return { status: "in-use", text };
    if (value.status === "error")
        return { status: "error", text };
    return undefined;
}
export function sandboxStateOf(value) {
    if (!isRecord(value) || typeof value.on !== "boolean" || typeof value.opening !== "boolean" || typeof value.existingCopy !== "boolean" || typeof value.chatOnly !== "boolean")
        return undefined;
    const network = value.network === "online" || value.network === "offline" ? value.network : undefined;
    const last = lastOf(value.last);
    // S9b: the panel header's isolation (P59) and the last command "Repetir" names (P62).
    const extra = {
        ...(typeof value.tier === "string" ? { tier: value.tier } : {}),
        ...(typeof value.grade === "string" ? { grade: value.grade } : {}),
        ...(typeof value.lastCommand === "string" ? { lastCommand: value.lastCommand } : {}),
    };
    return { on: value.on, opening: value.opening, existingCopy: value.existingCopy, chatOnly: value.chatOnly, ...(network !== undefined ? { network } : {}), ...(last !== undefined ? { last } : {}), ...extra };
}
export function availabilityOf(value) {
    if (!isRecord(value))
        return undefined;
    const engine = value.engine === "colima" || value.engine === "docker" || value.engine === "none" ? value.engine : undefined;
    const vm = value.vm === "running" || value.vm === "stopped" || value.vm === "not-initialized" || value.vm === "unavailable" ? value.vm : undefined;
    if (engine === undefined || vm === undefined || typeof value.canGoOnline !== "boolean" || typeof value.platform !== "string" || typeof value.arch !== "string")
        return undefined;
    return { engine, vm, canGoOnline: value.canGoOnline, platform: value.platform, arch: value.arch };
}
export const enterAcceptedOf = (value) => {
    if (!isRecord(value))
        return undefined;
    if (value.accepted === "awaiting-consent")
        return typeof value.promptId === "string" ? { accepted: "awaiting-consent", promptId: value.promptId } : undefined;
    return value.accepted === "started" || value.accepted === "already" ? { accepted: value.accepted } : undefined;
};
export const resetOf = (value) => {
    if (!isRecord(value))
        return undefined;
    if (value.status === "none" || value.status === "started")
        return { status: value.status };
    return value.status === "awaiting-consent" && typeof value.promptId === "string" ? { status: "awaiting-consent", promptId: value.promptId } : undefined;
};
export const exitOf = (value) => isRecord(value) && (value.mode === "ask" || value.mode === "auto-edit" || value.mode === "auto" || value.mode === "full" || value.mode === "accept-all" || value.mode === "plan") ? { mode: value.mode } : undefined;
export const networkOf = (value) => isRecord(value) && (value.network === "online" || value.network === "offline") ? { network: value.network } : undefined;
export const applyStartOf = (value) => {
    if (!isRecord(value))
        return undefined;
    if (value.status === "empty")
        return { status: "empty" };
    return value.status === "awaiting-consent" && typeof value.promptId === "string" ? { status: "awaiting-consent", promptId: value.promptId } : undefined;
};
export function whereOf(status, opening) {
    if (opening)
        return "opening";
    if (status === undefined)
        return "unknown";
    return status.sandbox ?? "host";
}
export function moveOf(where, place) {
    if (where === "opening" || where === "unknown")
        return undefined;
    if (place === "host")
        return where === "host" ? undefined : { kind: "exit" };
    if (where === "host")
        return { kind: "enter", network: place };
    return where === place ? undefined : { kind: "network", network: place };
}
/** The progress line of one `sandbox-progress` frame (§7.1 Starting), when it has one. */
export function progressKey(event) {
    if (!isRecord(event))
        return undefined;
    if (event.kind === "probe-start")
        return "sbxProbe";
    if (event.kind === "probe-done" && event.ok === true)
        return "sbxProbeOk";
    if (event.kind === "command-container" && event.state === "queued")
        return "sbxQueued";
    if (event.kind === "command-container" && event.state === "created")
        return "sbxStarting";
    return undefined;
}
const RETRY = new Set(["engine-stopped", "remote-engine", "probe", "copy-changed", "busy", "vm-busy"]);
const PREPARE = new Set(["image-missing", "image-mismatch"]);
export const INSTALL_COMMAND = "brew install colima docker";
export const DOCKER_DESKTOP_URL = "https://www.docker.com/products/docker-desktop/";
export function failureActions(last) {
    if (last.status === "in-use")
        return { retry: "sbxRetry" };
    if (last.status !== "failed")
        return {};
    if (last.kind === "no-engine")
        return { install: INSTALL_COMMAND, dockerLink: DOCKER_DESKTOP_URL, retry: "sbxRetry" };
    if (last.kind === "lost")
        return { retry: "sbxReenter" };
    if (PREPARE.has(last.kind))
        return { retry: "sbxPrepare" };
    return RETRY.has(last.kind) ? { retry: "sbxRetry" } : {};
}
/** `POST /sandbox/exec` and `/rerun` (202). */
export const execAcceptedOf = (value) => isRecord(value) && (value.accepted === "run" || value.accepted === "entering") ? { accepted: value.accepted } : undefined;
export function securityOf(value) {
    if (!isRecord(value))
        return undefined;
    if (value.kind === "host")
        return { kind: "host" };
    if (value.kind !== "sandbox" || typeof value.tier !== "string" || typeof value.grade !== "string")
        return undefined;
    return value.network === "none" || value.network === "bridge" ? { kind: "sandbox", tier: value.tier, grade: value.grade, network: value.network } : undefined;
}
const isDiffLine = (line) => isRecord(line) && (line.kind === "add" || line.kind === "remove" || line.kind === "context") && typeof line.line === "number" && typeof line.text === "string";
export function fileDiffOf(value) {
    if (!isRecord(value))
        return undefined;
    if (value.status === "ok" && isRecord(value.diff) && Array.isArray(value.diff.lines))
        return { status: "ok", lines: value.diff.lines.filter(isDiffLine) };
    if (value.status !== "unavailable")
        return undefined;
    return value.reason === "too-large" || value.reason === "binary" || value.reason === "unreadable" ? { status: "unavailable", reason: value.reason } : undefined;
}
