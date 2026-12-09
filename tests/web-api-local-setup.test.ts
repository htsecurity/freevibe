/**
 * IA local "Descargar" over HTTP (web spec §8.3, S7-R2-03): `POST /models/local/setup` opens
 * `confirm/local-setup` with the size and the free disk; only "Sí" pulls, on 127.0.0.1:11434 alone, one pull
 * at a time, with `local-progress` hub frames. A fake Ollama (an injected fetch) answers everything: nothing
 * reaches the real port 11434 and nothing is downloaded.
 */
import { afterEach, describe, expect, it } from "vitest";
import type { FetchLike } from "../src/gateway/upstream.js";
import type { ListenerOwner } from "../src/lib/loopback-owner.js";
import type { PromptWire, WireFrame } from "../src/web/protocol.js";
import { jsonOf } from "./helpers/raw-http.js";
import { answerWhenReady, dataOf, errorOf } from "./helpers/s7-api.js";
import { apiRig, type ApiRig } from "./helpers/web-api.js";
import { until } from "./helpers/web-hub.js";

const PATH = "/app/api/models/local/setup";
/** In the bundled catalog: Qwen3.5 4B, about 4 GB. */
const MODEL = "qwen3.5:4b";
const GB = 1_000_000_000;

interface FakeCall { readonly url: string; readonly init: RequestInit }

interface FakeOllama {
  readonly fetchImpl: FetchLike;
  readonly calls: FakeCall[];
  /** Sends one NDJSON line of the running pull. */
  push(line: Record<string, unknown>): void;
  /** Ends the running pull's stream. */
  end(): void;
  pulls(): FakeCall[];
}

function fakeOllama(options: { readonly down?: boolean } = {}): FakeOllama {
  const calls: FakeCall[] = [];
  const encoder = new TextEncoder();
  let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
  const fetchImpl: FetchLike = async (url, init) => {
    calls.push({ url, init });
    if (options.down === true) throw new TypeError("fetch failed", { cause: new Error("connect ECONNREFUSED 127.0.0.1:11434") });
    const path = new URL(url).pathname;
    if (path === "/api/tags") return Response.json({ models: [{ name: "qwen3:8b", size: 5 * GB }] });
    if (path === "/api/show") return Response.json({ capabilities: ["completion", "tools"], model_info: {} });
    if (path === "/api/pull") {
      const body = new ReadableStream<Uint8Array>({ start: (c) => { controller = c; } });
      init.signal?.addEventListener("abort", () => controller?.error(new DOMException("aborted", "AbortError")));
      return new Response(body, { status: 200, headers: { "content-type": "application/x-ndjson" } });
    }
    return new Response("{}", { status: 404 });
  };
  return {
    fetchImpl, calls,
    push: (line) => controller?.enqueue(encoder.encode(`${JSON.stringify(line)}\n`)),
    end: () => controller?.close(),
    pulls: () => calls.filter((call) => call.url.endsWith("/api/pull")),
  };
}

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

interface RigWith { readonly made: ApiRig; readonly ollama: FakeOllama }

async function rig(options: { readonly owner?: ListenerOwner; readonly down?: boolean; readonly freeBytes?: number } = {}): Promise<RigWith> {
  const ollama = fakeOllama(options);
  const made = await apiRig({
    plane: {
      localModels: { fetchImpl: ollama.fetchImpl, owner: async () => options.owner ?? "me" },
      localDisk: async () => options.freeBytes ?? 50 * GB,
    },
  });
  cleanup.push(made.close);
  return { made, ollama };
}

interface Awaiting { readonly status: "awaiting-consent"; readonly promptId: string; readonly prompt: Pick<PromptWire, "kind" | "card"> }
interface PullWire { readonly model: string; readonly state: string; readonly pct: number; readonly phase: string; readonly reason?: { readonly es: string } }

async function ask(made: ApiRig, model = MODEL): Promise<Awaiting> {
  const response = await made.send("POST", PATH, { model });
  expect(response.status).toBe(200);
  return dataOf<Awaiting>(response);
}

async function pullState(made: ApiRig): Promise<PullWire | undefined> {
  return dataOf<{ pull?: PullWire }>(await made.get(PATH)).pull;
}

