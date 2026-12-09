/**
 * S7-R1-11 (SC-24, web spec §8.3): the IA local list asks the real listener-owner check when its caller
 * passes none (the web plane's production services pass none), so an Ollama another user of this computer
 * runs reads "otherUser" (local.otherUser) instead of "not running", and nothing is sent to its port. The
 * check runs once per listing (its verdict is handed to listOllamaModels).
 */
import { describe, expect, it, vi } from "vitest";
import type * as LoopbackOwner from "../src/lib/loopback-owner.js";

const probes: string[] = [];
vi.mock("../src/lib/loopback-owner.js", async (importOriginal) => {
  const real = await importOriginal<typeof LoopbackOwner>();
  return { ...real, listenerOwner: async (host: string, port: number) => { probes.push(`${host}:${port}`); return "other" as const; } };
});

const { listLocalModels } = await import("../src/agent/service/local-models.js");

describe("listLocalModels without an owner check", () => {
  it("uses the listener-owner check: another user's Ollama is otherUser and is never fetched", async () => {
    let fetched = 0;
    const state = await listLocalModels({ fetchImpl: async () => { fetched += 1; return new Response("{}"); }, totalMemBytes: 16e9, catalogLocal: [] });
    expect(state).toEqual({ running: false, otherUser: true, models: [] });
    expect(fetched).toBe(0);
    expect(probes).toEqual(["127.0.0.1:11434"]);
  });

  it("asks the owner once per listing", async () => {
    const seen: string[] = [];
    const fetchImpl = async (): Promise<Response> => new Response(JSON.stringify({ models: [] }));
    await listLocalModels({ fetchImpl, owner: async (host, port) => { seen.push(`${host}:${port}`); return "me"; }, totalMemBytes: 16e9, catalogLocal: [] });
    expect(seen).toEqual(["127.0.0.1:11434"]);
  });
});
