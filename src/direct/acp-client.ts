import { installedClient } from "./installed.js";
import { record } from "./limits.js";
import { run } from "./process.js";
import type { Access } from "./events.js";
import { isAcpAgent, needsAcpModel, type AcpAgent, type AcpReport } from "./acp-types.js";
import { museAcpDisabled, readMuse } from "./muse.js";
import { supportsOpenCode } from "./opencode.js";

export async function acpPath(who: AcpAgent, project?: string): Promise<string | undefined> {
  return isAcpAgent(who) ? installedClient(who, project) : undefined;
}

export function authResult(who: AcpAgent, code: number | null, data: string): Access {
  if (who === "agy") return code === 0 ? "ready" : code === 1 ? "signed-out" : "unknown";
  // OpenCode's free models may work without login. This only certifies client compatibility.
  if (who === "opencode") return code === 0 && supportsOpenCode(data) ? "ready" : "unknown";
  if (who !== "grok") return "unknown";
  try {
    const identity: unknown = JSON.parse(data);
    if (record(identity)) {
      if (identity.isAuthenticated === false && identity.status === "unauthenticated") return "signed-out";
      if (code === 0 && identity.isAuthenticated === true) return "ready";
    }
  } catch { /* No diagnostic, URL or account details leave this process. */ }
  return "unknown";
}

export async function museAccess(root?: string, signal = AbortSignal.timeout(15_000)): Promise<AcpReport> {
  const file=await acpPath("muse",root);
  if (!file || museAcpDisabled()) return {status:file?"disabled":"missing",limits:[],at:Date.now()};
  return readMuse(file,signal,root);
}

export async function acpAccess(who: AcpAgent, root?: string, signal = AbortSignal.timeout(15_000)): Promise<Access> {
  try {
    if (who === "muse") return (await museAccess(root,signal)).status;
    const client = await acpPath(who, root);
    if (!client) return "missing";
    const args = who === "agy" ? ["login", "--status"] : who === "opencode" ? ["--version"] : ["--no-auto-update", "whoami", "--format", "json"];
    let result = "";
    const code = await run({ client, args, ...(root ? { project: root } : {}), signal, ms: 14_000,
      out: chunk => who === "agy" || (result += chunk).length <= 64_000 });
    return authResult(who, code, result);
  } catch { return "unknown"; }
}

const signingIn = new Map<AcpAgent, Promise<Access>>();
export function acpLogin(who: AcpAgent, root?: string): Promise<Access> {
  const active = signingIn.get(who);
  if (active) return active;
  const promise = (async (): Promise<Access> => {
    const client = await acpPath(who, root);
    if (!client) return "missing";
    // Both need an interactive picker or device code in the official client.
    // Never hide a login in a headless process or relay codes through the web server.
    if (needsAcpModel(who)) return "unknown";
    const before = await acpAccess(who, root);
    if (before !== "signed-out") return before;
    if (await acpPath(who, root) !== client) return "unknown";
    const args = who === "agy" ? ["acp", "--login", "--disable-telemetry"] : ["--no-auto-update", "login", "--oauth"];
    await run({ client, args, ...(root ? {project:root} : {}), ms: 175_000, signal: AbortSignal.timeout(180_000) });
    return acpAccess(who, root);
  })().catch(() => "unknown" as const).finally(() => signingIn.delete(who));
  signingIn.set(who, promise);
  return promise;
}
