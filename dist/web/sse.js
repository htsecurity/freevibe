export const SSE_HEARTBEAT_MS = 15_000;
export const SSE_MAX_PER_PROJECT = 8;
export const SSE_MAX_PER_SESSION = 24;
export function frameText(frame) {
    return `id: ${frame.seq}\nevent: ev\ndata: ${JSON.stringify(frame)}\n\n`;
}
export function createSseRegistry(options = {}) {
    const maxPerScope = options.maxPerScope ?? SSE_MAX_PER_PROJECT;
    const maxPerOwner = options.maxPerOwner ?? SSE_MAX_PER_SESSION;
    const heartbeatMs = options.heartbeatMs ?? SSE_HEARTBEAT_MS;
    let streams = [];
    let nextId = 1;
    const evict = (match, max) => {
        const matching = streams.filter(match);
        for (const stream of matching.slice(0, Math.max(0, matching.length - max + 1)))
            stream.close();
    };
    return {
        open(res, scope, owner, cleanup) {
            evict((stream) => stream.scope === scope, maxPerScope);
            evict((stream) => stream.owner === owner, maxPerOwner);
            res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store", "x-accel-buffering": "no", connection: "keep-alive" });
            res.flushHeaders();
            let ended = false;
            const timer = setInterval(() => { if (!ended)
                res.write(": hb\n\n"); }, heartbeatMs);
            timer.unref();
            const stream = {
                id: nextId++,
                scope,
                owner,
                closed: () => ended,
                send(frame) {
                    if (!ended)
                        res.write(frameText(frame));
                },
                close() {
                    if (ended)
                        return;
                    ended = true;
                    clearInterval(timer);
                    streams = streams.filter((other) => other !== stream);
                    cleanup();
                    res.end();
                },
            };
            res.on("close", () => stream.close());
            streams = [...streams, stream];
            return stream;
        },
        sendTo(scope, owner, frame) {
            const targets = streams.filter((stream) => stream.scope === scope && stream.owner === owner);
            for (const stream of targets)
                stream.send(frame);
            return targets.length;
        },
        count: (scope) => streams.filter((stream) => stream.scope === scope).length,
        closeAll() {
            for (const stream of streams)
                stream.close();
        },
    };
}
