import { constants } from "node:fs";
import { open, opendir, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { record } from "./limits.js";
const sessionId = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/iu;
const runName = /^wf_[\da-z_-]{4,80}$/iu;
const id = (v) => typeof v === "string" && /^[a-z0-9_-]{1,100}$/iu.test(v);
const number = (v) => typeof v === "number" && Number.isSafeInteger(v) && v >= 0 && v <= 1_000_000_000;
const maxBytes = 192 * 1024;
/** Only short, plain answers. Never forward a prompt, preview, log, diagnostic, path or CLI identifier.
 * A second, project-specific redaction pass runs before any text is sent to the user interface. */
function short(v) {
    if (typeof v !== "string" || !v.trim() || v.length > 100 || !/^[\p{L}\p{M}\d ,.:;¿?¡!()·–'’+-]+$/u.test(v))
        return;
    if (/(?:password|private|clave|contraseña|api.key|token|key[:=]|secreto|secret|thought|thinking|reasoning|razonamiento|prompt|\d{8,}|[a-z\d]{26,})/iu.test(v))
        return;
    return v.trim();
}
export function workflowRows(observe) {
    const started = new Set(), finished = new Set();
    const completed = (key, state, result, stats) => {
        if (!started.has(key) || finished.has(key))
            return;
        finished.add(key);
        observe({ type: "workflow-record", key, state, result, ...(stats ? { stats } : {}) });
    };
    return (run, session, rows, report) => {
        if (!runName.test(run) || !sessionId.test(session))
            return;
        for (const row of rows) {
            if (!id(row.agentId))
                continue;
            const key = run + "/" + row.agentId;
            if (row.type === "started" && !started.has(key) && started.size < 60) {
                started.add(key);
                observe({ type: "workflow-record", key, state: "running", label: short(row.label) });
            }
            if (row.type === "result" && row.sessionId === session)
                completed(key, "done", short(row.result));
        }
        if (!report || report.runId !== run || !Array.isArray(report.workflowProgress))
            return;
        for (const row of report.workflowProgress.slice(0, 160)) {
            if (!record(row) || row.type !== "workflow_agent" || !id(row.agentId))
                continue;
            const key = run + "/" + row.agentId;
            if (!started.has(key))
                continue;
            if (number(row.tokens) || number(row.toolCalls) || number(row.durationMs))
                observe({ type: "workflow-record", key, state: "stats", stats: {
                        total_tokens: number(row.tokens) ? row.tokens : undefined, tool_uses: number(row.toolCalls) ? row.toolCalls : undefined, duration: number(row.durationMs) ? row.durationMs : undefined,
                    } });
            if (row.state === "error" || row.state === "failed")
                completed(key, "error");
            if (row.state === "cancelled" || row.state === "stopped")
                completed(key, "cancelled");
            if (row.state === "done")
                completed(key, "done");
        }
    };
}
async function bounded(file, since) {
    if (await realpath(file) !== file)
        return;
    const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
        const stat = await handle.stat();
        if (!stat.isFile() || stat.nlink !== 1 || stat.size > maxBytes || stat.size === 0 || stat.mtimeMs < since - 1000)
            return;
        const buffer = Buffer.alloc(stat.size);
        const n = (await handle.read(buffer, 0, buffer.length, 0)).bytesRead;
        return buffer.subarray(0, n).toString("utf8");
    }
    finally {
        await handle.close();
    }
}
const parse = (s) => {
    try {
        const row = JSON.parse(s);
        return record(row) ? [row] : [];
    }
    catch {
        return [];
    }
};
/** CLI releases may emit a single local_workflow for a whole fan-out. The current CLI also
 * writes per-child start and result records. Observe only a fresh Freevibe-created empty
 * working directory, its witnessed session and its workflow journal. Never enumerate
 * Claude projects, transcripts or other sessions. Treat the optional format as untrusted. */
export function workflowJournal(observe, home = homedir()) {
    const since = Date.now();
    const consume = workflowRows(observe);
    let folder = "", session = "", timer, pending;
    const tasks = new Set();
    const digests = new Map();
    const scan = async (last) => {
        if (!folder || !session || !tasks.size)
            return;
        const parent = join(folder, session), runs = join(parent, "subagents", "workflows");
        if (await realpath(runs) !== runs)
            return;
        const dir = await opendir(runs);
        let count = 0;
        for await (const entry of dir) {
            if (++count > 12)
                break;
            const run = entry.name;
            if (!entry.isDirectory() || !runName.test(run))
                continue;
            const file = join(runs, run, "journal.jsonl");
            const data = await bounded(file, since).catch(() => undefined);
            if (!data || (!last && digests.get(run) === data.length))
                continue;
            const lines = data.split("\n").slice(0, 320).filter(line => line.length < 16000).flatMap(parse);
            if (lines[0]?.type !== "launched")
                continue;
            const report = last ? (await bounded(join(parent, "workflows", run + ".json"), since).catch(() => undefined)) : undefined;
            const row = report ? parse(report)[0] : undefined;
            if (row && (!id(row.taskId) || !tasks.has(row.taskId) || row.runId !== run))
                continue;
            digests.set(run, data.length);
            consume(run, session, lines, row);
        }
    };
    const poll = () => {
        pending ??= scan(false).catch(() => { }).finally(() => { pending = undefined; });
    };
    return {
        cwd(dir) {
            if (!/^fv-direct-[A-Za-z0-9]{6}$/u.test(basename(dir)))
                return;
            const slug = dir.replace(/[^A-Za-z0-9]/gu, "-");
            if (slug.length < 200)
                folder = join(home, ".claude", "projects", slug);
        },
        event(row) {
            if (row.type !== "system" || row.subtype !== "task_started" || row.task_type !== "local_workflow")
                return;
            if (!folder || typeof row.session_id !== "string" || !sessionId.test(row.session_id) || !id(row.task_id))
                return;
            if (session && session !== row.session_id || tasks.size >= 12)
                return;
            session = row.session_id;
            tasks.add(row.task_id);
            if (!timer) {
                timer = setInterval(poll, 145);
                timer.unref();
            }
            poll();
        },
        async close() { clearInterval(timer); await pending; await scan(true).catch(() => { }); },
    };
}
