/**
 * src/agent/sandbox/engine/docker-cli.ts — the docker client over host-spawn.ts (spec §15.6 "Client
 * hygiene").
 *
 * - Only local sockets (`localEngineSocket`): `tcp://`, `ssh://` and anything else not on the §15.6
 *   list are refused with `remote-engine` before a client exists. DOCKER_HOST, DOCKER_CONTEXT and the
 *   user's current context are never read: every call passes `-H <socket>` and host-spawn builds the
 *   env from scratch.
 * - Every call has a hard deadline, chosen by the method, never by the caller: `run` and every
 *   one-shot get the 30 s docker deadline; only `info({quiescence})`, `attach`, `load`, `save` and `pull`
 *   have their own. A timeout, a non-zero exit, a spawn failure and output that does not parse are all
 *   `DockerError`s, and every one of them loses a lease (`lostReasonFor`). An abort the caller asked
 *   for is not an engine fault; a caller that aborted on purpose does not ask for a lost reason, and if
 *   it does, the answer is `docker-error` (fail closed).
 * - `info`, `inspect`, `image inspect` and `ps` output is zod-parsed (inspect-schema.ts).
 * - `pull` exists for engine/image.ts only, which opens the VM's pull window around it (§15.6 C8).
 */
import { posix } from "node:path";
import { containerInspectOutputSchema, dockerInfoSchema, imageInspectOutputSchema, psEntrySchema, } from "./inspect-schema.js";
/** Longest piece of engine stderr kept in an error (never shown raw: callers pass it through safeLabel). */
const STDERR_KEEP = 400;
/** Docker object names and label filters freevibe builds: no option can hide in them. */
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9_.=:@/-]{0,255}$/;
const COLIMA_PROFILE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
/** Every docker error loses a lease; a timeout is named as such (§15.7 "Loss is permanent"). An abort maps to `docker-error` too: fail closed. */
export function lostReasonFor(error) {
    return error.kind === "timeout" ? "timeout" : "docker-error";
}
/** The fixed local socket paths of §15.6, except the per-profile Colima ones (matched by pattern). */
export function knownSocketPaths(context) {
    const xdg = context.xdgRuntimeDir !== undefined && posix.isAbsolute(context.xdgRuntimeDir) ? [posix.join(context.xdgRuntimeDir, "docker.sock")] : [];
    return Object.freeze([
        posix.join(context.freevibeHome, "colima", "freevibe", "docker.sock"),
        posix.join(context.home, ".docker", "run", "docker.sock"),
        "/var/run/docker.sock",
        posix.join(context.home, ".orbstack", "run", "docker.sock"),
        posix.join(context.home, ".rd", "docker.sock"),
        ...xdg,
    ]);
}
function isColimaProfileSocket(socketPath, home) {
    const relative = posix.relative(posix.join(home, ".colima"), socketPath).split(posix.sep);
    return relative.length === 2 && relative[1] === "docker.sock" && COLIMA_PROFILE.test(relative[0] ?? "");
}
/**
 * Accepts only the §15.6 local sockets: `unix://<one of the fixed paths>` or the Docker Desktop
 * named pipe. Everything else (tcp://, ssh://, http://, an unknown unix path) is `remote-engine`.
 */
