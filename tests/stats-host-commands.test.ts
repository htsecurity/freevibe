/**
 * /estadisticas counts the commands that ran on the host, like the turn summary does (review R5): before,
 * only sandbox results carried `command`, so the panel said "0 cmd" after "✓ Hecho · 1 comando". A
 * command that was declined or never ran is not counted. Commands never spawn: a recording runner
 * answers them.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SessionStatsTracker } from "../src/agent/stats.js";
import { statsPanelLines } from "../src/app/views/stats-panel.js";
import { setLang } from "../src/lib/lang.js";
import { plain, viewContext } from "./app-views-fixtures.js";
import { hostSession, recordingHost, recordingRunner, scriptedTransport, textAnswer, toolAnswer } from "./helpers/agent-fixtures.js";
import { createTempProject } from "./helpers/temp-project.js";

beforeEach(() => setLang("es"));
afterEach(() => setLang("en"));

async function statsAfter(calls: readonly { readonly name: string; readonly args: object }[], allow: boolean): Promise<{ readonly tracker: SessionStatsTracker; readonly summaryCommands: number }> {
  const project = await createTempProject({ "package.json": JSON.stringify({ scripts: { test: "node a.js" } }), "a.js": "1\n" });
  try {
    const host = recordingHost({ permission: () => (allow ? { kind: "allow" } : { kind: "deny", note: "no" }) });
    const session = await hostSession(project.root, scriptedTransport([toolAnswer("alpha", calls), textAnswer("alpha", "done")]), host, { runner: recordingRunner(), mode: "ask" });
    await session.runTurn("go", new AbortController().signal);
    session.close();
    const tracker = new SessionStatsTracker(0);
    for (const event of host.events()) tracker.observeEvent(event);
    const end = host.events().find((event) => event.type === "turn-end");
    return { tracker, summaryCommands: end?.type === "turn-end" ? end.summary.commandsRun : -1 };
  } finally {
    await project.cleanup();
  }
}

const NPM_TEST = { name: "run_command", args: { command: "npm test" } };

describe("/estadisticas and host commands", () => {
  it("counts a command that ran on the host, as the turn summary does", async () => {
    const { tracker, summaryCommands } = await statsAfter([NPM_TEST, NPM_TEST], true);
    expect(summaryCommands).toBe(2);
    expect(tracker.snapshot({ now: 1_000, effort: "medium" }).commandsRun).toBe(2);
  });

  it("does not count a declined command", async () => {
    const { tracker, summaryCommands } = await statsAfter([NPM_TEST], false);
    expect(summaryCommands).toBe(0);
    expect(tracker.snapshot({ now: 1_000, effort: "medium" }).commandsRun).toBe(0);
  });

  it("names one file in the singular", () => {
    const tracker = new SessionStatsTracker(0);
    tracker.observeEvent({
      type: "tool-end", callId: "1", name: "edit_file", declined: false,
      result: { content: "ok", ok: true, summary: { es: "ok", en: "ok" }, diff: { path: "a.ts", added: 1, removed: 2, isNewFile: false, lines: [] } },
    });
    const es = plain(statsPanelLines(tracker.snapshot({ now: 1_000, effort: "medium" }), viewContext(120, "es"))).join("\n");
    expect(es).toContain("1 archivo (+1 −2)");
    setLang("en");
    const en = plain(statsPanelLines(tracker.snapshot({ now: 1_000, effort: "medium" }), viewContext(120, "en"))).join("\n");
    expect(en).toContain("1 file (+1 −2)");
  });
});
