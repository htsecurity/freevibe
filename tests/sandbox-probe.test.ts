import { expect, it } from "vitest";
import { dedicatedShareMatches, firewallMatches } from "../src/agent/sandbox/probe-checks.js";
import { FW_PULL_RULES, FW_RULES } from "../src/agent/sandbox/engine/colima.js";

it("requires exactly the dedicated work-root share and a closed guest firewall", () => {
  const workRoot = "/Users/person/.freevibe-work";
  const mounts = `lima-work ${workRoot} virtiofs rw 0 0\n/dev/vdc /mnt/lima-cidata iso9660 ro 0 0\nfusectl /sys/fs/fuse/connections fusectl rw 0 0\n`;
  const lima = { mounts: [{ location: `${workRoot}/`, writable: true }], ssh: { forwardAgent: false } };
  const colima = { rosetta: false, forwardAgent: false };
  expect(dedicatedShareMatches(workRoot, colima, lima, mounts)).toBe(true);
  expect(dedicatedShareMatches(workRoot, colima, lima, `${mounts}other /Users/person virtiofs rw 0 0\n`)).toBe(false);
  expect(firewallMatches(FW_RULES.split("\n").slice(2).join("\n"))).toBe(true);
  expect(firewallMatches(FW_PULL_RULES.split("\n").slice(2).join("\n"))).toBe(false);
});
