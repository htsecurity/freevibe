/**
 * The sandbox copy's two questions (web spec §7.1, §7.2). Entering with a previous copy asks
 * `confirm/sandbox-resume` (keep, start fresh losing {n} changes, cancel); "Empezar de cero" asks
 * `confirm/sandbox-reset` with the first 10 unapplied files when any would be lost, keeps the copy on
 * Cancel, leaves an open sandbox before deleting, never deletes a copy another window holds, and refuses
 * while an activity runs. The real broker; the copy, its diff and the delete are fakes.
 */
import { describe, expect, it } from "vitest";
import type { SandboxDiffEntry } from "../src/agent/sandbox/manager.js";
import type { Localized } from "../src/agent/service/card-spec.js";
import { createPromptBroker } from "../src/agent/service/prompt-broker.js";
import { createSandboxCopyActions, RESET_PREVIEW } from "../src/agent/service/sandbox-copy-actions.js";

const WEB = { id: "tab-1", kind: "web" } as const;
const PROJECT = { kind: "project", pid: "p1" } as const;

const entry = (index: number): SandboxDiffEntry => ({ path: `src/f${index}.ts`, kind: "added", bytes: 10, sha256: "a".repeat(64) });

interface RigOptions {
  readonly copy?: string;
  readonly open?: string;
  readonly changes?: number;
  readonly inUse?: boolean;
  readonly diffFails?: boolean;
}

function rig(options: RigOptions = {}) {
  const broker = createPromptBroker();
  const infos: Array<{ readonly tone: string; readonly text: Localized }> = [];
  const resets: string[] = [];
  let exits = 0;
  let busy = false;
  let open = options.open;
  const actions = createSandboxCopyActions({
    root: "/project", scope: PROJECT, busy: () => busy, closed: () => false,
    open: (request) => {
      const opened = broker.open(request);
      return { id: opened.prompt.id, resolution: opened.result };
    },
    info: (tone, text) => infos.push({ tone, text }),
    openCopy: () => open,
    exit: async () => {
      exits += 1;
      open = undefined;
      return { status: "left", mode: "ask" };
    },
    existingCopy: async () => options.copy,
    diff: async () => options.diffFails ? Promise.reject(new Error("unreadable")) : Array.from({ length: options.changes ?? 0 }, (_unused, index) => entry(index)),
    reset: async (root) => {
      resets.push(root);
      return options.inUse === true ? { ok: false, inUse: { pid: 1, since: 0 } } : { ok: true };
    },
  });
  return { broker, infos, resets, exits: () => exits, setBusy: (value: boolean) => { busy = value; }, actions };
}

describe("confirm/sandbox-resume (§7.1)", () => {
  it("asks nothing when there is no previous copy", async () => {
    expect(await rig().actions.askResume()).toEqual({ status: "none" });
  });

  it("offers keeping the copy (default), starting fresh losing its changes, or cancelling", async () => {
    const r = rig({ copy: "/copies/p1", changes: 3 });
    const question = await r.actions.askResume();
    if (question.status !== "awaiting-consent") throw new Error(`expected a card, got ${question.status}`);
    const prompt = r.broker.pending().find((pending) => pending.id === question.promptId);
    expect(prompt?.kind).toBe("confirm/sandbox-resume");
    expect(prompt?.card.defaultValue).toBe("keep");
    expect(prompt?.card.options.map((option) => option.label.es)).toEqual(["Seguir con la copia anterior", "Empezar de cero (se pierden 3 cambios)", "Cancelar"]);
    expect(prompt?.card.options[1]?.tone).toBe("danger");
    expect(r.broker.answer(question.promptId, { value: "fresh" }, WEB)).toEqual({ ok: true });
    expect(await question.done).toEqual({ fresh: true });
  });

  it("keep resumes the copy; cancel enters nothing", async () => {
    const keep = rig({ copy: "/copies/p1" });
    const asked = await keep.actions.askResume();
    if (asked.status !== "awaiting-consent") throw new Error("expected a card");
    expect(keep.broker.pending()[0]?.card.options[1]?.label.es).toBe("Empezar de cero");
    keep.broker.answer(asked.promptId, { value: "keep" }, WEB);
    expect(await asked.done).toEqual({ fresh: false });

    const cancel = rig({ copy: "/copies/p1" });
    const again = await cancel.actions.askResume();
    if (again.status !== "awaiting-consent") throw new Error("expected a card");
    cancel.broker.answer(again.promptId, { value: "cancel" }, WEB);
    expect(await again.done).toBeUndefined();
  });

  it("is refused while an activity runs, and while another question is open", async () => {
    const r = rig({ copy: "/copies/p1" });
    r.setBusy(true);
    expect(await r.actions.askResume()).toEqual({ status: "refused", reason: "busy" });
    r.setBusy(false);
    const first = await r.actions.askResume();
    expect(first.status).toBe("awaiting-consent");
    expect(await r.actions.askResume()).toEqual({ status: "refused", reason: "busy" });
  });
});

