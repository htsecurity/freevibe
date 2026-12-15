import { inlinePhotos } from "../direct/input-images.js";
import type { ImageType } from "../direct/image-format.js";
import { anthropicModelShape, type AnthropicModelShape } from "./anthropic-models.js";
import { clampEffort } from "./effort.js";
import type { Target } from "./targets.js";
import { inToolLoop } from "./tool-loop.js";

const ANTHROPIC_VERSION = "2023-06-01";
const DEFAULT_MAX_TOKENS = 8_192;

interface OpenAiToolCall {
  readonly id?: unknown;
  readonly function?: { readonly name?: unknown; readonly arguments?: unknown };
}

interface OpenAiMessage {
  readonly role?: unknown;
  readonly content?: unknown;
  readonly tool_calls?: readonly OpenAiToolCall[];
  readonly tool_call_id?: unknown;
}

interface OpenAiToolDef {
  readonly type?: unknown;
  readonly function?: {
    readonly name?: unknown;
    readonly description?: unknown;
    readonly parameters?: unknown;
  };
}

const EPHEMERAL = { type: "ephemeral" } as const;

interface CacheMark {
  readonly cache_control?: typeof EPHEMERAL;
}

type AnthropicBlock = CacheMark & (
  | { readonly type: "image"; readonly source: { readonly type: "base64"; readonly media_type: ImageType; readonly data: string } }
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "tool_use"; readonly id: string; readonly name: string; readonly input: Record<string, unknown> }
  | { readonly type: "tool_result"; readonly tool_use_id: string; readonly content: string }
);

interface AnthropicMessage {
  readonly role: "user" | "assistant";
  readonly content: string | AnthropicBlock[];
}

function parseJsonObject(raw: unknown): Record<string, unknown> {
  if (typeof raw === "object" && raw !== null && !Array.isArray(raw)) return raw as Record<string, unknown>;
  if (typeof raw !== "string" || raw.trim() === "") return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => (typeof part === "object" && part !== null && "text" in part && typeof (part as { text?: unknown }).text === "string" ? (part as { text: string }).text : ""))
    .join("");
}

function userBlocks(content: unknown): AnthropicBlock[] {
  if (Array.isArray(content)) {
    const photos = inlinePhotos(content);
    if (photos.length > 0) {
      const blocks: AnthropicBlock[] = [];
      let index = 0;
      for (const part of content as unknown[]) {
        if (part && typeof part === "object" && "type" in part && part.type === "image_url") {
          const image = photos[index++];
          if (!image) throw new Error("Missing image");
          blocks.push({ type: "image", source: { type: "base64", media_type: image.mime, data: image.data } });
        } else {
          const text = textOf([part]);
          if (text.trim()) blocks.push({ type: "text", text });
        }
      }
      return blocks;
    }
  }
  return [{ type: "text", text: textOf(content) || " " }];
}

function pushMessage(out: AnthropicMessage[], role: "user" | "assistant", blocks: AnthropicBlock[]): void {
  if (blocks.length === 0) return;
  const last = out.at(-1);
  if (last && last.role === role) {
    const prevBlocks: AnthropicBlock[] = typeof last.content === "string" ? [{ type: "text", text: last.content }] : last.content;
    out[out.length - 1] = { role, content: [...prevBlocks, ...blocks] };
  } else {
    out.push({ role, content: blocks });
  }
}

type AnthropicToolChoice = { readonly type: "auto" } | { readonly type: "none" } | { readonly type: "any" } | { readonly type: "tool"; readonly name: string };

function translateToolChoice(choice: unknown): AnthropicToolChoice | undefined {
  if (choice === "auto") return { type: "auto" };
  if (choice === "none") return { type: "none" };
  if (choice === "required") return { type: "any" };
  if (typeof choice === "object" && choice !== null && "function" in choice) {
    const name = (choice as { function?: { name?: unknown } }).function?.name;
    if (typeof name === "string" && name) return { type: "tool", name };
  }
  return undefined;
}

/** A forced choice (`any` / `tool`) becomes `auto` where the model or extended thinking rejects it. */
function allowedToolChoice(choice: AnthropicToolChoice | undefined, shape: AnthropicModelShape, thinkingOn: boolean): AnthropicToolChoice | undefined {
  const forced = choice?.type === "any" || choice?.type === "tool";
  return forced && (!shape.forcedToolChoice || thinkingOn) ? { type: "auto" } : choice;
}

