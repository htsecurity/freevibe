import { el } from "../dom.js";
import { lang, t } from "../i18n.js";
import { matchChallenge } from "./deck.js";
import { option, shareTools } from "./share.js";
import { shortModel, usd } from "./model.js";
/** Stable on refresh. The random run suffix, never the finish time or price, seeds the order. */
export function blindOrder(items, runId) {
    const order = [...items];
    let seed = parseInt(runId.slice(-6), 16);
    for (let i = order.length - 1; i > 0; i--) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        const j = Math.floor(seed / 4294967296 * (i + 1));
        const x = order[i], y = order[j];
        if (x !== undefined && y !== undefined)
            [order[i], order[j]] = [y, x];
    }
    return order;
}
export function blindResults(run, context, preview) {
    const order = blindOrder((run.result?.lanes ?? []).filter((lane) => lane.preview !== undefined), run.runId);
    const title = el("h2", { id: "blind-title", tabindex: "-1", text: t("arBlindTitle") });
    const result = el("div", { className: "blind-choice" });
    const announce = el("p", { className: "ar-muted", role: "status" });
    const cards = el("div", { className: "blind-grid" });
    const reveal = el("a", { className: "btn", href: "#/arena/" + run.runId, text: t("arReveal") });
    const buttons = [];
    const labels = [];
    const brief = matchChallenge(run.task, lang());
    const win = (index) => {
        const won = order[index];
        if (!won)
            return;
        announce.textContent = "";
        labels.forEach((label, i) => {
            const row = order[i];
            if (row)
                label.textContent = option(i) + " · " + shortModel(row.model);
        });
        buttons.forEach((b, i) => {
            b.setAttribute("aria-pressed", String(i === index));
            b.disabled = false;
        });
        const text = el("h3", { tabindex: "-1", text: t("arVoted", { o: option(index), m: shortModel(won.model) }) });
        result.replaceChildren(text, shareTools(index, order.length, brief?.code));
        text.focus({ preventScroll: true });
        result.scrollIntoView({ block: "nearest" });
    };
    order.forEach((lane, i) => {
        const o = option(i);
        const label = el("h3", { text: t("arOption", { o }) });
        const pick = el("button", { className: "btn blind-vote", type: "button", "aria-pressed": "false", text: t("arBlindVote", { o }) });
        labels.push(label);
        buttons.push(pick);
        pick.addEventListener("click", () => {
            for (const b of buttons)
                b.disabled = true;
            announce.textContent = t("arPending");
            void context.vote(lane.lane).then((ok) => {
                if (!pick.isConnected)
                    return;
                if (ok)
                    win(i);
                else {
                    for (const b of buttons)
                        b.disabled = false;
                    announce.textContent = t("arVoteFailed");
                    pick.focus();
                }
            });
        });
        cards.append(el("article", { className: "blind-card" }, [label, preview(lane, context, label.textContent), pick]));
    });
    const prior = order.findIndex((lane) => lane.lane === run.vote?.lane);
    if (prior >= 0)
        win(prior);
    return el("section", { className: "ar-results blind", "aria-labelledby": "blind-title" }, [
        title, el("p", { text: t("arBlindNote") }),
        el("p", { className: "ar-muted", text: t(run.models.some(ref => ref.startsWith("account/")) ? "arTotalApi" : "arTotal") + " " + usd(run.result?.totalCostUsd ?? run.totalCostUsd) }),
        cards, announce, result, el("div", { className: "ar-actions" }, [reveal]),
    ]);
}
