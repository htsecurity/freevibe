/**
 * The ChangeTracker's S3 surface (web spec §1.4 "ChangeTracker", F4, F15): `writes()`, `state()`,
 * `createChangeTracker({initial, shared})` and the cross-process write epoch rules. The epoch is faked
 * in memory for the rules, and the real one (lib/write-epoch.ts under a temp FREEVIBE_HOME) checks the
 * wiring end to end.
 */
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createChangeTracker, type SharedWritesView } from "../src/agent/permissions/changes.js";
import { markProject, type ProjectPresence } from "../src/lib/project-presence.js";
import type { EpochSnapshot } from "../src/lib/write-epoch.js";
import { sharedWrites } from "../src/lib/write-epoch.js";

/** One root's epoch in memory: `own` is this agent's view; `foreign()` is another agent writing. */
function fakeEpoch(start = 0): { view: SharedWritesView; foreign: () => void; others: { client: "tui" | "headless" | "web"; since: number }[]; failNext: () => void } {
  let epoch = start;
  let ownBumps = 0;
  let fail = false;
  const others: { client: "tui" | "headless" | "web"; since: number }[] = [];
  const snap = (): EpochSnapshot => ({ epochs: epoch === 0 ? {} : { root: epoch }, ownBumps });
  const view: SharedWritesView = {
    bump: async () => { epoch += 1; ownBumps += 1; },
    snapshot: async () => snap(),
    observe: async (base) => {
      if (fail) { fail = false; throw new Error("unreadable"); }
      const now = snap();
      const advanced = (now.epochs.root ?? 0) - (base.epochs.root ?? 0) - (now.ownBumps - base.ownBumps) > 0;
      return { advanced, snapshot: now };
    },
    otherAgents: async () => [...others],
  };
  return { view, foreign: () => { epoch += 1; }, others, failNext: () => { fail = true; } };
}

describe("writes() and state()", () => {
  it("counts every note, and state() carries written, riskAccepted and the epochs", () => {
    const tracker = createChangeTracker();
    expect(tracker.writes()).toBe(0);
    tracker.note();
    tracker.note();
    expect(tracker.writes()).toBe(2);
    tracker.acceptRisk();
    expect(tracker.state()).toEqual({ written: true, riskAccepted: true, epochs: {} });
    tracker.approved();
    expect(tracker.writes()).toBe(2);
    expect(tracker.state()).toEqual({ written: false, riskAccepted: true, epochs: {} });
  });

  it("restores from state(): an accepted risk survives a park, and the written flag too", () => {
    const parked = createChangeTracker();
    parked.note();
    parked.acceptRisk();
    const restored = createChangeTracker({ initial: parked.state() });
    expect(restored.changed()).toBe(false);
    expect(restored.state()).toEqual(parked.state());
    restored.forgetRisk();
    expect(restored.changed()).toBe(true);
    expect(createChangeTracker({ initial: { written: true, riskAccepted: false, epochs: {} } }).changed()).toBe(true);
  });

  it("keeps the boolean form", () => {
    expect(createChangeTracker(true).changed()).toBe(true);
    expect(createChangeTracker(false).changed()).toBe(false);
  });
});

