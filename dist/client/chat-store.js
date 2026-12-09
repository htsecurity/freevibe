export const CHATS_KEY = "freevibe.chats";
export const MAX_CHATS = 30;
export const MAX_CONTENT_CHARS = 100 * 1024;
/** One saved chat keeps at most this much text (its oldest turns go first), about a fifth of a usual 5 MB quota. */
export const MAX_CHAT_CHARS = 1024 * 1024;
const TITLE_CHARS = 60;
const MAX_ID_CHARS = 80;
const MAX_NAME_CHARS = 200;
export const NO_SAVE_LOSS = { failed: false, dropped: 0, trimmed: false, capped: false };
/**
 * A turn saves twice (question, then answer), so losses add up: a clean save never hides a loss the
 * earlier save reported. Only `failed` follows the latest save; a cap counts only once a save succeeds.
 */
export function addSaveLoss(loss, result, capped) {
    return { failed: !result.saved, dropped: loss.dropped + result.dropped, trimmed: loss.trimmed || result.trimmed, capped: (loss.capped || capped) && result.saved };
}
/** The save note's message parts; empty when nothing was lost. */
export function saveLossParts(loss) {
    const parts = [];
    if (loss.failed)
        parts.push(["chatNotSaved"]);
    if (loss.dropped === 1)
        parts.push(["chatDropped"]);
    if (loss.dropped > 1)
        parts.push(["chatsDropped", { n: loss.dropped }]);
    if (loss.trimmed)
        parts.push(["chatTrimmed"]);
    else if (loss.capped)
        parts.push(["chatCapped"]);
    return parts;
}
export function capContent(text) {
    return text.length > MAX_CONTENT_CHARS ? text.slice(0, MAX_CONTENT_CHARS) : text;
}
export function chatTitle(text) {
    return text.replace(/\s+/g, " ").trim().slice(0, TITLE_CHARS);
}
const isRecord = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
/** A clean copy of a stored message, or null when it is not one. */
export function validMessage(value) {
    if (!isRecord(value))
        return null;
    if (value.role !== "user" && value.role !== "assistant")
        return null;
    if (typeof value.content !== "string")
        return null;
    const by = value.by;
    const validBy = value.role === "assistant" && isRecord(by) && typeof by.provider === "string" && typeof by.model === "string"
        ? { provider: by.provider.slice(0, MAX_NAME_CHARS), model: by.model.slice(0, MAX_NAME_CHARS) }
        : undefined;
    return {
        role: value.role,
        content: capContent(value.content),
        ...(validBy !== undefined ? { by: validBy } : {}),
        ...(value.role === "assistant" && value.cut === true ? { cut: true } : {}),
    };
}
/** A clean copy of a stored chat, or null when it is malformed. */
export function validChat(value) {
    if (!isRecord(value))
        return null;
    if (typeof value.id !== "string" || !value.id || value.id.length > MAX_ID_CHARS)
        return null;
    if (!Array.isArray(value.messages))
        return null;
    const messages = value.messages.map(validMessage).filter((message) => message !== null);
    const firstUser = messages.find((message) => message.role === "user");
    if (!firstUser)
        return null;
    const updatedAt = Number(value.updatedAt);
    return {
        id: value.id,
        title: typeof value.title === "string" && value.title.trim() ? chatTitle(value.title) : chatTitle(firstUser.content),
        model: typeof value.model === "string" ? value.model.slice(0, MAX_NAME_CHARS) : "",
        updatedAt: Number.isFinite(updatedAt) ? updatedAt : 0,
        messages,
    };
}
/** The saved chats in `raw` (localStorage's text), newest first, at most MAX_CHATS. */
export function parseChats(raw) {
    if (!raw)
        return [];
    let data;
    try {
        data = JSON.parse(raw);
    }
    catch {
        return [];
    }
    if (!Array.isArray(data))
        return [];
    return data
        .map(validChat)
        .filter((chat) => chat !== null)
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, MAX_CHATS);
}
/** Messages without their oldest turn (first question and its answers); null when one turn is left. */
export function withoutOldestTurn(messages) {
    const next = messages.findIndex((message, index) => index > 0 && message.role === "user");
    return next > 0 ? messages.slice(next) : null;
}
function contentChars(messages) {
    return messages.reduce((sum, message) => sum + message.content.length, 0);
}
/** Drops a chat's oldest turns until its text fits MAX_CHAT_CHARS; the last turn always stays. */
export function capChatMessages(messages, limit = MAX_CHAT_CHARS) {
    let kept = messages;
    while (contentChars(kept) > limit) {
        const shorter = withoutOldestTurn(kept);
        if (!shorter)
            break;
        kept = shorter;
    }
    return kept;
}
/**
 * Writes the chats with `tryWrite`. When it does not fit, drops the oldest chats one at a time, never the
 * one with `keepId`; when that chat alone is still too big, drops its oldest turns.
 */
export function fitChats(chats, keepId, tryWrite) {
    let list = chats.slice(0, MAX_CHATS);
    let dropped = 0;
    for (;;) {
        if (tryWrite(list))
            return { saved: true, dropped, trimmed: false };
        const victim = list.findLastIndex((chat) => chat.id !== keepId);
        if (victim < 0)
            break;
        list = list.filter((_, index) => index !== victim);
        dropped += 1;
    }
    const kept = list[0];
    let messages = kept ? withoutOldestTurn(kept.messages) : null;
    while (kept && messages) {
        if (tryWrite([{ ...kept, messages }]))
            return { saved: true, dropped, trimmed: true };
        messages = withoutOldestTurn(messages);
    }
    // Nothing was written, so nothing was lost either.
    return { saved: false, dropped: 0, trimmed: false };
}
/** `fitChats` over a string store, encoding each chat once. */
export function writeChats(chats, keepId, store) {
    const encoded = new Map();
    const encode = (chat) => {
        const known = encoded.get(chat);
        if (known !== undefined)
            return known;
        const text = JSON.stringify(chat);
        encoded.set(chat, text);
        return text;
    };
    return fitChats(chats, keepId, (list) => store(`[${list.map(encode).join(",")}]`));
}
/**
 * The history sent to the model. A user turn that never got an answer (it failed or was stopped before
 * any text) stays visible and saved, but is not sent again. An empty answer counts as no answer, so
 * neither it nor its question is re-sent.
 */
export function apiHistory(messages) {
    const answered = (message) => message !== undefined && message.role === "assistant" && message.content.trim() !== "";
    const out = [];
    messages.forEach((message, index) => {
        if (message.role === "assistant") {
            if (answered(message))
                out.push({ role: "assistant", content: message.content });
        }
        else if (answered(messages[index + 1]))
            out.push({ role: "user", content: message.content });
    });
    return out;
}
/** The saved copy of one message: capped content, plus who answered and whether it was cut off. */
export function storedMessage(message) {
    return {
        role: message.role,
        content: capContent(message.content),
        ...(message.by ? { by: { ...message.by } } : {}),
        ...(message.cut ? { cut: true } : {}),
    };
}