const progress = (frames: readonly WireFrame[]): Array<{ pct: number; phase: string }> =>
  frames.flatMap((frame) => (frame.e.type === "local-progress" ? [{ pct: Number(frame.e.pct), phase: String(frame.e.phase) }] : []));

describe("POST /models/local/setup: the confirm, then the pull", () => {
  it("opens confirm/local-setup with the size and the free disk, and pulls nothing before Sí", async () => {
    const { made, ollama } = await rig();
    const awaiting = await ask(made);
    expect(awaiting.prompt.kind).toBe("confirm/local-setup");
    expect(awaiting.prompt.card.title.es).toBe("¿Descargar Qwen3.5 4B (qwen3.5:4b)?");
    expect(awaiting.prompt.card.body.map((line) => line.es)).toContain("Descarga de unos 4 GB; quedan 50 GB libres en el disco.");
    expect(awaiting.prompt.card.defaultValue).toBe("cancel");
    expect(ollama.pulls()).toHaveLength(0);
    expect(await answerWhenReady(made, awaiting.promptId, "cancel")).toBe(200);
    expect(ollama.pulls()).toHaveLength(0);
    expect(await pullState(made)).toBeUndefined();
  });

  it("Sí answers at once and pulls on 127.0.0.1:11434 alone, redirects refused; progress frames climb to success", async () => {
    const { made, ollama } = await rig();
    const events = made.stream("/app/api/events");
    cleanup.push(async () => events.close());
    const awaiting = await ask(made);
    // The answer does not wait for the download: no line of it has been sent yet.
    expect(await answerWhenReady(made, awaiting.promptId, "yes")).toBe(200);
    await until(async () => (ollama.pulls().length > 0 ? true : undefined));
    const [call] = ollama.pulls();
    expect(call?.url).toBe("http://127.0.0.1:11434/api/pull");
    expect(call?.init.redirect).toBe("error");
    expect(JSON.parse(String(call?.init.body))).toEqual({ model: MODEL, stream: true });
    expect((await pullState(made))?.state).toBe("running");

    ollama.push({ status: "pulling manifest" });
    ollama.push({ status: "pulling aaa", digest: "sha256:aaa", total: 300, completed: 150 });
    ollama.push({ status: "pulling bbb", digest: "sha256:bbb", total: 100, completed: 0 });
    ollama.push({ status: "pulling aaa", digest: "sha256:aaa", total: 300, completed: 300 });
    ollama.push({ status: "pulling bbb", digest: "sha256:bbb", total: 100, completed: 100 });
    ollama.push({ status: "verifying sha256 digest" });
    ollama.push({ status: "success" });
    ollama.end();
    await events.next((frame) => frame.e.type === "local-progress" && frame.e.phase === "success");
    const seen = progress(events.frames);
    const percents = seen.map((item) => item.pct);
    expect(percents).toEqual([...percents].sort((a, b) => a - b));
    expect(seen.map((item) => item.phase)).toEqual(expect.arrayContaining(["starting", "pulling manifest", "downloading", "verifying sha256 digest", "success"]));
    expect(seen.at(-1)).toEqual({ pct: 100, phase: "success" });
    expect(await pullState(made)).toEqual({ model: MODEL, state: "done", pct: 100, phase: "success" });
  });

  it("an error line in the stream ends the pull as failed, in Ollama's words", async () => {
    const { made, ollama } = await rig();
    const events = made.stream("/app/api/events");
    cleanup.push(async () => events.close());
    expect(await answerWhenReady(made, (await ask(made)).promptId, "yes")).toBe(200);
    await until(async () => (ollama.pulls().length > 0 ? true : undefined));
    ollama.push({ error: "pull model manifest: file does not exist" });
    await events.next((frame) => frame.e.type === "local-progress" && frame.e.phase === "failed");
    const pull = await pullState(made);
    expect(pull?.state).toBe("failed");
    expect(pull?.reason?.es).toBe("Ollama no pudo descargarlo: pull model manifest: file does not exist");
  });

  it("one pull at a time: a second card replaces the first, and asking while one runs is 409", async () => {
    const { made, ollama } = await rig();
    const first = await ask(made);
    const second = await ask(made, "qwen3.5:9b");
    // The broker keeps one open card of a kind per scope: the first one is closed by the second.
    expect(await answerWhenReady(made, first.promptId, "yes")).toBe(409);
    expect(await answerWhenReady(made, second.promptId, "yes")).toBe(200);
    await until(async () => (ollama.pulls().length > 0 ? true : undefined));
    expect(ollama.pulls()).toHaveLength(1);
    expect((await pullState(made))?.model).toBe("qwen3.5:9b");
    const busy = await made.send("POST", PATH, { model: MODEL });
    expect(busy.status).toBe(409);
    expect(errorOf(busy).code).toBe("busy");
    expect(ollama.pulls()).toHaveLength(1);
  });

  it("GET /models/local lists the catalog models still to download (never an installed or cloud one) and the pull", async () => {
    const { made, ollama } = await rig();
    expect(await answerWhenReady(made, (await ask(made)).promptId, "yes")).toBe(200);
    await until(async () => (ollama.pulls().length > 0 ? true : undefined));
    const state = jsonOf(await made.get("/app/api/models/local")).data as { downloads: Array<{ id: string; fits: boolean; downloadGb?: number }>; pull?: PullWire };
    const ids = state.downloads.map((row) => row.id);
    expect(ids).toContain(MODEL);
    expect(ids).not.toContain("qwen3:8b");
    expect(ids.some((id) => /[:-]cloud$/u.test(id))).toBe(false);
    expect(state.downloads.find((row) => row.id === MODEL)?.downloadGb).toBe(4);
    expect(state.pull).toMatchObject({ model: MODEL, state: "running" });
  });

  it("closing the plane stops a running pull", async () => {
    const { made, ollama } = await rig();
    expect(await answerWhenReady(made, (await ask(made)).promptId, "yes")).toBe(200);
    await until(async () => (ollama.pulls().length > 0 ? true : undefined));
    const signal = ollama.pulls()[0]?.init.signal;
    expect(signal?.aborted).toBe(false);
    await made.close();
    expect(signal?.aborted).toBe(true);
  });
});

