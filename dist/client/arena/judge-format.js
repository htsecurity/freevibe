import { shortModel } from "./model.js";
/** localStorage: the last judge model picked on this browser (untrusted when read back). */
export const JUDGE_CHOICE_KEY = "freevibe.arenaJudge";
/** Whether a judge can run under the cap at all (the server refuses one whose answers alone could pass it). */
export const judgeFits = (model, capUsd) => model.free || model.floorUsd <= capUsd;
/**
 * The select's first value: the remembered model while it is still offered and fits the cap; else the
 * engine's `auto` rule (pickJudgeModel): among the models it may pick (marked `auto`; else the server's
 * default), in the server's strongest-first order, one that did not race in this run (a contestant may
 * favour its own work), then a racer; else the first that fits, a non-racer first.
 */
export function initialJudge(choices, stored, racing = []) {
    const usable = choices.judges.filter((model) => judgeFits(model, choices.capUsd));
    if (typeof stored === "string" && usable.some((model) => model.ref === stored))
        return stored;
    const raced = new Set(racing);
    const fresh = (model) => !raced.has(model.ref);
    const marked = usable.filter((model) => model.auto === true);
    // A server that marks none: its default stands for the `auto` set.
    const auto = marked.length > 0 ? marked : usable.filter((model) => model.ref === choices.judgeDefault);
    return (auto.find(fresh) ?? auto[0] ?? usable.find(fresh) ?? usable[0])?.ref;
}
/** What a judge can spend at most: free, or its worst case never past the cap (the judge stops there), or over the cap and refused. */
export function judgeCost(model, capUsd) {
    if (model.free)
        return { kind: "free" };
    if (!judgeFits(model, capUsd))
        return { kind: "over-cap", capUsd };
    return { kind: "paid", upToUsd: Math.min(model.worstCaseUsd, capUsd) };
}
/** The winner first, then the best score, then the lane number. */
export function judgeLaneOrder(verdict) {
    const won = (lane) => (lane.lane === verdict.winner ? 0 : 1);
    return [...verdict.lanes].sort((a, b) => won(a) - won(b) || b.score - a.score || a.lane - b.lane);
}
/** The judge's line for one lane, when it judged that lane. */
export const judgeLaneOf = (verdict, lane) => verdict?.lanes.find((item) => item.lane === lane);
/**
 * A lane's model as the verdict names it: the short name, plus its provider when another lane of the run
 * shows the same short name (`openai/gpt-oss-120b · groq`), so praise and blame never read alike.
 */
export function laneModelName(model, models) {
    const short = shortModel(model);
    const twin = models.some((other) => other !== model && shortModel(other) === short);
    const provider = model.slice(0, Math.max(0, model.indexOf("/")));
    return twin && provider !== "" ? `${short} · ${provider}` : short;
}
/**
 * The judge's entry letters: `[B]` as the prompt asks, and "entry B" / "la entrada B" when it slipped (the
 * letter in capitals: a lone Spanish "a" is never a lane).
 */
const LETTER_TAG = /\[([A-F])\]|\b(?:[Ee]ntry|ENTRY|[Ee]ntrada|ENTRADA)\s+([A-F])\b/gu;
/**
 * A judge text with every entry letter it used turned into that entry's model name (`alpha-coder`, no brackets: it reads as a sentence), so the
 * summary reads without the letter table. A letter no lane had stays as written.
 */
export function namedText(text, verdict, modelOf) {
    const models = verdict.lanes.flatMap((item) => modelOf(item.lane) ?? []);
    return text.replace(LETTER_TAG, (whole, tagged, bare) => {
        const lane = verdict.lanes.find((item) => item.letter === (tagged ?? bare))?.lane;
        const model = lane === undefined ? undefined : modelOf(lane);
        return model === undefined ? whole : laneModelName(model, models);
    });
}
