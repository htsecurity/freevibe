/**
 * Ajustes › Modelos › "Asesor, subtareas y bucles" (web spec §5.6, P32, P33, P34): the automatic advisor
 * (`/advisor on|off`) and subtasks (`/subtareas on|off`) switches, each naming the model its role resolves
 * to, saved through `PUT /settings` (the open projects restart now or after their turn, D21), and the
 * /loops card for the target project (`GET /projects/:pid/loops`), and "Preguntar al asesor" (`/advisor <texto>`,
 * `POST /projects/:pid/advisor/ask`: spends one request, refused while the agent works or when the advisor is
 * paid on a free session with no cap). Every text lands in a text node (SC-9).
 */
import { planeGet, planePost, planePut } from "../api.js";
import { byId } from "../dom.js";
import { checks } from "../envelope.js";
import { localized, t } from "../i18n.js";
import { advisorAnswerOf, loopsOf, rolesOf } from "./settings-data.js";
import { targetProject } from "./target-project.js";
const LOOP_LABELS = {
    "exact-repeat": "loopExactRepeat", oscillation: "loopOscillation", "error-thrash": "loopErrorThrash", "no-progress": "loopNoProgress", "text-repeat": "loopTextRepeat",
};
const advisorBox = () => byId("ms-agent-advisor", HTMLInputElement);
const subtasksBox = () => byId("ms-agent-subtasks", HTMLInputElement);
function say(text, tone) {
    const node = byId("ms-agent-note", HTMLElement);
    node.textContent = text;
    if (tone === undefined)
        delete node.dataset.tone;
    else
        node.dataset.tone = tone;
}
function modelOf(view, role) {
    return view.roles.find((row) => row.role === role)?.model ?? t("msAgentNoModel");
}
function render(view) {
    advisorBox().checked = view.autoAdvisor ?? true;
    subtasksBox().checked = view.autoSubtasks ?? true;
    byId("ms-agent-advisor-note", HTMLElement).textContent = t("msAgentAdvisorNote", { m: modelOf(view, "advisor") });
    byId("ms-agent-subtasks-note", HTMLElement).textContent = t("msAgentSubtasksNote", { m: modelOf(view, "worker") });
}
async function loadLoops(pid) {
    const node = byId("ms-agent-loops", HTMLElement);
    if (pid === undefined) {
        node.textContent = "";
        return;
    }
    const result = await planeGet(`/app/api/projects/${pid}/loops`, loopsOf);
    node.textContent = result.ok ? t("msAgentLoops", { k: result.data.detectors.map((kind) => t(LOOP_LABELS[kind])).join(" · ") }) : "";
}
export async function loadAgent() {
    const pid = targetProject()?.pid;
    const [roles] = await Promise.all([planeGet(`/app/api/roles${pid === undefined ? "" : `?pid=${pid}`}`, rolesOf), loadLoops(pid)]);
    if (roles.ok)
        render(roles.data);
}
async function save(patch, box) {
    box.disabled = true;
    const result = await planePut("/app/api/settings", patch, checks.any);
    box.disabled = false;
    if (!result.ok) {
        box.checked = !box.checked;
        return say(result.message !== undefined ? localized(result.message) : t("msAgentFailed"), "error");
    }
    say(t("msAgentSaved"));
}
/** P32 "Preguntar al asesor" (= /advisor <texto>): the answer, or the server's reason (paid advisor, busy), as text. */
function showAdvice(text, model, tone) {
    const box = byId("ms-advisor-answer", HTMLElement);
    box.hidden = false;
    byId("ms-advisor-model", HTMLElement).textContent = model !== undefined ? t("msAdvisorFrom", { m: model }) : "";
    byId("ms-advisor-text", HTMLElement).textContent = text;
    if (tone === undefined)
        delete box.dataset.tone;
    else
        box.dataset.tone = tone;
}
function adviceText(answer) {
    if ("advice" in answer)
        return { text: answer.advice };
    return { text: answer.failure === "empty" ? t("msAdvisorEmpty") : t("msAdvisorUnavailable", { r: answer.failure }), tone: "error" };
}
async function askAdvisor() {
    const field = byId("ms-advisor-q", HTMLTextAreaElement);
    const question = field.value.trim();
    if (question === "")
        return showAdvice(t("msAdvisorEmptyQuestion"), undefined, "error");
    const pid = targetProject()?.pid;
    if (pid === undefined)
        return showAdvice(t("msAdvisorNoProject"), undefined, "error");
    const button = byId("ms-advisor-ask", HTMLButtonElement);
    button.disabled = true;
    showAdvice(t("msAdvisorAsking"));
    const result = await planePost(`/app/api/projects/${pid}/advisor/ask`, { question }, advisorAnswerOf);
    button.disabled = false;
    if (!result.ok)
        return showAdvice(result.message !== undefined ? localized(result.message) : t("msAdvisorFailed"), undefined, "error");
    const { text, tone } = adviceText(result.data);
    showAdvice(text, result.data.model, tone);
}
export function initAgent() {
    byId("ms-advisor-form", HTMLFormElement).addEventListener("submit", (event) => {
        event.preventDefault();
        void askAdvisor();
    });
    advisorBox().addEventListener("change", () => void save({ autoAdvisor: advisorBox().checked }, advisorBox()));
    subtasksBox().addEventListener("change", () => void save({ autoSubtasks: subtasksBox().checked }, subtasksBox()));
}