/** Thinking budgets for models that still take budget_tokens; adaptive models get the same output headroom. */
const THINKING_BUDGET: Readonly<Record<string, number>> = { high: 5_000, max: 12_000 };
const THINKING_HEADROOM = 4_096;

interface ThinkingFields {
  readonly fields: Record<string, unknown>;
  /** Extra room max_tokens needs for the thinking. */
  readonly minMaxTokens: number;
  readonly thinkingOn: boolean;
}

/**
 * freevibe's effort as this model takes it. Adaptive models: high and max turn adaptive thinking on with that
 * effort (clamped to the model's levels), low and medium set the effort alone (the agent sends its medium
 * default explicitly, R5-5), none (a client that sends no effort) leaves the model's own default. Budget models keep budget_tokens at high and max. Never xhigh:
 * freevibe has no such level, and clampEffort never picks a level above the one asked for.
 */
function thinkingFields(shape: AnthropicModelShape, effort: string | undefined): ThinkingFields {
  const budget = effort === undefined ? undefined : THINKING_BUDGET[effort];
  const off: ThinkingFields = { fields: {}, minMaxTokens: 0, thinkingOn: false };
  if (effort === undefined || shape.thinking === "none") return off;
  if (shape.thinking === "budget") {
    return budget === undefined ? off : { fields: { thinking: { type: "enabled", budget_tokens: budget } }, minMaxTokens: budget + THINKING_HEADROOM, thinkingOn: true };
  }
  const level = clampEffort(effort, shape.efforts);
  const output = level === undefined ? {} : { output_config: { effort: level } };
  if (budget === undefined) return { fields: output, minMaxTokens: 0, thinkingOn: false };
  return { fields: { thinking: { type: "adaptive" }, ...output }, minMaxTokens: budget + THINKING_HEADROOM, thinkingOn: true };
}

/** Without prefill support or with thinking on, a trailing assistant message (the client's prefill) is left out. */
function withoutPrefill(messages: readonly AnthropicMessage[], shape: AnthropicModelShape, thinkingOn: boolean): readonly AnthropicMessage[] {
  if ((shape.prefill && !thinkingOn) || messages.at(-1)?.role !== "assistant") return messages;
  const kept = messages.slice(0, -1);
  return kept.length > 0 ? kept : [{ role: "user", content: [{ type: "text", text: "Hello" }] }];
}

export function anthropicMessagesUrl(baseUrl: string): string {
  return `${baseUrl.replace(/\/+$/, "")}/messages`;
}

export function anthropicHeaders(target: Target, stream: boolean): Record<string, string> {
  return {
    ...target.provider.headers,
    "content-type": "application/json",
    "anthropic-version": ANTHROPIC_VERSION,
    accept: stream ? "text/event-stream" : "application/json",
    ...(target.apiKey ? { "x-api-key": target.apiKey } : {}),
  };
}

/**
 * The rolling cache breakpoint: the last block of the last message, so the next request (this prompt
 * plus the answer and tool results) reads the whole conversation from the cache. With the system and
 * tools marks that is 3 of Anthropic's 4. A whitespace-only text block (the empty-message filler) is
 * not marked.
 */
function withRollingBreakpoint(messages: readonly AnthropicMessage[]): readonly AnthropicMessage[] {
  const last = messages.at(-1);
  if (last === undefined || typeof last.content === "string") return messages;
  const block = last.content.at(-1);
  if (block === undefined || (block.type === "text" && block.text.trim() === "")) return messages;
  const marked: AnthropicBlock = { ...block, cache_control: EPHEMERAL };
  return [...messages.slice(0, -1), { ...last, content: [...last.content.slice(0, -1), marked] }];
}

/**
 * The OpenAI-shaped `body` as an Anthropic Messages request for `model`, shaped to what the model accepts
 * (anthropic-models.ts: `capabilities` from the Models API when known, else the id rule).
 */
