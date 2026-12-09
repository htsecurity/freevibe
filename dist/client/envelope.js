export const APP_TOKEN_KEY = "freevibe.app";
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const isRecord = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
/** The stored app token when it has the shape the server issues (32 random bytes, base64url). */
export function validAppToken(raw) {
    return typeof raw === "string" && TOKEN.test(raw) ? raw : undefined;
}
function localized(value) {
    return isRecord(value) && typeof value.es === "string" && typeof value.en === "string" ? { es: value.es, en: value.en } : undefined;
}
function errorDetail(value) {
    if (!isRecord(value))
        return undefined;
    const entries = Object.entries(value).filter((entry) => ["string", "number", "boolean"].includes(typeof entry[1]));
    return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}
/** The envelope of a response with `status`; `check` validates `data`. */
export function parseEnvelope(status, body, check) {
    if (!isRecord(body))
        return { ok: false, status, code: "malformed" };
    if (body.ok === true) {
        const data = check(body.data);
        return data === undefined ? { ok: false, status, code: "malformed" } : { ok: true, data };
    }
    const error = isRecord(body.error) ? body.error : {};
    const message = localized(error.message);
    const detail = errorDetail(error.detail);
    return {
        ok: false, status,
        code: typeof error.code === "string" ? error.code : "malformed",
        ...(message ? { message } : {}),
        ...(error.heldBy !== undefined ? { heldBy: error.heldBy } : {}),
        ...(detail ? { detail } : {}),
    };
}
const PROMPT_ID = /^[A-Za-z0-9_-]{22}$/;
const TONES = new Set(["normal", "careful", "danger"]);
function cardOption(value) {
    if (!isRecord(value) || typeof value.value !== "string")
        return undefined;
    const label = localized(value.label);
    return label === undefined ? undefined : { value: value.value, label };
}
/** A card the page can draw: localized title and body, offered options, and its default and cancel among them. */
function wireCard(value) {
    if (!isRecord(value) || !Array.isArray(value.body) || !Array.isArray(value.options))
        return undefined;
    const title = localized(value.title);
    const body = value.body.map(localized);
    const options = value.options.map(cardOption);
    const tone = typeof value.tone === "string" && TONES.has(value.tone) ? value.tone : undefined;
    if (title === undefined || tone === undefined || body.some((line) => line === undefined) || options.some((option) => option === undefined))
        return undefined;
    const values = options.map((option) => option?.value);
    if (typeof value.defaultValue !== "string" || typeof value.cancelValue !== "string" || !values.includes(value.defaultValue) || !values.includes(value.cancelValue))
        return undefined;
    return {
        title, tone,
        body: body.filter((line) => line !== undefined),
        options: options.filter((option) => option !== undefined),
        defaultValue: value.defaultValue,
        cancelValue: value.cancelValue,
        keyGuardMs: typeof value.keyGuardMs === "number" && value.keyGuardMs >= 0 ? value.keyGuardMs : 0,
    };
}
/** `ActionResult` awaiting a click (§2.9), with the prompt it opened. */
function awaitingConsent(data) {
    if (!isRecord(data) || data.status !== "awaiting-consent" || typeof data.promptId !== "string" || !PROMPT_ID.test(data.promptId))
        return undefined;
    const prompt = isRecord(data.prompt) ? data.prompt : undefined;
    const card = wireCard(prompt?.card);
    if (prompt === undefined || card === undefined || prompt.id !== data.promptId || typeof prompt.kind !== "string")
        return undefined;
    return { status: "awaiting-consent", promptId: data.promptId, prompt: { id: data.promptId, kind: prompt.kind, card } };
}
/** A folder chain's id (S5-R3-04): 16 random bytes, base64url. */
const CHAIN_ID = /^[A-Za-z0-9_-]{22}$/u;
/** Shape checks for the responses the client reads in this slice. */
export const checks = {
    exchange: (data) => isRecord(data) && validAppToken(typeof data.appToken === "string" ? data.appToken : undefined) !== undefined && typeof data.expiresAt === "number"
        ? {
            appToken: data.appToken, expiresAt: data.expiresAt, opensFolder: data.opensFolder === true,
            ...(typeof data.launchChain === "string" && CHAIN_ID.test(data.launchChain) ? { launchChain: data.launchChain } : {}),
        }
        : undefined,
    token: (data) => (isRecord(data) && typeof data.token === "string" && data.token.length > 0 ? { token: data.token } : undefined),
    connection: (data) => isRecord(data) && typeof data.baseUrl === "string" && typeof data.tokenMasked === "string" ? { baseUrl: data.baseUrl, tokenMasked: data.tokenMasked } : undefined,
    meta: (data) => isRecord(data) && typeof data.version === "string" && (data.lang === "es" || data.lang === "en") && typeof data.appOrigin === "string"
        ? { version: data.version, lang: data.lang, appOrigin: data.appOrigin, admin: data.admin === true }
        : undefined,
    consent: awaitingConsent,
    closed: (data) => (isRecord(data) && data.closed === true ? { closed: true } : undefined),
    any: (data) => data ?? {},
};
