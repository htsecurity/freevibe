/**
 * The gateway plane from the page (D13): Chat rápido, Comparar and the status-based pages use the gateway
 * token. With an app session it comes from `POST /app/api/tools/connection/token {purpose:"page"}` once and
 * stays in memory (never stored); without one, only from the page itself when the owner opted in
 * (`fv-gateway-token`) or no app plane is mounted.
 */
import type { InputImage } from "./project/image-format.js";
import { hasAppSession, planePost } from "./api.js";
import { checks } from "./envelope.js";
import { GatewayError, readSseBody } from "./sse.js";
import type { Role } from "./chat-store.js";

const CHAT_URL = "/v1/chat/completions";

let tokenRequest: Promise<string | undefined> | undefined;

function pageMeta(name: string): string | undefined {
  const value = document.querySelector<HTMLMetaElement>(`meta[name="${name}"]`)?.content;
  return value ? value : undefined;
}

/** The canonical origin (D29) when the app plane is mounted. */
export function appOrigin(): string | undefined {
  return pageMeta("fv-app-origin");
}

/** The token in the page itself (opt-in, or no plane). */
export function pageToken(): string | undefined {
  return pageMeta("fv-gateway-token");
}

export function gatewayToken(): Promise<string | undefined> {
  const inPage = pageToken();
  if (inPage !== undefined) return Promise.resolve(inPage);
  if (!hasAppSession()) return Promise.resolve(undefined);
  tokenRequest ??= planePost("/app/api/tools/connection/token", { purpose: "page" }, checks.token).then((result) => {
    if (!result.ok) tokenRequest = undefined;
    return result.ok ? result.data.token : undefined;
  });
  return tokenRequest;
}

const forgottenListeners = new Set<() => void>();

/** Runs `listener` whenever the page forgets the token (S4-R3-04: Ajustes › Herramientas hides a shown key). */
export function onGatewayTokenForgotten(listener: () => void): void {
  forgottenListeners.add(listener);
}

/** Forgets the in-memory token (it was rotated, or the session ended); the next use asks again. */
export function forgetGatewayToken(): void {
  tokenRequest = undefined;
  for (const listener of forgottenListeners) listener();
}

async function toGatewayError(response: Response): Promise<GatewayError> {
  let code = "";
  let message = "";
  try {
    const json: unknown = await response.json();
    const error = typeof json === "object" && json !== null && "error" in json ? (json as { error: unknown }).error : undefined;
    if (typeof error === "object" && error !== null) {
      const fields = error as { code?: unknown; message?: unknown };
      code = typeof fields.code === "string" ? fields.code : String(fields.code ?? "");
      message = typeof fields.message === "string" ? fields.message : "";
    }
  } catch {
    message = response.statusText;
  }
  const retry = Number(response.headers.get("retry-after"));
  return new GatewayError(response.status, code, message, Number.isFinite(retry) && retry > 0 ? retry : 0);
}

export interface StreamChatOptions {
  readonly images?:readonly InputImage[];
  readonly model: string;
  readonly messages: readonly { readonly role: Role; readonly content: string }[];
  readonly signal: AbortSignal;
  readonly onMeta: (meta: { provider: string; model: string }) => void;
  readonly onDelta: (delta: string) => void;
}

async function post(token: string, options: StreamChatOptions): Promise<Response> {
  const {images}=options;
  const last=options.messages.length-1;
  if(images?.length&&options.messages[last]?.role!=="user")throw new Error("Missing image recipient");
  const messages=images?.length?options.messages.map((m,i)=>i===last?{role:m.role,content:[
    {type:"text",text:m.content},...images.map(({mime,data})=>({type:"image_url",image_url:{url:"data:"+mime+";base64,"+data}})),
  ]}:m):options.messages;
  return fetch(CHAT_URL, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ model: options.model, messages, stream: true }),
    signal: options.signal,
  });
}

/** POSTs a streamed chat request; throws a GatewayError when it fails, is cut off or holds no text. */
export async function streamChat(options: StreamChatOptions): Promise<void> {
  const token = await gatewayToken();
  if (token === undefined) throw new GatewayError(401, "no_token", "", 0);
  let response = await post(token, options);
  if (response.status === 401 && hasAppSession() && pageToken() === undefined) {
    // The token was rotated: ask for the current one once.
    forgetGatewayToken();
    const fresh = await gatewayToken();
    if (fresh !== undefined && fresh !== token) response = await post(fresh, options);
  }
  if (!response.ok) throw await toGatewayError(response);
  options.onMeta({ provider: response.headers.get("x-freevibe-provider") ?? "", model: response.headers.get("x-freevibe-model") ?? "" });
  const type = response.headers.get("content-type") ?? "";
  if (type.includes("text/event-stream") && response.body) return readSseBody(response.body, options.onDelta);
  const json: unknown = await response.json();
  const content = (json as { choices?: { message?: { content?: unknown } }[] } | null)?.choices?.[0]?.message?.content;
  if (typeof content === "string" && content.trim()) options.onDelta(content);
  else throw new GatewayError(502, "empty_answer", "", 0);
}