export function toAnthropicBody(body: Readonly<Record<string, unknown>>, model: string, capabilities?: unknown): Record<string, unknown> {
  const rawMessages = Array.isArray(body.messages) ? (body.messages as readonly OpenAiMessage[]) : [];
  const systemParts: string[] = [];
  const messages: AnthropicMessage[] = [];

  for (const msg of rawMessages) {
    const role = msg.role;
    if (role === "system") {
      const s = textOf(msg.content);
      if (s) systemParts.push(s);
    } else if (role === "user") {
      pushMessage(messages, "user", userBlocks(msg.content));
    } else if (role === "assistant") {
      const blocks: AnthropicBlock[] = [];
      const text = textOf(msg.content);
      if (text) blocks.push({ type: "text", text });
      if (Array.isArray(msg.tool_calls)) {
        for (const call of msg.tool_calls) {
          const id = typeof call.id === "string" && call.id ? call.id : `call_${blocks.length}`;
          const name = typeof call.function?.name === "string" ? call.function.name : "";
          if (name) blocks.push({ type: "tool_use", id, name, input: parseJsonObject(call.function?.arguments) });
        }
      }
      if (blocks.length > 0) pushMessage(messages, "assistant", blocks);
    } else if (role === "tool") {
      const id = typeof msg.tool_call_id === "string" && msg.tool_call_id ? msg.tool_call_id : "call_0";
      pushMessage(messages, "user", [{ type: "tool_result", tool_use_id: id, content: textOf(msg.content) || "(empty)" }]);
    }
  }

  if (messages.length === 0) messages.push({ role: "user", content: [{ type: "text", text: "Hello" }] });

  const tools = Array.isArray(body.tools)
    ? (body.tools as readonly OpenAiToolDef[]).flatMap((tool) => {
        if (tool.type !== "function" || typeof tool.function?.name !== "string") return [];
        return [{
          name: tool.function.name,
          description: typeof tool.function.description === "string" ? tool.function.description : "",
          input_schema: parseJsonObject(tool.function.parameters),
        }];
      })
    : undefined;

  const maxTokens = typeof body.max_tokens === "number" && body.max_tokens > 0 ? Math.floor(body.max_tokens) : DEFAULT_MAX_TOKENS;
  const shape = anthropicModelShape(model, capabilities);
  const effort = typeof body.freevibe_effort === "string" ? body.freevibe_effort : undefined;
  // R5-4: budget thinking mid tool loop needs the signed thinking blocks back, which this adapter never sends.
  const thinking = thinkingFields(shape, shape.thinking === "budget" && inToolLoop(body.messages) ? undefined : effort);
  const toolChoice = allowedToolChoice(translateToolChoice(body.tool_choice), shape, thinking.thinkingOn);
  const effectiveMax = Math.max(maxTokens, thinking.minMaxTokens);
  // Prompt caching: mark the system prompt and the tool block as reusable prefixes. Anthropic then
  // bills cached input at ~10 % and the agent sees cache_read_input_tokens in usage.
  const cachedTools = tools && tools.length > 0
    ? tools.map((tool, index) => (index === tools.length - 1 ? { ...tool, cache_control: EPHEMERAL } : tool))
    : undefined;

  return {
    model,
    max_tokens: effectiveMax,
    messages: withRollingBreakpoint(withoutPrefill(messages, shape, thinking.thinkingOn)),
    ...(systemParts.length > 0
      ? { system: [{ type: "text", text: systemParts.join("\n\n"), cache_control: EPHEMERAL }] }
      : {}),
    ...(cachedTools && cachedTools.length > 0 ? { tools: cachedTools } : {}),
    ...(toolChoice !== undefined && tools && tools.length > 0 ? { tool_choice: toolChoice } : {}),
    ...thinking.fields,
    ...(typeof body.temperature === "number" && shape.sampling && !thinking.thinkingOn ? { temperature: body.temperature } : {}),
    stream: body.stream === true,
  };
}

function mapStopReason(reason: unknown): string {
  switch (reason) {
    case "tool_use": return "tool_calls";
    case "max_tokens": return "length";
    case "end_turn":
    case "stop_sequence":
    default: return "stop";
  }
}

/** Anthropic's usage counts. `input` is only the uncached remainder of the prompt. */
interface AnthropicUsage {
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
}

const NO_USAGE: AnthropicUsage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

