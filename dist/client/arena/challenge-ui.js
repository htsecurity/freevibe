import { el } from "../dom.js";
import { lang, t } from "../i18n.js";
import { copyText } from "../views/clipboard.js";
import { dailyChallenge, challengeByCode, DECK_SIZE } from "./deck.js";
export function challengeTools(code, task) {
    const day = dailyChallenge(Date.now(), lang());
    const current = code ? challengeByCode(code, lang()) : undefined;
    const id = current?.code ?? day.code;
    const field = el("input", { className: "text-input", id: "ar-deck-id", value: id, maxlength: 6, "aria-label": t("challengeCode"), autocomplete: "off", spellcheck: "false" });
    const load = el("button", { className: "btn", type: "button", text: t("challengeGo") });
    const note = el("span", { role: "status", className: "ar-muted" });
    const go = () => {
        const found = challengeByCode(field.value.trim(), lang());
        if (!found) {
            note.textContent = t("challengeError");
            field.focus();
            return;
        }
        note.textContent = "";
        if (found.code === current?.code && task.value !== found.task) {
            // Explicitly reloading a code must not silently discard the edited draft.
            if (!window.confirm(t("challengeReset")))
                return;
            task.value = found.task;
            task.dispatchEvent(new Event("input"));
        }
        else
            window.location.hash = "#/arena/" + found.code;
    };
    load.addEventListener("click", go);
    field.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.isComposing) {
        e.preventDefault();
        go();
    } });
    const next = "FV-" + String((Number(id.slice(3)) + 36) % DECK_SIZE + 1).padStart(3, "0");
    const copy = el("button", { type: "button", className: "btn btn-ghost", text: t("challengeTask") });
    copy.addEventListener("click", () => void copyText(task.value).then((ok) => { note.textContent = t(ok ? "copied" : "copyFailed"); }));
    const title = el("h2", { className: "ar-label", text: current ? current.title : t("arTask") });
    task.addEventListener("input", () => {
        if (current)
            title.textContent = task.value === current.task ? current.title : t("arEdited");
    });
    return el("div", { className: "deck" }, [
        el("div", { className: "deck-links" }, [
            title,
            !current && el("a", { href: "#/arena/" + id, text: t("todayTitle") }),
            current && el("a", { href: "#/arena/" + next, text: t("challengeNew") }),
            current && el("a", { href: "#/arena", text: t("arTaskYour") }),
            current && copy,
            el("details", { className: "deck-lookup" }, [
                el("summary", { text: current ? current.code : t("challengeCode") }),
                el("div", { className: "deck-code" }, [field, load]),
            ]),
        ]), note,
    ]);
}
