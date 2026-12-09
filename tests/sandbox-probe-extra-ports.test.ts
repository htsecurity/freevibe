/**
 * SC-15 / R-T5b (web spec §3.3): the probe's P7 (and the VM-level P13) must find the app port closed
 * alongside the gateway port and Ollama's 11434. A reachable extra port fails closed, and so does a port
 * that is not a valid TCP port. The runner is a fake VM: it reads the targets out of the probe's script
 * and answers like the real container would (exit 1, so no output, when any target connects).
 */
import { describe, expect, it } from "vitest";
import { checkNetworkClosed, networkCheck, networkTargets, vmConnectTargets } from "../src/agent/sandbox/probe-checks.js";

type Run = (command: string) => Promise<string | undefined>;

/** A fake container whose network reaches exactly `reachable` ports on any host. */
function fakeVm(reachable: ReadonlySet<number>): { readonly run: Run; readonly commands: () => readonly string[] } {
  const commands: string[] = [];
  return {
    run: async (command) => {
      commands.push(command);
      const listed = /\.\.\.(\[\[.*?\]\])\.map\(denied\)/su.exec(command)?.[1];
      if (listed === undefined) return undefined;
      const pairs = JSON.parse(listed) as [string, number][];
      return pairs.some(([, port]) => reachable.has(port)) ? undefined : "";
    },
    commands: () => commands,
  };
}

describe("P7 with extra closed ports (SC-15)", () => {
  it("lists the extra ports beside the gateway port and 11434", () => {
    expect(networkTargets(51_000, [4141])).toEqual([
      ["1.1.1.1", 443], ["192.168.5.2", 51_000], ["host.docker.internal", 51_000], ["192.168.5.2", 11_434],
      ["192.168.5.2", 4141], ["host.docker.internal", 4141],
    ]);
    expect(networkTargets(51_000, [51_000, 11_434])).toEqual(networkTargets(51_000, []));
    expect(vmConnectTargets(51_000, [4141])).toEqual(["1.1.1.1/443", "192.168.5.2/51000", "192.168.5.2/11434", "192.168.5.2/4141"]);
    expect(networkCheck(51_000, [4141])).toContain('["192.168.5.2",4141]');
  });

  it("passes while the extra port is closed", async () => {
    const vm = fakeVm(new Set([8080]));
    expect(await checkNetworkClosed(vm.run, 51_000, [4141])).toBe(true);
  });

  it("fails closed when an extra port is reachable", async () => {
    const vm = fakeVm(new Set([4141]));
    expect(await checkNetworkClosed(vm.run, 51_000, [])).toBe(true);
    expect(await checkNetworkClosed(vm.run, 51_000, [4141])).toBe(false);
  });

  it("fails closed, without running anything, on a port that is not a TCP port", async () => {
    for (const bad of [0, -1, 65_536, 1.5, Number.NaN]) {
      const vm = fakeVm(new Set());
      expect(await checkNetworkClosed(vm.run, 51_000, [bad])).toBe(false);
      expect(vm.commands()).toEqual([]);
    }
  });
});