const countOr = (value: unknown, fallback: number): number => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : fallback);

/** `raw` (an Anthropic `usage` object) over `base`: a field it lacks keeps its value in `base`. */
function readAnthropicUsage(raw: unknown, base: AnthropicUsage): AnthropicUsage {
  const usage = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
  return {
    input: countOr(usage.input_tokens, base.input),
    output: countOr(usage.output_tokens, base.output),
    cacheRead: countOr(usage.cache_read_input_tokens, base.cacheRead),
    cacheWrite: countOr(usage.cache_creation_input_tokens, base.cacheWrite),
  };
}

/**
 * Anthropic usage in the OpenAI (and OpenRouter) shape: prompt_tokens is the whole prompt (uncached input
 * + cache reads + cache writes), reads in `cached_tokens`, writes in `cache_write_tokens`. Reporting only
 * `input_tokens` made a cached session look ~11x cheaper than its bill.
 */
function openAiUsage(usage: AnthropicUsage): Record<string, unknown> {
  const prompt = usage.input + usage.cacheRead + usage.cacheWrite;
  const details = {
    ...(usage.cacheRead > 0 ? { cached_tokens: usage.cacheRead } : {}),
    ...(usage.cacheWrite > 0 ? { cache_write_tokens: usage.cacheWrite } : {}),
  };
  return {
    prompt_tokens: prompt,
    completion_tokens: usage.output,
    total_tokens: prompt + usage.output,
    ...(Object.keys(details).length > 0 ? { prompt_tokens_details: details } : {}),
  };
}

function toOpenAiCompletion(raw: Record<string, unknown>, model: string): Record<string, unknown> {
  const blocks = Array.isArray(raw.content) ? (raw.content as Array<Record<string, unknown>>) : [];
  const text = blocks.filter((b) => b.type === "text" && typeof b.text === "string").map((b) => String(b.text)).join("");
  const toolCalls = blocks
    .filter((b) => b.type === "tool_use" && typeof b.name === "string")
    .map((b, idx) => ({
      id: typeof b.id === "string" ? b.id : `call_${idx}`,
      type: "function",
      function: {
        name: String(b.name),
        arguments: JSON.stringify(b.input ?? {}),
      },
    }));
  const usage = readAnthropicUsage(raw.usage, NO_USAGE);

  return {
    id: typeof raw.id === "string" ? raw.id : "chatcmpl-anthropic",
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model: typeof raw.model === "string" ? raw.model : model,
    choices: [{
      index: 0,
      message: {
        role: "assistant",
        content: text || (toolCalls.length > 0 ? null : ""),
        ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
      },
      finish_reason: mapStopReason(raw.stop_reason),
    }],
    usage: openAiUsage(usage),
  };
}

