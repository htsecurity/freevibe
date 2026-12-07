import { describe, expect, it } from "vitest";
import { applySandboxNetwork, type SandboxFirewall } from "../src/agent/sandbox/session.js";

function firewall(ok: boolean): SandboxFirewall & { readonly calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    async setFirewall(mode) {
      calls.push(mode);
      return { ok };
    },
  };
}

describe("sandbox network fails closed", () => {
  it("refuses internet when there is no dedicated VM firewall", async () => {
    expect(await applySandboxNetwork("bridge", undefined)).toBe(false);
    expect(await applySandboxNetwork("none", undefined)).toBe(true);
  });

  it("goes online only when the firewall's online rules applied", async () => {
    const good = firewall(true);
    expect(await applySandboxNetwork("bridge", good)).toBe(true);
    expect(good.calls).toEqual(["online"]);
    expect(await applySandboxNetwork("bridge", firewall(false))).toBe(false);
  });

  it("treats a firewall error as a refusal", async () => {
    const broken: SandboxFirewall = { setFirewall: async () => { throw new Error("ssh failed"); } };
    expect(await applySandboxNetwork("bridge", broken)).toBe(false);
  });

  it("closes the network with the full firewall when going offline", async () => {
    const fw = firewall(true);
    expect(await applySandboxNetwork("none", fw)).toBe(true);
    expect(fw.calls).toEqual(["full"]);
  });
});
