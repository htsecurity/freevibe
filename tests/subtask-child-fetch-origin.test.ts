/**
 * P50 (web spec §3.4 F8): a web address a subtask's child session asks for names the subtask on its card
 * ("Lo pide: subtarea {n}"). The child's permission requests for web_fetch carry the subtask's 1-based
 * number in this session; every other request kind goes to the app's prompt unchanged.
 */
import { describe, expect, it } from "vitest";
import { subtaskAsk } from "../src/agent/subtask-child.js";
import type { PermissionDecision, PermissionRequest } from "../src/agent/types.js";

const ORIGIN = { provider: "kilo", model: "free/m" } as const;
const WEB: PermissionRequest = { kind: "web", tool: "web_fetch", url: "https://example.com/a", host: "example.com", requestedBy: ORIGIN };

function recorder(): { readonly ask: (request: PermissionRequest) => Promise<PermissionDecision>; readonly seen: PermissionRequest[] } {
  const seen: PermissionRequest[] = [];
  return { seen, ask: async (request) => { seen.push(request); return { kind: "deny" }; } };
}

describe("a subtask's web address names the subtask", () => {
  it("tags a web_fetch request with the subtask number and leaves the original untouched", async () => {
    const app = recorder();
    await subtaskAsk(app.ask, 2)(WEB);
    expect(app.seen).toEqual([{ ...WEB, subtask: 2 }]);
    expect("subtask" in WEB).toBe(false);
  });

  it("passes a command request through unchanged", async () => {
    const app = recorder();
    const command: PermissionRequest = {
      kind: "command", command: "ls", cwd: ".", shell: "bash", timeoutSeconds: 120, requestedBy: ORIGIN,
      classification: { kind: "read-only", reasons: [] } as unknown as Extract<PermissionRequest, { kind: "command" }>["classification"],
    };
    await subtaskAsk(app.ask, 1)(command);
    expect(app.seen).toEqual([command]);
  });
});