function adaptAnthropicSse(response: Response, model: string): Response {
  const source = response.body;
  if (!source) return response;
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  let buffer = "";
  let messageId = "chatcmpl-anthropic";
  let resolvedModel = model;
  let toolIndex = -1;
  const blockToTool = new Map<number, number>();
  let usage = NO_USAGE;
  let sentRole = false;

  const chunkJson = (delta: Record<string, unknown>, finishReason: string | null, includeUsage = false): string => {
    const payload: Record<string, unknown> = {
      id: messageId,
      object: "chat.completion.chunk",
      created: Math.floor(Date.now() / 1000),
      model: resolvedModel,
      choices: [{ index: 0, delta, finish_reason: finishReason }],
      ...(includeUsage ? { usage: openAiUsage(usage) } : {}),
    };
    return `data: ${JSON.stringify(payload)}\n\n`;
  };

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const reader = source.getReader();
      const emitLine = (eventName: string, dataStr: string): void => {
        if (!dataStr) return;
        let data: Record<string, unknown>;
        try {
          data = JSON.parse(dataStr) as Record<string, unknown>;
        } catch {
          return;
        }
        const type = typeof data.type === "string" ? data.type : eventName;
        if (type === "message_start") {
          const msg = (data.message ?? {}) as Record<string, unknown>;
          if (typeof msg.id === "string") messageId = msg.id;
          if (typeof msg.model === "string") resolvedModel = msg.model;
          usage = readAnthropicUsage(msg.usage, usage);
          if (!sentRole) {
            sentRole = true;
            controller.enqueue(encoder.encode(chunkJson({ role: "assistant" }, null)));
          }
        } else if (type === "content_block_start") {
          const idx = typeof data.index === "number" ? data.index : 0;
          const block = (data.content_block ?? {}) as Record<string, unknown>;
          if (block.type === "tool_use" && typeof block.name === "string") {
            toolIndex += 1;
            blockToTool.set(idx, toolIndex);
            const id = typeof block.id === "string" ? block.id : `call_${toolIndex}`;
            controller.enqueue(encoder.encode(chunkJson({
              tool_calls: [{ index: toolIndex, id, type: "function", function: { name: block.name, arguments: "" } }],
            }, null)));
          }
        } else if (type === "content_block_delta") {
          const idx = typeof data.index === "number" ? data.index : 0;
          const delta = (data.delta ?? {}) as Record<string, unknown>;
          if (delta.type === "text_delta" && typeof delta.text === "string") {
            controller.enqueue(encoder.encode(chunkJson({ content: delta.text }, null)));
          } else if (delta.type === "thinking_delta" && typeof delta.thinking === "string") {
            // Extended thinking: forwarded as OpenAI-style reasoning, so the agent sees (and bills) it and the
            // idle watchdog hears the model while it thinks. Signatures and pings carry no generated text.
            controller.enqueue(encoder.encode(chunkJson({ reasoning: delta.thinking }, null)));
          } else if (delta.type === "input_json_delta" && typeof delta.partial_json === "string") {
            const tIdx = blockToTool.get(idx) ?? 0;
            controller.enqueue(encoder.encode(chunkJson({
              tool_calls: [{ index: tIdx, function: { arguments: delta.partial_json } }],
            }, null)));
          }
        } else if (type === "message_delta") {
          const delta = (data.delta ?? {}) as Record<string, unknown>;
          // Its usage is cumulative: output, and on newer API versions the input and cache counts again.
          usage = readAnthropicUsage(data.usage, usage);
          controller.enqueue(encoder.encode(chunkJson({}, mapStopReason(delta.stop_reason), true)));
        } else if (type === "message_stop") {
          controller.enqueue(encoder.encode("data: [DONE]\n\n"));
        } else if (type === "error") {
          const err = (data.error ?? {}) as Record<string, unknown>;
          const message = typeof err.message === "string" ? err.message : JSON.stringify(data);
          controller.enqueue(encoder.encode(`event: error\ndata: ${JSON.stringify({ error: { message } })}\n\n`));
        }
      };

      const processBuffer = (): void => {
        for (;;) {
          const sep = buffer.indexOf("\n\n");
          if (sep === -1) break;
          const frame = buffer.slice(0, sep);
          buffer = buffer.slice(sep + 2);
          let eventName = "";
          const dataLines: string[] = [];
          for (const line of frame.split(/\r?\n/)) {
            if (line.startsWith("event:")) eventName = line.slice(6).trim();
            else if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart());
          }
          if (dataLines.length > 0) emitLine(eventName, dataLines.join("\n"));
        }
      };

      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          processBuffer();
        }
        buffer += decoder.decode();
        if (buffer.trim()) {
          buffer += "\n\n";
          processBuffer();
        }
        controller.close();
      } catch (err) {
        controller.error(err);
      }
    },
    cancel() {
      return source.cancel();
    },
  });

  const headers = new Headers(response.headers);
  headers.set("content-type", "text/event-stream; charset=utf-8");
  headers.delete("content-length");
  return new Response(stream, { status: response.status, headers });
}

export async function adaptAnthropicResponse(response: Response, model: string, stream: boolean): Promise<Response> {
  if (!response.ok) return response;
  if (stream) return adaptAnthropicSse(response, model);
  const text = await response.text();
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    if ("error" in parsed && parsed.type === "error") return new Response(text, { status: response.status, headers: response.headers });
    const converted = JSON.stringify(toOpenAiCompletion(parsed, model));
    const headers = new Headers(response.headers);
    headers.set("content-type", "application/json; charset=utf-8");
    headers.delete("content-length");
    return new Response(converted, { status: 200, headers });
  } catch {
    return new Response(text, { status: response.status, headers: response.headers });
  }
}
