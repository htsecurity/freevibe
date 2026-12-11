/**
 * The one JSON object inside a model's answer. Models asked for "only JSON" still wrap it in prose or a
 * code fence, so this takes the text from the first `{` to the last `}` and parses that. Shared by the
 * custom planner and the arena judge, which both ask a model for one JSON object and check it with zod.
 */
export function extractJsonObject(raw) {
    const start = raw.indexOf("{");
    const end = raw.lastIndexOf("}");
    if (start === -1 || end <= start)
        return undefined;
    try {
        return JSON.parse(raw.slice(start, end + 1));
    }
    catch {
        return undefined;
    }
}
