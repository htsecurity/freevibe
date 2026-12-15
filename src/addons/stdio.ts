/** Bounded, newline-delimited JSON-RPC for the local ACP and MCP clients. */
import { spawn } from "node:child_process";
import { record } from "../direct/limits.js";

export type Payload = Record<string, unknown>;
export class RpcFailure extends Error {
  constructor(readonly code?: number) { super("The local client could not complete its request."); }
}
interface Options {
  /** Only the outbound ACP image prompt. MCP and all inbound messages keep their 1 MiB cap. */
  readonly imagePrompt?:boolean;
  readonly file: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  readonly notification?: (method: string, params: Payload) => void;
  readonly request?: (method: string, params: Payload) => Promise<unknown>;
  readonly closed?: () => void;
}
export interface Peer {
  alive(): boolean;
  call(method: string, params: Payload, signal: AbortSignal): Promise<Payload>;
  notify(method: string, params: Payload): void;
  close(): void;
}
const MAX_LINE = 1024 * 1024;
type Reply = (message?: Payload) => void;

export function stdioPeer(options: Options): Peer {
  const grouped = process.platform !== "win32";
  const child = spawn(options.file, [...options.args], {
    cwd: options.cwd, env: options.env, windowsHide: true, detached: grouped, stdio: "pipe", shell: false,
  });
  const pending = new Map<number, Reply>();
  let seq = 0, closed = false, buffer = "", handling = 0;
  function close(): void {
    if (closed) return;
    closed = true;
    child.stdin.destroy();
    child.stdout.destroy();
    child.stderr.destroy();
    if (child.exitCode === null && child.signalCode === null) {
      try {
        if (grouped && child.pid) process.kill(-child.pid, "SIGKILL");
        else child.kill("SIGKILL");
      } catch { /* Already gone. */ }
    }
    for (const resolve of pending.values()) resolve();
    pending.clear();
    options.closed?.();
  }
  function send(packet: Payload): void {
    if (closed) return;
    const value = JSON.stringify({ jsonrpc: "2.0", ...packet }) + "\n";
    const limit=options.imagePrompt&&packet.method==="session/prompt"?14*MAX_LINE:MAX_LINE;
    if (Buffer.byteLength(value)>limit||child.stdin.writableLength>MAX_LINE)return close();
    child.stdin.write(value, err => { if (err) close(); });
  }
  function incoming(item: unknown): void {
    if (!record(item) || item.jsonrpc !== "2.0") return close();
    const { id, method } = item;
    if (typeof method !== "string") {
      if (typeof id === "number") pending.get(id)?.(item);
      return;
    }
    const params = record(item.params) ? item.params : {};
    if (id === undefined) { options.notification?.(method, params); return; }
    if ((typeof id !== "string" && typeof id !== "number") || String(id).length > 160) return close();
    const reject = () => send({ id, error: { code: -32601, message: "Unsupported method" } });
    if (!options.request || handling >= 4) return reject();
    handling++;
    void options.request(method, params).then(
      result => result === undefined ? reject() : send({ id, result }),
      reject,
    ).finally(() => { handling--; });
  }
  child.once("error", close);
  child.once("close", close);
  for (const stream of [child.stdin, child.stdout, child.stderr]) stream.on("error", close);
  child.stderr.resume(); // Diagnostics can include local paths, private config or secrets.
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
    try {
      buffer += chunk;
      let end: number;
      while ((end = buffer.indexOf("\n")) !== -1) {
        if (end > MAX_LINE) return close();
        const line = buffer.slice(0, end).trim();
        buffer = buffer.slice(end + 1);
        if (line) incoming(JSON.parse(line));
        if (closed) return;
      }
      if (buffer.length > MAX_LINE) close();
    } catch { close(); }
  });
  return {
    alive: () => !closed,
    call(method, params, signal) {
      if (closed || signal.aborted || pending.size >= 12) return Promise.reject(new RpcFailure());
      const id = ++seq;
      return new Promise<Payload>((resolve, reject) => {
        const cancel = () => reply();
        const reply: Reply = message => {
          pending.delete(id);
          signal.removeEventListener("abort", cancel);
          if (!message || signal.aborted || message.error !== undefined || !record(message.result)) {
            const error = message?.error;
            reject(new RpcFailure(record(error) && typeof error.code === "number" ? error.code : undefined));
          } else resolve(message.result);
        };
        pending.set(id, reply);
        signal.addEventListener("abort", cancel, { once: true });
        send({ id, method, params });
      });
    },
    notify: (method, params) => send({ method, params }),
    close,
  };
}
