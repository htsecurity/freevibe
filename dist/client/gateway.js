/**
 * The gateway plane from the page (D13): Chat rápido, Comparar and the status-based pages use the gateway
 * token. With an app session it comes from `POST /app/api/tools/connection/token {purpose:"page"}` once and
 * stays in memory (never stored); without one, only from the page itself when the owner opted in
 * (`fv-gateway-token`) or no app plane is mounted.
 */
import { hasAppSession, planePost } from "./api.js";
import { checks } from "./envelope.js";
import { GatewayError, readSseBody } from "./sse.js";
const CHAT_URL = "/v1/chat/completions";
let tokenRequest;
function pageMeta(name) {
    const value = document.querySelector(`meta[name="${name}"]`)?.content;
    return value ? value : undefined;
}
/** The canonical origin (D29) when the app plane is mounted. */
export function appOrigin() {
    return pageMeta("fv-app-origin");
}
/** The token in the page itself (opt-in, or no plane). */
export function pageToken() {
    return pageMeta("fv-gateway-token");
}
export function gatewayToken() {
    const inPage = pageToken();
    if (inPage !== undefined)
        return Promise.resolve(inPage);
    if (!hasAppSession())
        return Promise.resolve(undefined);
    tokenRequest ??= planePost("/app/api/tools/connection/token", { purpose: "page" }, checks.token).then((result) => {
        if (!result.ok)
            tokenRequest = undefined;
        return result.ok ? result.data.token : undefined;
    });
    return tokenRequest;
}
const forgottenListeners = new Set();
/** Runs `listener` whenever the page forgets the token (S4-R3-04: Ajustes › Herramientas hides a shown key). */
export function onGatewayTokenForgotten(listener) {
    forgottenListeners.add(listener);
}
/** Forgets the in-memory token (it was rotated, or the session ended); the next use asks again. */
export function forgetGatewayToken() {
    tokenRequest = undefined;
    for (const listener of forgottenListeners)
        listener();
}
async function toGatewayError(response) {
    let code = "";
    let message = "";
    try {
        const json = await response.json();
        const error = typeof json === "object" && json !== null && "error" in json ? json.error : undefined;
        if (typeof error === "object" && error !== null) {
            const fields = error;
            code = typeof fields.code === "string" ? fields.code : String(fields.code ?? "");
            message = typeof fields.message === "string" ? fields.message : "";
        }
    }
    catch {
        message = response.statusText;
    }
    const retry = Number(response.headers.get("retry-after"));
    return new GatewayError(response.status, code, message, Number.isFinite(retry) && retry > 0 ? retry : 0);
}
async function post(token, options) {
    return fetch(CHAT_URL, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ model: options.model, messages: options.messages, stream: true }),
        signal: options.signal,
    });
}
/** POSTs a streamed chat request; throws a GatewayError when it fails, is cut off or holds no text. */
export async function streamChat(options) {
    const token = await gatewayToken();
    if (token === undefined)
        throw new GatewayError(401, "no_token", "", 0);
    let response = await post(token, options);
    if (response.status === 401 && hasAppSession() && pageToken() === undefined) {
        // The token was rotated: ask for the current one once.
        forgetGatewayToken();
        const fresh = await gatewayToken();
        if (fresh !== undefined && fresh !== token)
            response = await post(fresh, options);
    }
    if (!response.ok)
        throw await toGatewayError(response);
    options.onMeta({ provider: response.headers.get("x-freevibe-provider") ?? "", model: response.headers.get("x-freevibe-model") ?? "" });
    const type = response.headers.get("content-type") ?? "";
    if (type.includes("text/event-stream") && response.body)
        return readSseBody(response.body, options.onDelta);
    const json = await response.json();
    const content = json?.choices?.[0]?.message?.content;
    if (typeof content === "string" && content.trim())
        options.onDelta(content);
    else
        throw new GatewayError(502, "empty_answer", "", 0);
}
