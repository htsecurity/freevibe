const isRecord = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const hasStrings = (value, ...names) => names.every((name) => typeof value[name] === "string");
const isLocalized = (value) => isRecord(value) && hasStrings(value, "es", "en");
/** An array whose every item passes `item`; the array is then trusted as `T[]`. */
const listOf = (item) => (data) => Array.isArray(data) && data.every((value) => isRecord(value) && item(value)) ? data : undefined;
const recordIf = (test) => (data) => (isRecord(data) && test(data) ? data : undefined);
const isCommand = (value) => isRecord(value) && hasStrings(value, "id", "group", "web") && isLocalized(value.summary) && isRecord(value.names) && Array.isArray(value.names.es) && Array.isArray(value.names.en);
const isHelpGroups = (value) => isRecord(value) && Array.isArray(value.key) && value.key.every((group) => isRecord(group) && isLocalized(group.title) && Array.isArray(group.ids))
    && Array.isArray(value.groups) && value.groups.every((group) => isRecord(group) && hasStrings(group, "id") && isLocalized(group.title));
export const adminChecks = {
    helpMeta: recordIf((data) => Array.isArray(data.commands) && data.commands.every(isCommand) && isHelpGroups(data.help)),
    providers: listOf((row) => hasStrings(row, "id", "name", "status", "privacy") && isLocalized(row.privacyNote) && typeof row.needsKey === "boolean"),
    keySaved: recordIf((data) => (data.verdict === "ok" || data.verdict === "unreachable") && typeof data.proven === "boolean" && typeof data.ms === "number"
        && (data.restart === "now" || data.restart === "after-turn") && (data.credit === undefined || isRecord(data.credit))),
    customSaved: recordIf((data) => hasStrings(data, "id")),
    testRun: recordIf((data) => hasStrings(data, "state") && Array.isArray(data.rows)),
    reload: recordIf((data) => data.restart === "now" || data.restart === "after-turn"),
    settings: recordIf((data) => hasStrings(data, "lang", "mode", "shell") && typeof data.webShell === "boolean"),
    settingsSaved: recordIf((data) => hasStrings(data, "lang", "mode", "restart")),
    shells: listOf((row) => hasStrings(row, "path", "label")),
    privacy: listOf((row) => hasStrings(row, "provider", "name", "verdict") && isLocalized(row.note)),
    usage: listOf((row) => hasStrings(row, "provider", "name", "state") && isRecord(row.today) && Array.isArray(row.meters)),
    tools: recordIf((data) => Array.isArray(data.targets) && Array.isArray(data.editors) && Array.isArray(data.groups)
        && data.groups.every((group) => isRecord(group) && isLocalized(group.title) && Array.isArray(group.items) && group.items.every((item) => isRecord(item) && hasStrings(item, "id", "name") && isLocalized(item.summary)))),
    configurePreview: recordIf((data) => hasStrings(data, "previewId", "status") && Array.isArray(data.files) && Array.isArray(data.notes)),
    idePreview: recordIf((data) => hasStrings(data, "previewId", "editor", "extension", "command") && typeof data.installable === "boolean" && Array.isArray(data.steps)),
    outcome: recordIf((data) => data.state === "pending" || data.state === "done" || (data.state === "failed" && isLocalized(data.reason))),
    status: recordIf((data) => hasStrings(data, "version") && isRecord(data.gateway) && typeof data.providersReady === "number"),
    doctor: listOf((row) => isLocalized(row.title) && Array.isArray(row.checks)
        && row.checks.every((check) => isRecord(check) && hasStrings(check, "status") && isLocalized(check.label) && (check.fix === undefined || isLocalized(check.fix)))),
    audit: listOf((row) => typeof row.at === "number" && hasStrings(row, "event") && isRecord(row.fields)),
    onboarding: recordIf((data) => typeof data.needsLanguage === "boolean" && typeof data.onboarded === "boolean" && typeof data.keysReady === "number" && isRecord(data.openrouter) && isRecord(data.ollama)),
};
