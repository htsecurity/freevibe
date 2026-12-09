/**
 * Manual clears the session's command grants, in the service (S3-R2-03; web spec §1.4 setMode "… ask clears
 * grants", P44 "Ask clears grants and says so", P47): every path into Manual (setMode from any client,
 * Shift+Tab's cycleMode) clears the "Sí durante esta sesión" grants and, when some were cleared, emits
 * `notice grants-cleared` with the TUI's sentence. Other modes keep them.
 */
import { describe, expect, it } from "vitest";
import { createAgentService } from "../src/agent/service/agent-service.js";
import { GRANTS_CLEARED_NOTICE } from "../src/agent/service/copy.js";
import { TUI_CLIENT } from "../src/agent/service/prompt-broker.js";
import type { ServiceEvent } from "../src/agent/service/service-event.js";
import type { PermissionMode, Redactor } from "../src/agent/types.js";

const redactor: Redactor = { redact: (text) => text, redactCommandOutput: (text) => text, longestSecret: 0 };
const WEB = { id: "tab-1", kind: "web" } as const;

function rig(start: PermissionMode, grants: readonly string[]) {
  let mode = start;
  let held = [...grants];
  const local: ServiceEvent[] = [];
  const service = createAgentService({
    scope: { kind: "project", pid: "p1" }, redactor: () => redactor, timeZone: "UTC",
    quotaFacts: (_question, at) => ({ model: "kilo/m", waitUntil: { at, basis: "freevibe" }, addKeySuggestions: [] }),
    local: { onServiceEvent: (event) => local.push(event) },
    modes: {
      current: () => mode, apply: (next) => { mode = next; }, executor: () => "host", chatOnly: false,
      clearGrants: () => { const cleared = held.length; held = []; return cleared; },
    },
  });
  const notices = (): unknown[] => local.filter((event) => event.type === "notice" && event.notice.kind === "grants-cleared");
  return { service, mode: () => mode, grants: () => held, notices };
}

describe("Manual clears the session's command grants and says so", () => {
  it("setMode('ask', WEB) clears them and emits grants-cleared with the TUI sentence", async () => {
    const r = rig("auto", ["npm test", "make"]);
    await expect(r.service.setMode("ask", WEB)).resolves.toEqual({ status: "applied" });
    expect(r.mode()).toBe("ask");
    expect(r.grants()).toEqual([]);
    expect(r.notices()).toEqual([{ type: "notice", notice: { kind: "grants-cleared", text: GRANTS_CLEARED_NOTICE } }]);
    expect(GRANTS_CLEARED_NOTICE.es).toBe("Permisos de comandos de la sesión borrados: cada comando vuelve a preguntar.");
  });

  it("from the TUI too, and Shift+Tab into Manual (plan → ask)", async () => {
    const tui = rig("auto-edit", ["npm test"]);
    await tui.service.setMode("ask", TUI_CLIENT);
    expect(tui.grants()).toEqual([]);
    expect(tui.notices()).toHaveLength(1);
    const cycled = rig("plan", ["npm test"]);
    cycled.service.cycleMode();
    expect(cycled.mode()).toBe("ask");
    expect(cycled.grants()).toEqual([]);
    expect(cycled.notices()).toHaveLength(1);
  });

  it("no grants: no notice; another mode keeps the grants", async () => {
    const none = rig("auto", []);
    await none.service.setMode("ask", WEB);
    expect(none.notices()).toEqual([]);
    const kept = rig("ask", ["npm test"]);
    await kept.service.setMode("auto-edit", WEB);
    expect(kept.grants()).toEqual(["npm test"]);
    expect(kept.notices()).toEqual([]);
  });
});
