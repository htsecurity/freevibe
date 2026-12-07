/** Lowest to highest, as providers name them. `none` turns reasoning off and is never chosen. */
const SCALE = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];
const rank = (level) => SCALE.indexOf(level);
/**
 * The supported level closest to `requested`: the highest one not above it, else the lowest one above
 * it; undefined when the model supports no reasoning level at all.
 */
export function clampEffort(requested, supported) {
    const wanted = rank(requested);
    const usable = supported.filter((level) => rank(level) > 0).sort((a, b) => rank(a) - rank(b));
    if (wanted < 0 || usable.length === 0)
        return undefined;
    const below = usable.filter((level) => rank(level) <= wanted);
    return below.at(-1) ?? usable[0];
}
/** Vendor slug of a direct provider's ids in the market list. */
const DIRECT_VENDOR = { openai: "openai" };
/** The lookup over the market index (OpenRouter ids exactly, a direct provider's ids by match). */
export function marketReasoningEfforts(index) {
    return (target) => {
        const market = index();
        if (market === undefined)
            return undefined;
        const found = target.provider.id === "openrouter"
            ? market.byId(target.model) ?? market.match(target.model)
            : market.match(target.model, DIRECT_VENDOR[target.provider.id]);
        return found?.reasoningEfforts;
    };
}
