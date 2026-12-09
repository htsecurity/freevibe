/**
 * An idle park with the sandbox on (web spec §1.7, §7): the park closes the sandbox session like close()
 * does, and the next visit comes back on the host with the switch free to enter again. Real hub on
 * embedded gateways, a fake persistent sandbox; no engine, no VM.
 */
import { afterEach, describe, expect, it } from "vitest";
import { fakePersistentSandbox } from "./helpers/fake-persistent-sandbox.js";
import { hubRig, type HubRig } from "./helpers/web-hub.js";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

describe("parking a project with the sandbox on", () => {
  it("closes the sandbox session; the unpark comes back on the host and can enter again", async () => {
    const sandbox = fakePersistentSandbox();
    cleanup.push(sandbox.cleanup);
    const made: HubRig = await hubRig({ idleParkMs: 0, openSandbox: sandbox.open });
    cleanup.push(made.close);
    const root = await made.folder("proyectos/app", { "src/a.ts": "export const a = 1;\n" });
    await made.trust(root);
    const answer = await made.hub.open({ path: root });
    if (answer.status !== "open") throw new Error(`expected open, got ${answer.status}`);
    const project = await made.hub.project(answer.pid);

    const started = await project.session.sandbox.enter({ network: "offline", fresh: true });
    expect(await started.done).toMatchObject({ status: "entered", network: "offline" });
    expect(await project.session.sandbox.state()).toMatchObject({ on: true, network: "offline" });

    await made.hub.sweepIdle();
    expect((await made.hub.projects()).find((summary) => summary.pid === answer.pid)?.live).toBe("parked");
    expect(sandbox.closes()).toBe(1);

    const back = await made.hub.project(answer.pid);
    expect(back).not.toBe(project);
    expect((await back.session.sandbox.state()).on).toBe(false);
    const again = await back.session.sandbox.enter({ network: "offline", fresh: true });
    expect(await again.done).toMatchObject({ status: "entered" });
  });
});
