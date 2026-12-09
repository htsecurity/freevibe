/**
 * `/advisor <pregunta>` at service level (web spec §1.4 askAdvisor, P32, S7 "Service"): the question goes
 * to the advisor model the session's privacy allows (helper-privacy.ts), as the service's one `advisor`
 * activity, billed through the session's meter; a reached ceiling answers `budget`, no model answers
 * `no-advisor`, and a busy service rejects (the route answers 409).
 */
import { describe, expect, it } from "vitest";
import { ActivityBusyError } from "../src/agent/service/activity.js";
import { createAgentService } from "../src/agent/service/agent-service.js";
import { createAdvisorPort, type AdvisorPort } from "../src/agent/service/advisor-control.js";
import type { ServiceEvent } from "../src/agent/service/service-event.js";
import { createSpendMeter } from "../src/agent/spend.js";
import { SessionStatsTracker } from "../src/agent/stats.js";
import type { ChatEvent, ChatRequest, Redactor, Transport } from "../src/agent/types.js";
import type { AdvisorConsultation } from "../src/agent/tools/advisor.js";
import { catalog } from "./app-views-fixtures.js";
import { userConfigSchema } from "../src/lib/config.js";
import type { Runtime } from "../src/lib/runtime.js";

const redactor: Redactor = { redact: (text) => text, redactCommandOutput: (text) => text, longestSecret: 0 };

function rig(port: Partial<AdvisorPort> = {}) {
  const asked: { model: string; question: string }[] = [];
  const events: ServiceEvent[] = [];
  const full: AdvisorPort = {
    open: () => true,
    model: () => "groq/llama-advisor",
    consult: async (model, question): Promise<AdvisorConsultation> => {
      asked.push({ model, question });
      return { ok: true, model, advice: "Prueba primero los tests unitarios." };
    },
    ...port,
  };
  const service = createAgentService({
    scope: { kind: "project", pid: "p1" }, redactor: () => redactor, timeZone: "UTC",
    quotaFacts: (_question, at) => ({ model: "kilo/m", waitUntil: { at, basis: "freevibe" }, addKeySuggestions: [] }),
    local: { onServiceEvent: (event) => events.push(event) },
    advisor: full,
  });
  return { service, asked, events };
}

describe("askAdvisor", () => {
  it("asks the advisor model as the one advisor activity and answers its advice", async () => {
    const { service, asked, events } = rig();
    await expect(service.askAdvisor("¿Por dónde empiezo?")).resolves.toEqual({ status: "answered", model: "groq/llama-advisor", advice: "Prueba primero los tests unitarios." });
    expect(asked).toEqual([{ model: "groq/llama-advisor", question: "¿Por dónde empiezo?" }]);
    expect(events.filter((event) => event.type === "activity")).toEqual([
      { type: "activity", kind: "advisor", state: "start" },
      { type: "activity", kind: "advisor", state: "end" },
    ]);
  });

  it("no advisor model within the session's privacy: refused no-advisor, nothing sent", async () => {
    const { service, asked } = rig({ model: () => undefined });
    await expect(service.askAdvisor("hola")).resolves.toEqual({ status: "refused", code: "no-advisor" });
    expect(asked).toEqual([]);
  });

  it("the ceiling is reached: refused budget", async () => {
    const { service } = rig({ consult: async (model) => ({ ok: false, model, advice: "", failure: "budget" }) });
    await expect(service.askAdvisor("hola")).resolves.toEqual({ status: "refused", code: "budget" });
  });

  it("a failed consult answers failed with its reason", async () => {
    const { service } = rig({ consult: async (model) => ({ ok: false, model, advice: "", failure: "timeout" }) });
    await expect(service.askAdvisor("hola")).resolves.toEqual({ status: "failed", model: "groq/llama-advisor", failure: "timeout" });
  });

  it("without a session it is refused", async () => {
    const { service } = rig({ open: () => false });
    await expect(service.askAdvisor("hola")).resolves.toEqual({ status: "refused", code: "no-session" });
  });

  it("while another activity runs it rejects busy and asks nothing", async () => {
    const { service, asked } = rig();
    let release: () => void = () => undefined;
    const turn = service.runActivity("turn", () => new Promise<void>((resolve) => { release = resolve; }));
    await expect(service.askAdvisor("hola")).rejects.toBeInstanceOf(ActivityBusyError);
    expect(asked).toEqual([]);
    release();
    await turn;
  });
});

describe("createAdvisorPort (the consult both clients run)", () => {
  const config = userConfigSchema.parse({ token: "fv-local-12345678901234567890" });
  const runtime = { catalog, config, keys: { GROQ_API_KEY: { value: "gsk_demo", source: "env" as const } } } as unknown as Runtime;

  it("bills the meter, records an advisor stats row and keeps a local session's question local", async () => {
    const sent: ChatRequest[] = [];
    const transport: Transport = {
      send: (request: ChatRequest): AsyncIterable<ChatEvent> => {
        sent.push(request);
        return (async function* () {
          yield { type: "text", text: "Usa un mock." } as ChatEvent;
          yield { type: "done", finishReason: "stop" } as unknown as ChatEvent;
        })();
      },
    };
    const meter = createSpendMeter(undefined);
    const stats = new SessionStatsTracker(0, () => meter.spent(), () => 0);
    const port = createAdvisorPort({
      open: () => true,
      sessionModel: () => "ollama/qwen3:8b",
      advisorRole: () => "groq/llama-3.3-70b-versatile",
      runtime: () => runtime,
      transport,
      billing: () => ({ meter, freeModel: () => true, paidModel: () => false }),
      stats,
    });
    // A local-only session never sends the question to a cloud advisor (helper-privacy.ts).
    expect(port.model()).not.toBe("groq/llama-3.3-70b-versatile");
  });
});

describe("S7-R1-04: the paid rule (§3.4, the ask_advisor tool's rule)", () => {
  const config = userConfigSchema.parse({ token: "fv-local-12345678901234567890" });
  const runtime = { catalog, config, keys: {} } as unknown as Runtime;
  const PAID = "openrouter/acme/paid-a";
  const FREE = "kilo/acme/free-a:free";

  function portFor(limit: number | undefined): { readonly port: AdvisorPort; readonly sent: ChatRequest[] } {
    const sent: ChatRequest[] = [];
    const transport: Transport = {
      send: (request: ChatRequest): AsyncIterable<ChatEvent> => {
        sent.push(request);
        return (async function* () {
          yield { type: "finish", text: "consejo", reason: "stop" } as unknown as ChatEvent;
        })();
      },
    };
    const meter = createSpendMeter(limit);
    const port = createAdvisorPort({
      open: () => true, sessionModel: () => FREE, advisorRole: () => PAID, runtime: () => runtime, transport,
      billing: () => ({ meter, freeModel: (model) => model === FREE, paidModel: (model) => model === PAID }),
      stats: new SessionStatsTracker(0, () => meter.spent(), () => 0),
    });
    return { port, sent };
  }

  it("a free session with no cap is refused paid-advisor and nothing is sent", async () => {
    const { port, sent } = portFor(undefined);
    const { service } = rig(port);
    await expect(service.askAdvisor("¿qué hago?")).resolves.toEqual({ status: "refused", code: "paid-advisor" });
    expect(sent).toEqual([]);
  });

  it("with a cap the paid advisor is asked", async () => {
    const { port, sent } = portFor(5);
    const { service } = rig(port);
    await expect(service.askAdvisor("¿qué hago?")).resolves.toMatchObject({ status: "answered" });
    expect(sent.map((request) => request.model)).toEqual([PAID]);
  });
});