describe("POST /models/local/setup: refused before any card", () => {
  it("a model outside the catalog, or a cloud one, is 409 and nothing is pulled", async () => {
    const { made, ollama } = await rig();
    for (const model of ["mystery:7b", "gpt-oss:120b-cloud"]) {
      const response = await made.send("POST", PATH, { model });
      expect(response.status).toBe(409);
      expect(JSON.stringify(jsonOf(response))).toContain("no está en el catálogo");
    }
    expect(ollama.pulls()).toHaveLength(0);
  });

  it("another user's Ollama is 409 and is never asked (SC-24)", async () => {
    const { made, ollama } = await rig({ owner: "other" });
    const response = await made.send("POST", PATH, { model: MODEL });
    expect(response.status).toBe(409);
    expect(JSON.stringify(jsonOf(response))).toContain("pertenece a otro usuario");
    expect(ollama.calls).toHaveLength(0);
  });

  it("Ollama not running is 409 with Comprobar's words", async () => {
    const { made } = await rig({ down: true });
    const response = await made.send("POST", PATH, { model: MODEL });
    expect(response.status).toBe(409);
    expect(JSON.stringify(jsonOf(response))).toContain("Ollama no está en marcha. Ábrelo o instálalo y pulsa Comprobar.");
  });

  it("a download bigger than the free disk is 409 with both sizes", async () => {
    const { made, ollama } = await rig({ freeBytes: 3 * GB });
    const response = await made.send("POST", PATH, { model: MODEL });
    expect(response.status).toBe(409);
    expect(JSON.stringify(jsonOf(response))).toContain("la descarga ocupa unos 4 GB y quedan 3 GB libres en el disco");
    expect(ollama.pulls()).toHaveLength(0);
  });

  it("a malformed model name is 400", async () => {
    const { made } = await rig();
    expect((await made.send("POST", PATH, { model: "../etc" })).status).toBe(400);
    expect((await made.send("POST", PATH, { model: MODEL, extra: 1 })).status).toBe(400);
  });
});
