import { z } from "zod";

/**
 * Tools in the OpenAI Responses API come in more shapes than chat completions knows:
 *  - `function` tools map one to one;
 *  - `custom` (freeform) tools, e.g. Codex's apply_patch, take raw text: the model sees a
 *    function with a single string parameter `input`, and its call goes back as a
 *    `custom_tool_call` item;
 *  - `namespace` tools group functions (Codex's multi_agent_v1): the model sees
 *    `<namespace>__<name>`, and the call goes back as `function_call` with `name` + `namespace`.
 * Anything else (web_search, file_search, computer use, ...) cannot run through a chat
 * provider and is dropped with a note.
 */

export const NAMESPACE_SEPARATOR = "__";
const GRAMMAR_DESCRIPTION_LIMIT = 6_000;

/** How a chat tool name maps back to the Responses item the client expects. */
export interface ToolBinding {
  kind: "function" | "custom";
  name: string;
  namespace?: string;
}

export type ToolBindings = ReadonlyMap<string, ToolBinding>;

export interface ChatTool {
  type: "function";
  function: { name: string; description?: string; parameters: Record<string, unknown>; strict?: boolean };
}

export interface ToolTranslation {
  tools: ChatTool[];
  bindings: ToolBindings;
  notes: string[];
}

const functionToolSchema = z.looseObject({
  type: z.literal("function"),
  name: z.string().min(1),
  description: z.string().nullish(),
  parameters: z.record(z.string(), z.unknown()).nullish(),
  strict: z.boolean().nullish(),
});

const customToolSchema = z.looseObject({
  type: z.literal("custom"),
  name: z.string().min(1),
  description: z.string().nullish(),
  format: z.looseObject({ type: z.string().optional(), syntax: z.string().optional(), definition: z.string().optional() }).nullish(),
});

const namespaceToolSchema = z.looseObject({
  type: z.literal("namespace"),
  name: z.string().min(1),
  tools: z.array(z.unknown()),
});

const EMPTY_PARAMETERS: Record<string, unknown> = { type: "object", properties: {} };

function functionTool(tool: z.infer<typeof functionToolSchema>, chatName: string): ChatTool {
  return {
    type: "function",
    function: {
      name: chatName,
      ...(tool.description ? { description: tool.description } : {}),
      parameters: tool.parameters ?? EMPTY_PARAMETERS,
      // strict:false is the default everywhere; sending it trips some providers.
      ...(tool.strict === true ? { strict: true } : {}),
    },
  };
}

function customTool(tool: z.infer<typeof customToolSchema>, chatName: string): ChatTool {
  const definition = tool.format?.definition;
  const grammar = definition
    ? `\n\nThe "input" text must follow this ${tool.format?.syntax ?? ""} grammar:\n${definition.slice(0, GRAMMAR_DESCRIPTION_LIMIT)}`
    : "";
  return {
    type: "function",
    function: {
      name: chatName,
      description: `${tool.description ?? ""}${grammar}`.trim() || `Freeform tool ${tool.name}.`,
      parameters: {
        type: "object",
        properties: { input: { type: "string", description: "The raw input for this tool, exactly as its format requires." } },
        required: ["input"],
        additionalProperties: false,
      },
    },
  };
}

interface Collected {
  tools: ChatTool[];
  bindings: Map<string, ToolBinding>;
  notes: string[];
}

function addTool(raw: unknown, namespace: string | undefined, into: Collected): void {
  const prefix = namespace ? `${namespace}${NAMESPACE_SEPARATOR}` : "";
  const asFunction = functionToolSchema.safeParse(raw);
  if (asFunction.success) {
    const chatName = `${prefix}${asFunction.data.name}`;
    into.tools.push(functionTool(asFunction.data, chatName));
    into.bindings.set(chatName, { kind: "function", name: asFunction.data.name, ...(namespace ? { namespace } : {}) });
    return;
  }
  const asCustom = customToolSchema.safeParse(raw);
  if (asCustom.success) {
    const chatName = `${prefix}${asCustom.data.name}`;
    into.tools.push(customTool(asCustom.data, chatName));
    into.bindings.set(chatName, { kind: "custom", name: asCustom.data.name, ...(namespace ? { namespace } : {}) });
    return;
  }
  const asNamespace = namespaceToolSchema.safeParse(raw);
  if (asNamespace.success && !namespace) {
    for (const inner of asNamespace.data.tools) addTool(inner, asNamespace.data.name, into);
    return;
  }
  const type = typeof raw === "object" && raw !== null && "type" in raw ? String((raw as { type: unknown }).type) : "unknown";
  into.notes.push(`dropped tool type "${type}" (chat providers cannot run it)`);
}

/** Converts Responses `tools` into chat tools plus the map needed to translate calls back. */
export function translateTools(tools: readonly unknown[] | undefined): ToolTranslation {
  const into: Collected = { tools: [], bindings: new Map(), notes: [] };
  for (const tool of tools ?? []) addTool(tool, undefined, into);
  return into;
}

/** The chat tool name for a Responses tool (re-adds the namespace prefix). */
export function chatToolName(name: string, namespace: string | undefined): string {
  return namespace ? `${namespace}${NAMESPACE_SEPARATOR}${name}` : name;
}

/** Maps Responses `tool_choice` to chat; undefined means "leave it out". */
export function translateToolChoice(choice: unknown, bindings: ToolBindings): unknown {
  if (bindings.size === 0) return undefined;
  if (choice === "auto" || choice === "none" || choice === "required") return choice;
  if (typeof choice !== "object" || choice === null) return undefined;
  const record = choice as { type?: unknown; name?: unknown; namespace?: unknown };
  if ((record.type === "function" || record.type === "custom") && typeof record.name === "string") {
    const chatName = chatToolName(record.name, typeof record.namespace === "string" ? record.namespace : undefined);
    return bindings.has(chatName) ? { type: "function", function: { name: chatName } } : undefined;
  }
  return undefined;
}
