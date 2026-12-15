/** Keep selected models visible across filters. Request the client catalog only on demand. */
import { el } from "../dom.js";
import { t } from "../i18n.js";
import { arenaApi } from "./api.js";
import { matchesModel, remainingPicks } from "./form-model.js";
import { perMillion } from "./model.js";
function modelChoice(model, maxLanes, store, index) {
    const id = "ar-price-" + index;
    const input = el("input", { type: "checkbox", className: "ar-pick-input", value: model.ref, "aria-describedby": id });
    input.addEventListener("change", () => {
        const without = store.get().picked.filter(ref => ref !== model.ref);
        store.update({ picked: input.checked && without.length < maxLanes ? [...without, model.ref] : without });
    });
    const price = model.account ? el("span", { className: "ar-quota", text: t("arQuota") })
        : model.free ? el("span", { className: "ar-free", text: t("arFree") })
            : el("span", { className: "ar-price ar-num", text: t("arPerMillion", { in: perMillion(model.inPer1M), out: perMillion(model.outPer1M) }) });
    const label = el("label", { className: "ar-choice", dataset: { free: String(model.free), source: model.account ?? "api" } }, [
        input,
        el("span", { className: "ar-choice-main" }, [
            el("span", { className: "ar-choice-name", text: model.name, title: model.ref }),
            el("span", { className: "ar-choice-meta", id }, [
                el("span", { className: "ar-choice-provider", text: model.providerName }),
                model.premium && el("span", { className: "ar-premium", text: t("arFilterPremium") }),
                price,
                model.score !== undefined && el("span", { className: "ar-score ar-num", text: t("arScore", { s: Math.round(model.score) }) }),
            ]),
        ]),
    ]);
    return { model, label, box: input };
}
const sources = [
    ["all", "arFilterAll"], ["free", "arFilterFree"], ["paid", "arFilterPaid"], ["premium", "arFilterPremium"], ["account", "arFilterAccount"],
];
export function modelPicker(models, store) {
    const search = el("input", { type: "search", className: "text-input", "aria-label": t("arModelSearch"),
        value: store.get().query ?? "", placeholder: t("arModelSearch"), autocomplete: "off" });
    const grid = el("div", { className: "ar-choices", role: "group", "aria-labelledby": "ar-models-h" });
    const saved = el("div", { className: "ar-choices ar-retained", role: "group", "aria-labelledby": "ar-retained" });
    const other = el("p", { className: "ar-muted", id: "ar-retained", text: t("arOtherPicked") });
    const matches = el("p", { className: "ar-muted", text: t("arFilterMatches") });
    const status = el("div", { role: "status", className: "ar-info ar-muted" });
    const warning = el("p", { role: "status", className: "ar-muted" });
    const twoFree = el("button", { className: "btn", type: "button", text: t("arAllFree") });
    const clear = el("button", { className: "btn", type: "button", text: t("arClear") });
    const reload = el("button", { className: "btn ar-load-plans", type: "button", text: t("arRefresh") });
    const manage = el("a", { href: models.checkAllowed ? "#/cuentas" : "#/ajustes/agente", text: t(models.checkAllowed ? "arPlanSetup" : "arToolsSetup") });
    const connect = el("a", { href: "#/proveedores", text: t("arApiSetup") });
    const free = models.models.filter(m => m.free).slice(0, models.minLanes);
    const buttons = new Map();
    const row = el("div", { role: "group", className: "ar-sources", "aria-label": t("arFilter") });
    let rows = [];
    let choices = [];
    let previous;
    let previousHint = "";
    let loading = false;
    let error = false;
    let stale = false;
    let accounts;
    function rebuild() {
        accounts = store.get().accounts;
        rows = [...(accounts ?? []), ...models.models];
        choices = rows.map((model, i) => modelChoice(model, models.maxLanes, store, i));
        saved.replaceChildren();
        grid.replaceChildren(...choices.map(choice => choice.label));
    }
    rebuild();
    async function load() {
        if (loading || !models.checkAllowed || store.locked)
            return;
        loading = true;
        error = false;
        store.update({});
        const result = await arenaApi.accountModels();
        if (!row.isConnected)
            return;
        loading = false;
        error = !result.ok;
        const available = result.ok ? result.data : [];
        const picked = remainingPicks(store.get().picked, [...models.models, ...available], models.maxLanes);
        stale = picked.length !== store.get().picked.length;
        store.update({ accounts: available, picked });
    }
    reload.addEventListener("click", () => void load());
    for (const [filter, key] of sources) {
        const button = el("button", { type: "button", className: "btn ar-source", text: t(key), dataset: { filter } });
        button.addEventListener("click", () => {
            search.value = "";
            grid.scrollTop = 0;
            store.update({ filter, query: "" });
            if (filter === "account" && !store.get().accounts)
                void load();
        });
        buttons.set(filter, button);
        row.append(button);
    }
    search.addEventListener("input", () => {
        grid.scrollTop = 0;
        store.update({ query: search.value });
    });
    twoFree.addEventListener("click", () => {
        search.value = "";
        store.update({ picked: free.map(m => m.ref), filter: "free", query: "" });
    });
    clear.addEventListener("click", () => { stale = false; store.update({ picked: [] }); });
    function refresh() {
        const state = store.get();
        if (state.accounts !== accounts)
            rebuild();
        else if (previous && state.query === previous.query && state.filter === previous.filter && state.picked === previous.picked && !loading)
            return;
        previous = state;
        const filter = state.filter ?? "all";
        const query = state.query ?? "";
        for (const [f, button] of buttons)
            button.setAttribute("aria-pressed", String(f === filter));
        let visible = 0;
        for (const { model, label, box } of choices) {
            box.checked = state.picked.includes(model.ref);
            box.disabled = store.locked || (!box.checked && state.picked.length >= models.maxLanes);
            const show = matchesModel(model, filter, query);
            const target = !show && box.checked ? saved : grid;
            if (label.parentElement !== target)
                target.append(label);
            label.hidden = !show && !box.checked;
            if (show)
                visible++;
        }
        grid.hidden = !visible;
        saved.hidden = other.hidden = !saved.childElementCount;
        matches.hidden = saved.hidden || grid.hidden;
        clear.disabled = store.locked || state.picked.length === 0;
        const plan = filter === "account";
        const premium = filter === "premium" && !query.trim() || filter === "all" && /^premium$/iu.test(query.trim());
        const paid = filter === "paid" && !query.trim() || filter === "all" && /^(?:api|de pago|pago|paid)$/iu.test(query.trim());
        const empty = !visible;
        const hint = plan && !models.checkAllowed ? "arPlansOff" : plan && loading ? "arLoadingPlans" : plan && error ? "arReadPlansError"
            : plan && !accounts?.length ? "arNoPlans" : empty && premium ? "arNoPremium" : empty && paid ? "arNoPaid"
                : empty ? (rows.length ? "arNoMatch" : "arNoModels") : plan ? "arQuotaInfo" : premium ? "arPremiumNote" : undefined;
        const setup = empty && (premium || paid || !rows.length);
        const key = [hint, plan, setup].join("/");
        if (key !== previousHint) {
            previousHint = key;
            status.replaceChildren();
            if (hint)
                status.append(el("span", { text: t(hint) }));
            if (plan) {
                status.append(manage);
                if (models.checkAllowed)
                    status.append(reload);
            }
            else if (setup)
                status.append(connect);
            status.hidden = !status.childElementCount;
        }
        reload.disabled = loading || store.locked;
        warning.textContent = stale ? t("arLost") : state.picked.length >= models.maxLanes ? t("arLimitReached", { n: models.maxLanes }) : "";
        warning.hidden = !warning.textContent;
    }
    const controls = el("div", { className: "ar-filter" }, [search, free.length >= models.minLanes && twoFree, clear]);
    if (store.get().filter === "account" && !accounts && !store.locked)
        queueMicrotask(() => { if (row.isConnected)
            void load(); });
    return { elements: [row, controls, status, warning, other, saved, matches, grid], refresh,
        rows: () => rows, loading: () => loading };
}
