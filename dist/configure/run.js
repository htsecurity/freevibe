import { homedir } from "node:os";
import { gatewayBaseUrl } from "../lib/config.js";
import { readTextIfExists } from "../lib/fsx.js";
/** The real machine: home, env and platform of this process. */
export function machineContext() {
    return { home: homedir(), env: process.env, platform: process.platform };
}
export function planContext(machine, config, alias, makeDefault) {
    return { ...machine, baseUrl: gatewayBaseUrl(config), token: config.token, alias, makeDefault };
}
export async function readSnapshot(paths) {
    const entries = await Promise.all(paths.map(async (path) => [path, await readTextIfExists(path)]));
    return new Map(entries);
}
/** Reads the files the target needs, then plans (the planning itself is pure). */
export async function planTarget(target, ctx) {
    return target.plan(ctx, await readSnapshot(target.inputs(ctx)));
}