describe("other processes' writes (F4)", () => {
  it("a fresh tracker starts from its creation snapshot: writes before it do not count, a later one does", async () => {
    const epoch = fakeEpoch(5);
    const tracker = createChangeTracker({ shared: epoch.view });
    await tracker.refresh();
    expect(tracker.changed()).toBe(false);
    epoch.foreign();
    await tracker.refresh();
    expect(tracker.changed()).toBe(true);
  });

  it("this agent's own writes bump the epoch but never count as another agent's", async () => {
    const epoch = fakeEpoch();
    const tracker = createChangeTracker({ shared: epoch.view });
    tracker.note();
    tracker.acceptRisk();
    tracker.note();
    await tracker.refresh();
    expect(tracker.changed()).toBe(false);
    expect((await epoch.view.snapshot()).epochs.root).toBe(2);
  });

  it("another agent's write dirties the project even after 'entiendo el riesgo'", async () => {
    const epoch = fakeEpoch();
    const tracker = createChangeTracker({ shared: epoch.view });
    tracker.note();
    await tracker.refresh();
    tracker.acceptRisk();
    expect(tracker.changed()).toBe(false);
    epoch.foreign();
    await tracker.refresh();
    expect(tracker.changed()).toBe(true);
    // Accepting again (the card was answered with the session option) covers what was seen then.
    tracker.acceptRisk();
    await tracker.refresh();
    expect(tracker.changed()).toBe(false);
  });

  it("an approved project task cleans the foreign write it was asked about", async () => {
    const epoch = fakeEpoch();
    const tracker = createChangeTracker({ shared: epoch.view });
    await tracker.settled();
    epoch.foreign();
    await tracker.refresh();
    expect(tracker.changed()).toBe(true);
    tracker.approved();
    expect(tracker.changed()).toBe(false);
    await tracker.refresh();
    expect(tracker.changed()).toBe(false);
  });

  it("a write after the last look still counts after an approval (the snapshot is the one the user was asked from)", async () => {
    const epoch = fakeEpoch();
    const tracker = createChangeTracker({ shared: epoch.view });
    await tracker.refresh();
    epoch.foreign();
    tracker.approved();
    await tracker.refresh();
    expect(tracker.changed()).toBe(true);
  });

  it("another live agent on a related root keeps it dirty, whatever was accepted, and names its client", async () => {
    const epoch = fakeEpoch();
    const tracker = createChangeTracker({ shared: epoch.view });
    tracker.acceptRisk();
    epoch.others.push({ client: "tui", since: 1_000 });
    await tracker.refresh();
    expect(tracker.changed()).toBe(true);
    expect(tracker.otherAgent()).toEqual({ client: "tui", since: 1_000 });
    epoch.others.splice(0);
    await tracker.refresh();
    expect(tracker.otherAgent()).toBeUndefined();
    expect(tracker.changed()).toBe(false);
  });

  it("fails closed when the epoch cannot be read", async () => {
    const epoch = fakeEpoch();
    const tracker = createChangeTracker({ shared: epoch.view });
    epoch.failNext();
    await tracker.refresh();
    expect(tracker.changed()).toBe(true);
  });

  it("a foreign write survives a park: state() keeps it written and not accepted", async () => {
    const epoch = fakeEpoch();
    const tracker = createChangeTracker({ shared: epoch.view });
    await tracker.settled();
    tracker.acceptRisk();
    epoch.foreign();
    await tracker.refresh();
    expect(tracker.state()).toMatchObject({ written: true, riskAccepted: false });
    expect(createChangeTracker({ initial: tracker.state() }).changed()).toBe(true);
  });

  it("a restored tracker compares against the stored epochs, so a write while parked counts", async () => {
    const epoch = fakeEpoch();
    const first = createChangeTracker({ shared: epoch.view });
    await first.refresh();
    const stored = first.state();
    epoch.foreign();
    const second = createChangeTracker({ initial: stored, shared: epoch.view });
    await second.refresh();
    expect(second.changed()).toBe(true);
  });
});

describe("the real write epoch (lib/write-epoch.ts)", () => {
  let base: string;
  let previousHome: string | undefined;
  const held: ProjectPresence[] = [];

  beforeEach(async () => {
    base = await realpath(await mkdtemp(join(tmpdir(), "fv-tracker-")));
    previousHome = process.env.FREEVIBE_HOME;
    process.env.FREEVIBE_HOME = join(base, "home");
    await mkdir(join(base, "app", "packages", "api"), { recursive: true });
  });

  afterEach(async () => {
    await Promise.all(held.splice(0).map((marker) => marker.release()));
    if (previousHome === undefined) delete process.env.FREEVIBE_HOME;
    else process.env.FREEVIBE_HOME = previousHome;
    await rm(base, { recursive: true, force: true });
  });

  it("two agents on nested roots: a write by one dirties the other, never itself (T-F4c iii, core)", async () => {
    const app = createChangeTracker({ shared: sharedWrites(join(base, "app"), "1111111111111111", "web") });
    const api = createChangeTracker({ shared: sharedWrites(join(base, "app", "packages", "api"), "2222222222222222", "web") });
    await Promise.all([app.refresh(), api.refresh()]);
    api.note();
    api.approved();
    await api.settled();
    await Promise.all([app.refresh(), api.refresh()]);
    expect(api.changed()).toBe(false);
    expect(app.changed()).toBe(true);
  });

  it("another agent's live marker on the root makes it ask and names the client", async () => {
    const tui = await markProject(join(base, "app"), "tui");
    held.push(tui);
    const web = createChangeTracker({ shared: sharedWrites(join(base, "app"), "3333333333333333", "web") });
    await web.refresh();
    expect(web.changed()).toBe(true);
    expect(web.otherAgent()?.client).toBe("tui");
  });
});