export function localEngineSocket(candidate, context) {
    if (candidate === "npipe:////./pipe/docker_engine")
        return { ok: true, socket: candidate };
    if (!candidate.startsWith("unix://"))
        return { ok: false, refusal: "remote-engine" };
    const socketPath = candidate.substring("unix://".length);
    if (!posix.isAbsolute(socketPath) || posix.normalize(socketPath) !== socketPath)
        return { ok: false, refusal: "remote-engine" };
    const known = knownSocketPaths(context).includes(socketPath) || isColimaProfileSocket(socketPath, context.home);
    return known ? { ok: true, socket: `unix://${socketPath}` } : { ok: false, refusal: "remote-engine" };
}
/** A finished spawn as a result: only exit 0 is success. */
export function outcomeToResult(outcome) {
    switch (outcome.kind) {
        case "exit":
            return outcome.code === 0
                ? { ok: true, value: outcome.stdout }
                : { ok: false, error: { kind: "exit", code: outcome.code, stderr: outcome.stderr.substring(0, STDERR_KEEP) } };
        case "timeout":
            return { ok: false, error: { kind: "timeout", deadlineMs: outcome.deadlineMs } };
        case "aborted":
            return { ok: false, error: { kind: "aborted" } };
        case "spawn-error":
            return { ok: false, error: { kind: "spawn", code: outcome.code } };
    }
}
function parseJson(text, schema) {
    let raw;
    try {
        raw = JSON.parse(text);
    }
    catch {
        return { ok: false, error: { kind: "parse", detail: "not JSON" } };
    }
    const parsed = schema.safeParse(raw);
    if (parsed.success)
        return { ok: true, value: parsed.data };
    const issue = parsed.error.issues[0];
    return { ok: false, error: { kind: "parse", detail: `${issue?.path.join(".") ?? ""}: ${issue?.message ?? "invalid"}` } };
}
function parseLines(text, schema) {
    const lines = text.split("\n").filter((line) => line.trim().length > 0);
    const parsed = lines.map((line) => parseJson(line, schema));
    const failed = parsed.find((result) => !result.ok);
    if (failed && !failed.ok)
        return failed;
    return { ok: true, value: Object.freeze(parsed.flatMap((result) => (result.ok ? [result.value] : []))) };
}
function then(result, next) {
    return result.ok ? next(result.value) : result;
}
function requireName(value, what) {
    if (!SAFE_NAME.test(value))
        throw new Error(`Refusing a docker ${what} that could be read as an option: ${JSON.stringify(value)}.`);
    return value;
}
function requireAbsolute(value) {
    if (!posix.isAbsolute(value))
        throw new Error(`docker save/load take an absolute path, not ${JSON.stringify(value)}.`);
    return value;
}
/**
 * A client for one local engine. `dockerBin` must be host-spawn's resolved docker (host-spawn checks it
 * again before every call); `socket` must come from `localEngineSocket`.
 */
export function createDockerCli(spawner, dockerBin, socket) {
    const call = async (kind, args, options = {}) => outcomeToResult(await spawner.run({
        kind,
        file: dockerBin,
        args: ["-H", socket, ...args],
        cwd: "/",
        signal: options.signal,
        onOutput: options.onOutput,
        extraEnv: options.canary,
    }));
    const run = (args, options = {}) => call("docker", args, options);
    return {
        dockerBin,
        socket,
        run,
        attach: async (name, options = {}) => call("docker-attach", ["start", "-a", requireName(name, "container name")], options),
        info: async (options = {}) => then(await call(options.quiescence ? "docker-quiesce-info" : "docker", ["info", "--format", "{{json .}}"], { signal: options.signal }), (text) => parseJson(text, dockerInfoSchema)),
        inspectContainer: async (name) => then(await run(["inspect", "--type", "container", requireName(name, "container name")]), (text) => then(parseJson(text, containerInspectOutputSchema), (list) => ({ ok: true, value: list[0] }))),
        inspectImage: async (reference) => then(await run(["image", "inspect", requireName(reference, "image reference")]), (text) => then(parseJson(text, imageInspectOutputSchema), (list) => ({ ok: true, value: list[0] }))),
        psByLabel: async (label) => then(await run(["ps", "-a", "--no-trunc", "--filter", `label=${requireName(label, "label filter")}`, "--format", "{{json .}}"]), (text) => parseLines(text, psEntrySchema)),
        load: async (tarPath) => call("docker-load", ["load", "-i", requireAbsolute(tarPath)]),
        save: async (reference, outPath) => call("docker-save", ["save", "-o", requireAbsolute(outPath), requireName(reference, "image reference")]),
        pull: async (reference) => call("docker-pull", ["pull", requireName(reference, "image reference")]),
    };
}
