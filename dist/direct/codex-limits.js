import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clientEnv, reviewerPath } from "../guardian/reviewer.js";
import { VERSION } from "../version.js";
import { account } from "./client.js";
import { codexBalances, record } from "./limits.js";
/** Only initialize and read the quota. Never start threads, submit turns or request auth tokens. */
export function quotaStream(send, complete) {
    return readStream(send, complete, "account/rateLimits/read", codexBalances);
}
function readStream(send, complete, method, parse) {
    const emit = (request) => send(JSON.stringify(request) + "\n");
    let stage = 0;
    let input = "", bytes = 0;
    function finish(data) { if (stage !== 3) {
        stage = 3;
        complete(data);
    } }
    function onLine(line) {
        if (!line.trim())
            return;
        let message;
        try {
            message = JSON.parse(line);
        }
        catch {
            finish();
            return;
        }
        if (!record(message) || "method" in message)
            return;
        if (stage === 1 && message.id === 1) {
            if (!record(message.result) || message.error) {
                finish();
                return;
            }
            stage = 2;
            emit({ method: "initialized", params: {} });
            emit({ id: 2, method, params: method === "model/list" ? { includeHidden: false, limit: 100 } : {} });
        }
        else if (stage === 2 && message.id === 2)
            finish(message.error ? undefined : parse(message.result));
    }
    return {
        open() {
            if (stage !== 0)
                return;
            stage = 1;
            emit({ id: 1, method: "initialize", params: { clientInfo: { name: "freevibe", title: "Freevibe", version: VERSION }, capabilities: null } });
        },
        add(chunk) {
            if (stage === 0 || stage === 3)
                return;
            bytes += chunk.length;
            if (bytes > 1_048_576) {
                finish();
                return;
            }
            input += chunk;
            for (let end = input.indexOf("\n"); end >= 0; end = input.indexOf("\n")) {
                onLine(input.slice(0, end));
                input = input.slice(end + 1);
            }
        },
    };
}
export async function readCodexLimits(signal) {
    return codexRead(signal, "account/rateLimits/read", codexBalances);
}
export async function codexRead(signal, method, parse, root) {
    const client = await reviewerPath("codex", root);
    if (!client || signal.aborted || await account("codex", root, signal) !== "ready" ||
        await reviewerPath("codex", root) !== client || signal.aborted)
        return;
    const cwd = await mkdtemp(join(tmpdir(), "fv-limits-"));
    try {
        return await new Promise(resolve => {
            if (signal.aborted) {
                resolve(undefined);
                return;
            }
            const child = spawn(client, ["app-server", "--stdio", "-c", 'model_provider="openai"', "-c", "analytics.enabled=false",
                "--disable", "shell_tool", "--disable", "unified_exec", "--disable", "apps", "--disable", "plugins"], { cwd, env: clientEnv(client), shell: false, windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
            let value;
            let exiting = false;
            let kill;
            const stop = () => {
                if (exiting)
                    return;
                exiting = true;
                child.stdin.end();
                kill = setTimeout(() => child.kill("SIGKILL"), 850);
                kill.unref();
            };
            const stream = readStream(s => { if (!exiting)
                child.stdin.write(s); }, data => { value = data; stop(); }, method, parse);
            const deadline = setTimeout(stop, 13_000);
            const cleanup = () => {
                clearTimeout(deadline);
                clearTimeout(kill);
                signal.removeEventListener("abort", stop);
                resolve(signal.aborted ? undefined : value);
            };
            child.once("error", cleanup);
            child.once("close", cleanup);
            child.once("spawn", stream.open);
            child.stdin.on("error", stop);
            child.stdout.setEncoding("utf8");
            child.stdout.on("error", stop);
            child.stdout.on("data", (chunk) => { if (!exiting)
                stream.add(chunk); });
            signal.addEventListener("abort", stop, { once: true });
            if (signal.aborted)
                stop();
        });
    }
    finally {
        await rm(cwd, { recursive: true, force: true });
    }
}
