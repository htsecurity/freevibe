/**
 * The once-per-project notices of a web project (web spec P04, P70, P71) and the unknown-command line of
 * a typed `/word`: each notice comes once, after the frame that caused it, only on the host; an unknown
 * command suggests the closest name in each language.
 */
import { describe, expect, it } from "vitest";
import type { ServiceNotice } from "../src/agent/service/service-event.js";
import type { AgentEvent } from "../src/agent/types.js";
import { createHostNotices } from "../src/web/project/host-notices.js";
import { unknownCommand } from "../src/web/project/slash-run.js";

const tick = (): Promise<void> => new Promise((resolve) => queueMicrotask(resolve));

function rig(onHost = true): { notices: ServiceNotice[]; host: ReturnType<typeof createHostNotices> } {
  const notices: ServiceNotice[] = [];
  return { notices, host: createHostNotices({ publish: (notice) => notices.push(notice), onHost: () => onHost }) };
}

const answer = (provider: string, privacy: string): AgentEvent => ({ type: "answer", origin: { provider, model: "m" }, privacy } as unknown as AgentEvent);
const webTool = (name: string): AgentEvent => ({ type: "tool-end", name, ok: true } as unknown as AgentEvent);

describe("host notices", () => {
  it("say privacy once per provider and class, never for a local or private one", async () => {
    const { notices, host } = rig();
    host.observe(answer("alpha", "yes"));
    expect(notices).toEqual([]);
    await tick();
    host.observe(answer("alpha", "yes"));
    host.observe(answer("beta", "local"));
    await tick();
    expect(notices.map((notice) => notice.kind)).toEqual(["privacy-once"]);
    expect(notices[0]).toMatchObject({ provider: "alpha" });
  });

  it("say outside-computer at the first web tool on the host only", async () => {
    const { notices, host } = rig();
    host.observe(webTool("read_file"));
    host.observe(webTool("web_fetch"));
    host.observe(webTool("web_search"));
    await tick();
    expect(notices.map((notice) => notice.kind)).toEqual(["outside-computer"]);
    const sandboxed = rig(false);
    sandboxed.host.observe(webTool("web_fetch"));
    await tick();
    expect(sandboxed.notices).toEqual([]);
  });

  it("say host-network at the first ! that uses the network", async () => {
    const { notices, host } = rig();
    host.shellRan(false);
    host.shellRan(true);
    host.shellRan(true);
    await tick();
    expect(notices.map((notice) => notice.kind)).toEqual(["host-network"]);
  });
});

describe("an unknown command", () => {
  it("suggests the closest name in each language", () => {
    const line = unknownCommand("/mod");
    expect(line.es).toContain("/modo");
    expect(line.en).toContain("/mode");
  });

  it("points to /ayuda when nothing is close", () => {
    const line = unknownCommand("/zzzzzzzz");
    expect(line.es).toContain("/ayuda");
    expect(line.en).toContain("/help");
  });
});