describe("confirm/sandbox-reset (§7.2 Empezar de cero)", () => {
  it("names the first 10 unapplied files, keeps the copy on Cancel (the default)", async () => {
    const r = rig({ copy: "/copies/p1", changes: 13 });
    const started = await r.actions.reset();
    if (started.status !== "started" || started.promptId === undefined) throw new Error("expected a card");
    const prompt = r.broker.pending()[0];
    expect(prompt?.kind).toBe("confirm/sandbox-reset");
    expect(prompt?.card.defaultValue).toBe("cancel");
    expect(prompt?.detail?.resetFiles).toHaveLength(RESET_PREVIEW);
    expect(prompt?.card.title.es).toContain("13");
    r.broker.answer(started.promptId, { value: "cancel" }, WEB);
    expect(await started.done).toBe("kept");
    expect(r.resets).toEqual([]);
  });

  it("yes leaves an open sandbox first, then deletes the copy", async () => {
    const r = rig({ open: "/copies/p1", changes: 2 });
    const started = await r.actions.reset();
    if (started.status !== "started" || started.promptId === undefined) throw new Error("expected a card");
    r.broker.answer(started.promptId, { value: "yes" }, WEB);
    expect(await started.done).toBe("reset");
    expect(r.exits()).toBe(1);
    expect(r.resets).toEqual(["/project"]);
    expect(r.infos.at(-1)?.text.es).toBe("Copia de trabajo del sandbox reiniciada.");
  });

  it("a copy with nothing unapplied is reset without asking; no copy is nothing to reset", async () => {
    const r = rig({ copy: "/copies/p1" });
    const started = await r.actions.reset();
    expect(started).toMatchObject({ status: "started" });
    expect(started.status === "started" && started.promptId).toBeFalsy();
    if (started.status === "started") expect(await started.done).toBe("reset");
    expect(r.broker.pending()).toEqual([]);
    expect(await rig().actions.reset()).toEqual({ status: "none" });
  });

  it("never deletes a copy another window holds (RF-5), and nothing while an activity runs", async () => {
    const held = rig({ copy: "/copies/p1", inUse: true });
    const started = await held.actions.reset();
    if (started.status === "started") expect(await started.done).toBe("in-use");
    expect(held.infos.at(-1)?.tone).toBe("error");

    const busy = rig({ copy: "/copies/p1", changes: 1 });
    const asked = await busy.actions.reset();
    if (asked.status !== "started" || asked.promptId === undefined) throw new Error("expected a card");
    busy.setBusy(true);
    busy.broker.answer(asked.promptId, { value: "yes" }, WEB);
    expect(await asked.done).toBe("not-left");
    expect(busy.resets).toEqual([]);
    expect(await busy.actions.reset()).toEqual({ status: "refused", reason: "busy" });
  });
});

it("preserves the copy when changes cannot be checked", async () => {
  const { actions, exits, resets } = rig({ copy: "/copy", diffFails: true });
  expect(await actions.reset()).toMatchObject({ status: "refused" });
  expect(await actions.askResume()).toMatchObject({ status: "refused" });
  expect(exits()).toBe(0);
  expect(resets).toHaveLength(0);
});
