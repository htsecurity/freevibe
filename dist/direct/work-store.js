import { createHash, randomBytes } from "node:crypto";
import { mkdir, open, rename, rm } from "node:fs/promises";
import { constants } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { freevibePaths } from "../lib/paths.js";
const number = z.number().int().nonnegative().safe();
const status = z.enum(["running", "done", "error", "cancelled", "denied", "unconfirmed"]);
const title = z.string().max(145).regex(/^[^\p{Cf}\p{Cc}<>@]*$/u);
const shape = z.strictObject({
    owner: z.enum(["claude", "codex", "grok", "agy", "opencode", "muse", "freevibe"]), state: status, at: number, duration: number.optional(),
    advisor: z.enum(["claude-sonnet-5-5", "claude-opus-5-5"]).optional(),
    problem: z.enum(["access", "client", "model", "mode", "incomplete", "oversize", "lost", "timed-out", "max_tokens", "max_turn_requests", "refusal", "cancelled", "empty", "rate_limited", "stream_broken", "stall", "network", "malformed", "http", "no_providers", "all_failed", "permission", "rpc"]).optional(),
    lastSignal: number.optional(), signal: z.enum(["starting", "sent", "message", "tool", "permission", "allowed", "declined", "plan", "lost", "timed-out"]).optional(),
    recentFiles: z.array(title).max(3).optional(), omitted: number.optional(), runningTotal: number.optional(), partial: z.boolean().optional(),
    mode: z.literal("ultracode").optional(), model: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,62}$/iu).optional(), files: number, requests: number, nodes: z.array(z.strictObject({
        id: number, kind: z.enum(["workflow", "agent", "read", "write", "check", "command", "connect", "advisor", "search", "tool"]),
        afterText: number.max(1_000_000).optional(), started: number.optional(), updated: number.optional(), queued: z.boolean().optional(),
        state: status, title: title.optional(), result: title.optional(), duration: number.optional(), calls: number.optional(), tokens: number.optional(),
        source: z.enum(["freevibe", "claude", "codex", "acp"]),
    })).max(64),
});
const location = (root, session) => join(freevibePaths().cache, "work-" + createHash("sha256").update(root + "\0" + session).digest("hex") + ".json");
/** One last summary per saved conversation. Never retain the event stream or raw model output. */
export async function saveWork(root, session, board) {
    if (!session || board.state === "running")
        return;
    const durable = { ...board };
    delete durable.steer;
    delete durable.week;
    delete durable.context;
    const parsed = shape.safeParse(durable);
    if (!parsed.success)
        return;
    const dest = location(root, session), temp = dest + "." + randomBytes(8).toString("hex");
    await mkdir(freevibePaths().cache, { recursive: true, mode: 0o700 });
    const file = await open(temp, "wx", 0o600);
    try {
        try {
            await file.writeFile(JSON.stringify(parsed.data));
        }
        finally {
            await file.close();
        }
        await rename(temp, dest);
    }
    finally {
        await rm(temp, { force: true });
    }
}
export async function previousWork(root, session) {
    if (!session)
        return;
    try {
        const file = await open(location(root, session), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        try {
            const info = await file.stat();
            if (!info.isFile() || info.size > 64_000)
                return;
            const buffer = Buffer.alloc(64_001);
            const n = (await file.read(buffer, 0, buffer.length, 0)).bytesRead;
            if (n > 64_000)
                return;
            const board = shape.parse(JSON.parse(buffer.subarray(0, n).toString("utf8")));
            if (board.state !== "running")
                return board;
        }
        finally {
            await file.close();
        }
    }
    catch { /* A summary is optional. */ }
}
