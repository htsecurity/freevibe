/**
 * One app-plane event stream kept open (web spec §2.7, §2.8): `fetch` with a streamed body (EventSource
 * cannot send `x-fv-app`), frames checked one by one, and a reconnect with backoff 0.5, 1, 2, 4, 8, 15 s
 * after an error or 45 s without even a heartbeat. Each reconnect sends the last seq the page holds, so
 * the server replays from there or answers `reset`. A 401 ends the session (api.ts) and stops here.
 */
import { openPlaneStream } from "../api.js";
import { splitEvents } from "./stream-parse.js";
import { frameOf } from "./wire-check.js";
const BACKOFF_MS = [500, 1_000, 2_000, 4_000, 8_000, 15_000];
const SILENCE_MS = 45_000;
function frameFrom(data) {
    try {
        return frameOf(JSON.parse(data));
    }
    catch {
        return undefined;
    }
}
async function readBody(body, handlers, poke) {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    for (;;) {
        const { value, done } = await reader.read();
        if (done)
            return;
        poke();
        buffer += decoder.decode(value, { stream: true });
        const split = splitEvents(buffer);
        buffer = split.rest;
        for (const data of split.datas) {
            const frame = frameFrom(data);
            if (frame !== undefined)
                handlers.onFrame(frame);
        }
    }
}
export function openStream(path, handlers) {
    let closed = false;
    let attempt = 0;
    let controller = new AbortController();
    let silence;
    let retry;
    const poke = () => {
        if (silence !== undefined)
            clearTimeout(silence);
        silence = setTimeout(() => controller.abort(), SILENCE_MS);
    };
    const schedule = () => {
        if (closed)
            return;
        handlers.onLink?.(false);
        const delay = BACKOFF_MS[Math.min(attempt, BACKOFF_MS.length - 1)] ?? 15_000;
        attempt += 1;
        retry = setTimeout(() => void connect(), delay);
    };
    async function connect() {
        if (closed)
            return;
        controller = new AbortController();
        const opened = await openPlaneStream(path, handlers.after(), controller.signal);
        if (closed)
            return;
        if (typeof opened === "number") {
            if (opened === 401 || opened === 404) {
                handlers.onGone?.(opened);
                return;
            }
            schedule();
            return;
        }
        attempt = 0;
        handlers.onLink?.(true);
        poke();
        try {
            await readBody(opened.body ?? new ReadableStream(), handlers, poke);
        }
        catch {
            // Aborted (silence or close) or the connection dropped: reconnect below unless closed.
        }
        if (silence !== undefined)
            clearTimeout(silence);
        schedule();
    }
    void connect();
    return {
        close() {
            closed = true;
            if (silence !== undefined)
                clearTimeout(silence);
            if (retry !== undefined)
                clearTimeout(retry);
            controller.abort();
        },
    };
}
