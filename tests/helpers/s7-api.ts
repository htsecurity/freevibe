/**
 * Shared S7 HTTP test helpers: the live catalogue fixture (a free coder, a paid pro, a free Chinese
 * coder), the apiRig with it, and the small state, answer and turn helpers the S7 review tests use.
 */
import { expect } from "vitest";
import type { LiveModelInfo } from "../../src/providers/live-catalog.js";
import type { PromptWire } from "../../src/web/protocol.js";
import { chatJson } from "./fixtures.js";
import { jsonOf } from "./raw-http.js";
import { apiRig, type ApiRig } from "./web-api.js";
import { MODEL, scripted, until, type Reply } from "./web-hub.js";

export function liveModel(ref: string, over: Partial<LiveModelInfo> = {}): LiveModelInfo {
  const [providerId = "alpha", ...rest] = ref.split("/");
  const modelId = rest.join("/");
  return {
    ref, providerId, providerName: providerId.toUpperCase(), modelId, displayName: modelId, inputPer1M: 1.5, outputPer1M: 6, isFree: false, contextLength: 128_000,
    supportsTools: true, isChinese: false, quality: 0.5, speed: 0.5, keyState: "key", vendor: "acme", createdMs: Date.now(), general: 40, coding: 40, confidence: 1,
    capabilitySource: "measured", isNew: false, expiresSoon: false, superseded: false, eligible: true, reasoning: false, ...over,
  };
}

export const FREE = liveModel(MODEL, { isFree: true, inputPer1M: 0, outputPer1M: 0, general: 20, coding: 20 });
export const PAID = liveModel("alpha/alpha-pro", { general: 80, coding: 80, inputPer1M: 0.5, outputPer1M: 2 });
export const CHINESE = liveModel("beta/beta-coder", { isFree: true, inputPer1M: 0, outputPer1M: 0, isChinese: true });
export const LIVE = [FREE, PAID, CHINESE];

/** One write_file call, then "Listo.": the turn asks one file permission. */
export const WRITE_TURN = (): Reply => scripted([{ name: "write_file", args: { path: "hola.txt", content: "hola\n" } }], "Listo.");
/** The roles a whole write turn leaves in the history, then the next user message. */
export const WHOLE_HISTORY = ["system", "user", "assistant", "tool", "assistant", "user"];

export interface Awaiting { readonly status: "awaiting-consent"; readonly promptId: string; readonly prompt: PromptWire }
export interface StateWire { readonly pending: PromptWire[]; readonly turn?: { readonly active: boolean }; readonly snapshot?: { readonly model: string } }

export const dataOf = <T>(response: { text: string }): T => jsonOf(response as never).data as T;
export const errorOf = (response: { text: string }): { code?: string } => (jsonOf(response as never) as { error?: { code?: string } }).error ?? {};
export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export async function s7Rig(cleanup: Array<() => Promise<void>>, reply: Reply = scripted([]), live: readonly LiveModelInfo[] = LIVE): Promise<ApiRig> {
  const made = await apiRig({ reply, hub: { discover: async () => live } });
  cleanup.push(made.close);
  return made;
}

export const stateOf = async (made: ApiRig, pid: string): Promise<StateWire> => dataOf<StateWire>(await made.get(`/app/api/projects/${pid}/state`));

export async function filePermission(made: ApiRig, pid: string): Promise<PromptWire> {
  return until(async () => (await stateOf(made, pid)).pending.find((item) => item.kind === "permission/file"), 15_000);
}

/** Answers once the card's keyGuardMs has passed (425 too-early before it). */
export async function answerWhenReady(made: ApiRig, promptId: string, value: string): Promise<number> {
  return until(async () => {
    const status = (await made.send("POST", `/app/api/prompts/${promptId}/answer`, { value })).status;
    return status === 425 ? undefined : status;
  });
}

export async function turnEnded(made: ApiRig, pid: string): Promise<void> {
  await until(async () => ((await stateOf(made, pid)).turn?.active === true ? undefined : true), 15_000);
}

/** The roles of the next upstream request after one more input: what the session's history holds. */
export async function nextRequestRoles(made: ApiRig, pid: string): Promise<string[]> {
  const before = made.agent.requests.length;
  made.setReply(() => chatJson("segunda"));
  // The previous input may hold its slot a moment after the turn's end: 202 started or queued.
  await until(async () => ((await made.send("POST", `/app/api/projects/${pid}/input`, { text: "y ahora?", clientMsgId: `m-${Date.now()}` })).status === 202 ? true : undefined));
  await until(async () => (made.agent.requests.length > before ? true : undefined));
  const body = made.agent.requests.at(-1)?.body as { messages: { role: string }[] };
  return body.messages.map((message) => message.role);
}

/** Switches the project to PAID with its consent ("activate"). */
export async function switchToPaid(made: ApiRig, pid: string): Promise<void> {
  const consent = dataOf<Awaiting>(await made.send("PUT", `/app/api/projects/${pid}/model`, { ref: PAID.ref, pin: true }));
  expect(await answerWhenReady(made, consent.promptId, "activate")).toBe(200);
  await until(async () => ((await stateOf(made, pid)).snapshot?.model === PAID.ref ? true : undefined));
}
