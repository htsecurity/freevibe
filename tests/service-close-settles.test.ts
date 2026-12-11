/**
 * 0.5.2 item 5: close() waits (bounded) for the aborted activity to end, so what the turn still records after
 * the abort lands before the project releases its session writer (live-project.ts shutdown: service.close(),
 * then the session's flush and release). Before, the late record re-took the session lock after the release
 * and nothing ever freed it (the e2e rigs left such locks in the developer's ~/.freevibe).
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createAgentService } from "../src/agent/service/agent-service.js";
import { createSessionStore } from "../src/agent/session-store.js";
import type { Redactor } from "../src/agent/types.js";
import { createTempProject, type TempProject } from "./helpers/temp-project.js";

const redactor: Redactor = { redact: (text) => text, redactCommandOutput: (text) => text, longestSecret: 0 };
/** Longer than close() takes on its own, so the late record certainly comes after an unwaited close. */
const LATE_RECORD_MS = 150;

let project: TempProject;
beforeEach(async () => { project = await createTempProject({ "a.txt": "a\n" }); });
afterEach(async () => { await project.cleanup(); });

it("a turn's record written after the abort lands before the writer is released, and no lock is left", async () => {
  const writer = createSessionStore({ redactor: { redact: (text: string) => text } }).start(project.root);
  const service = createAgentService({
    scope: { kind: "project", pid: "p1" }, redactor: () => redactor, timeZone: "UTC",
    quotaFacts: (_question, at) => ({ model: "m", waitUntil: { at, basis: "freevibe" }, addKeySuggestions: [] }),
    local: { onPrompt: () => undefined },
    sessions: {
      root: project.root, chatOnly: false,
      open: async () => undefined,
      current: () => ({ id: writer.id, history: [] }),
      store: () => ({ resume: async () => ({ ok: false, reason: "not-found" }), list: async () => [] }),
      restart: async () => undefined,
    },
  });
  await writer.append({ role: "user", text: "hola" });
  const turn = service.runActivity("turn", (signal) => new Promise<void>((resolve) => {
    // Like a tool that finishes after Parar: the abort is seen, the result is still recorded a moment later.
    signal.addEventListener("abort", () => { setTimeout(() => { void writer.append({ role: "user", text: "tarde" }).catch(() => undefined).then(() => resolve()); }, LATE_RECORD_MS); });
  }));
  await service.close();
  await writer.release();
  await turn.catch(() => undefined);
  await new Promise((resolve) => setTimeout(resolve, LATE_RECORD_MS));
  const locks = join(project.home, "locks", "sessions");
  expect(existsSync(locks) ? readdirSync(locks) : []).toEqual([]);
  const file = join(project.home, "sessions", `${writer.id}.jsonl`);
  expect(readFileSync(file, "utf8")).toContain("tarde");
});
