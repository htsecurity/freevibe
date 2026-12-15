import { adminChecks } from "../admin-checks.js";
import { hasAdmin } from "../admin-state.js";
import { planeGet, planePut } from "../api.js";
import { storageGet, storageSet } from "../storage.js";
import { t } from "../i18n.js";
const key = "freevibe.conversationView";
let view = "steps";
let request = 0;
let read = false;
let change;
export const stepByStep = () => view === "steps";
export const whenViewChanges = (notify) => { change = notify; };
const controls = () => document.querySelectorAll("[data-conversation-choice]");
function show(next) {
    const repaint = view !== next;
    view = next;
    document.documentElement.dataset.conversation = next;
    for (const button of controls()) {
        const current = button.dataset.conversationChoice === next;
        button.setAttribute("aria-pressed", String(current));
        const explanation = document.getElementById(button.getAttribute("aria-describedby") ?? "");
        if (explanation)
            explanation.hidden = !current;
    }
    if (repaint)
        change?.();
}
// Desktop's local origin can change between launches. Keep the preference with
// the app settings. The unprivileged browser can still save it for that origin.
export async function readConversationView() {
    if (read || !hasAdmin())
        return;
    const revision = request;
    const result = await planeGet("/app/api/settings", adminChecks.settings);
    if (!result.ok || request !== revision)
        return;
    read = true;
    show(result.data.conversationView === "simple" ? "simple" : "steps");
}
async function choose(next) {
    if (next === view)
        return;
    ++request;
    show(next);
    const local = storageSet(key, next);
    for (const button of controls())
        button.disabled = true;
    const saved = hasAdmin() ? (await planePut("/app/api/settings", { conversationView: next }, adminChecks.settingsSaved)).ok : local;
    for (const button of controls())
        button.disabled = false;
    const note = document.getElementById("conversation-saved");
    if (note) {
        note.hidden = false;
        note.dataset.tone = saved ? "ok" : "error";
        note.textContent = t(saved ? "saved" : "saveFailed");
    }
}
export function initConversationView() {
    show(storageGet(key) === "simple" ? "simple" : "steps");
    for (const button of controls())
        button.addEventListener("click", () => {
            if (!button.disabled)
                void choose(button.dataset.conversationChoice === "simple" ? "simple" : "steps");
        });
}
