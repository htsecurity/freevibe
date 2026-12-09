/**
 * SC-15 end to end with a fake runner (web spec §3.3, §11 S9 security "P7 with the app port closed"):
 * the web app enters the sandbox and hands the open the port it serves on; the probe's network item fed
 * that list fails closed against a fake VM whose network reaches that live listener, and passes against a
 * VM whose network is closed. Without the app port in the list the same leaky VM would pass, so the
 * port the web passes is what catches it. The fake VM reads the targets from the probe's own script
 * (as tests/sandbox-probe-extra-ports.test.ts does) and really connects to 127.0.0.1 for the extra ports
 * only; nothing leaves this computer. The real probe on Colima is the final acceptance's.
 */
import { connect } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { checkNetworkClosed } from "../src/agent/sandbox/probe-checks.js";
import { fakePersistentSandbox } from "./helpers/fake-persistent-sandbox.js";
import { apiRig } from "./helpers/web-api.js";
import { until } from "./helpers/web-hub.js";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

/** A gateway port nothing listens on (discard); the probe always lists it, the fake VM never reaches it. */
const GATEWAY_PORT = 9;
const CONNECT_MS = 1_000;

const reachable = (port: number): Promise<boolean> =>
  new Promise((resolve) => {
    const socket = connect({ host: "127.0.0.1", port, timeout: CONNECT_MS });
    const done = (value: boolean): void => {
      socket.destroy();
      resolve(value);
    };
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
    socket.once("timeout", () => done(false));
  });

/**
 * A fake probe container. `leaks`: its network reaches this computer's listeners on `extraPorts` (a broken
 * sandbox); otherwise nothing connects. Like the real one it prints nothing (exit 1) when any target connects.
 */
function fakeVm(leaks: boolean, extraPorts: readonly number[]): (command: string) => Promise<string | undefined> {
  return async (command) => {
    const listed = /\.\.\.(\[\[.*?\]\])\.map\(denied\)/su.exec(command)?.[1];
    if (listed === undefined) return undefined;
    const targets = (JSON.parse(listed) as [string, number][]).map(([, port]) => port).filter((port) => extraPorts.includes(port));
    if (!leaks) return "";
    const results = await Promise.all(targets.map(reachable));
    return results.some(Boolean) ? undefined : "";
  };
}

describe("P7 with the web app's port (SC-15, fake runner)", () => {
  it("the port the web passes to the open is live, and the probe fails closed when the sandbox can reach it", async () => {
    const sandbox = fakePersistentSandbox();
    cleanup.push(sandbox.cleanup);
    const made = await apiRig({ hub: { openSandbox: sandbox.open } });
    cleanup.push(made.close);
    const pid = await made.openTrusted("proyectos/app");
    expect((await made.send("POST", `/app/api/projects/${pid}/sandbox/enter`, { network: "offline" })).status).toBe(202);
    await until(() => sandbox.calls()[0]);
    const extra = sandbox.calls()[0]?.extraClosedPorts ?? [];
    expect(extra).toEqual([made.plane.port]);
    expect(await reachable(made.plane.port)).toBe(true);

    expect(await checkNetworkClosed(fakeVm(true, extra), GATEWAY_PORT, extra)).toBe(false);
    expect(await checkNetworkClosed(fakeVm(false, extra), GATEWAY_PORT, extra)).toBe(true);
    expect(await checkNetworkClosed(fakeVm(true, extra), GATEWAY_PORT, [])).toBe(true);
  });
});
