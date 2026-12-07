export const TOOL_NAMES = ["read_file", "write_file", "edit_file", "list_files", "grep", "run_command", "project_map"];
const NAME_ALIASES = {
    read: "read_file",
    write: "write_file",
    edit: "edit_file",
    str_replace: "edit_file",
    ls: "list_files",
    list: "list_files",
    glob: "list_files",
    list_directory: "list_files",
    search: "grep",
    grep: "grep",
    grep_search: "grep",
    map: "project_map",
    repo_map: "project_map",
    project_map: "project_map",
    tree: "project_map",
    bash: "run_command",
    shell: "run_command",
    exec: "run_command",
    execute: "run_command",
    run_shell_command: "run_command",
};
const isToolName = (name) => TOOL_NAMES.includes(name);
/** Trimmed, lowercased, `functions.` prefix stripped, aliases mapped; undefined for an unknown tool. */
export function coerceToolName(raw) {
    const name = raw.trim().toLowerCase().replace(/^functions\./, "");
    if (isToolName(name))
        return name;
    return Object.hasOwn(NAME_ALIASES, name) ? NAME_ALIASES[name] : undefined;
}
const ARG_ALIASES = {
    file_path: "path",
    filePath: "path",
    filename: "path",
    file: "path",
    cmd: "command",
    commandLine: "command",
    old_str: "old_string",
    oldString: "old_string",
    old_text: "old_string",
    old: "old_string",
    new_str: "new_string",
    newString: "new_string",
    new_text: "new_string",
    new: "new_string",
    text: "content",
    contents: "content",
    data: "content",
    replaceAll: "replace_all",
    ignoreCase: "ignore_case",
};
const isPlainObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
/** Closes unclosed strings and brackets (one pass; read-only tools only). */
export function repairJson(text) {
    const closers = [];
    let inString = false;
    let escaped = false;
    for (const char of text) {
        if (inString) {
            if (escaped)
                escaped = false;
            else if (char === "\\")
                escaped = true;
            else if (char === '"')
                inString = false;
        }
        else if (char === '"')
            inString = true;
        else if (char === "{")
            closers.push("}");
        else if (char === "[")
            closers.push("]");
        else if (char === "}" || char === "]")
            closers.pop();
    }
    let out = text;
    if (inString)
        out = `${escaped ? out.slice(0, -1) : out}"`;
    out = out.replace(/[\s,]+$/, "");
    if (out.endsWith(":"))
        out += "null";
    return out + [...closers].reverse().join("");
}
function tryJson(text) {
    try {
        return { ok: true, value: JSON.parse(text) };
    }
    catch {
        return { ok: false };
    }
}
function parseRaw(raw, repairable) {
    if (raw === undefined || raw === null)
        return { ok: true, value: {} };
    if (isPlainObject(raw))
        return { ok: true, value: raw };
    if (typeof raw !== "string")
        return { ok: false, issue: "arguments must be a JSON object" };
    const text = raw.trim();
    if (text === "")
        return { ok: true, value: {} };
    let parsed = tryJson(text);
    if (!parsed.ok && repairable)
        parsed = tryJson(repairJson(text));
    if (!parsed.ok)
        return { ok: false, issue: "the arguments are not valid JSON" };
    let value = parsed.value;
    if (typeof value === "string") {
        const inner = tryJson(value);
        if (inner.ok)
            value = inner.value;
    }
    return isPlainObject(value) ? { ok: true, value } : { ok: false, issue: "arguments must be a JSON object" };
}
function coerceValue(value, type) {
    if (typeof value !== "string")
        return value;
    if (type === "integer" && /^\s*-?\d+\s*$/.test(value))
        return Number(value.trim());
    if (type === "boolean" && /^\s*(?:true|false)\s*$/i.test(value))
        return value.trim().toLowerCase() === "true";
    return value;
}
/** Aliased names mapped (when the tool has the field and it is not given already), nulls dropped, values coerced. */
export function coerceArgs(value, fields) {
    const entries = Object.entries(value).reduce((done, [key, item]) => {
        const alias = Object.hasOwn(ARG_ALIASES, key) ? ARG_ALIASES[key] : undefined;
        const taken = (name) => Object.hasOwn(value, name) || done.some(([seen]) => seen === name);
        const useAlias = alias !== undefined && Object.hasOwn(fields, alias) && !taken(alias);
        return [...done, [useAlias ? alias : key, item]];
    }, []);
    return Object.fromEntries(entries.filter(([, item]) => item !== null && item !== undefined).map(([key, item]) => [key, coerceValue(item, fields[key])]));
}
export function invalidArgsMessage(spec, issue) {
    return `Invalid arguments for ${spec.tool}: ${issue}. Expected: ${spec.expected}. Example: ${spec.example}`;
}
function describeIssue(error, value) {
    const [issue] = error.issues;
    if (issue === undefined)
        return "invalid arguments";
    const field = issue.path.map(String).join(".");
    const top = issue.path[0];
    if (issue.code === "invalid_type" && typeof top === "string" && !Object.hasOwn(value, top))
        return `missing "${field}"`;
    return field === "" ? issue.message : `"${field}": ${issue.message}`;
}
/** Raw model arguments (string or object) → coerced → validated, or the §4.2 error line. */
export function parseToolArgs(spec, schema, raw) {
    const parsed = parseRaw(raw, spec.repairable);
    if (!parsed.ok)
        return { ok: false, error: invalidArgsMessage(spec, parsed.issue) };
    const value = coerceArgs(parsed.value, spec.fields);
    const result = schema.safeParse(value);
    return result.success ? { ok: true, args: result.data } : { ok: false, error: invalidArgsMessage(spec, describeIssue(result.error, value)) };
}
