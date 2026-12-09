/**
 * S6-R2-03: a typed /continuar whose latest conversation another freevibe window holds says so in the
 * terminal's words (src/app/views/in-use.ts sessionInOtherProcess), instead of saying nothing.
 */
import { describe, expect, it } from "vitest";
import type { ResumeOutcome } from "../src/agent/service/session-lifecycle.js";
import type { ServiceEvent } from "../src/agent/service/service-event.js";
import { sessionInOtherProcess } from "../src/app/views/in-use.js";
import { getLang, setLang } from "../src/lib/lang.js";
import { runWebSlash, type SlashService } from "../src/web/project/slash-run.js";

const WEB = { id: "tab", kind: "web" } as const;

async function continueWith(outcome: ResumeOutcome): Promise<readonly ServiceEvent[]> {
  const events: ServiceEvent[] = [];
  const service = { publish: (event: ServiceEvent) => { events.push(event); } } as unknown as SlashService;
  await runWebSlash("/continuar", "", true, WEB, {
    chatOnly: false, service, turn: async () => undefined,
    newSession: async () => ({ status: "applied" }), continueLatest: async () => outcome,
  });
  return events;
}

describe("a typed /continuar refused (S6-R2-03)", () => {
  it("another freevibe window holds the conversation: the terminal's sentence", async () => {
    const events = await continueWith({ status: "refused", code: "other-process" });
    const initial = getLang();
    try {
      for (const lang of ["es", "en"] as const) {
        setLang(lang, false);
        expect(events).toEqual([{ type: "info", tone: "warn", text: expect.objectContaining({ [lang]: String(sessionInOtherProcess()) }) }]);
      }
    } finally {
      setLang(initial, false);
    }
  });

  it("busy keeps its own sentence", async () => {
    const events = await continueWith({ status: "refused", code: "busy" });
    expect(events).toEqual([{ type: "info", tone: "warn", text: expect.objectContaining({ es: "Espera a que termine la tarea en marcha, o detenla antes." }) }]);
  });
});
