import { isAgentRoute } from "../gateway/agent-routes.js";
/** A typed id the live list does not show: free only when the provider gives everything away. */
export function mayCharge(provider, ref) {
    if (provider.kind === "local" || /:free$/iu.test(ref))
        return false;
    return !(provider.tier === "free" && provider.freeFilter === "all");
}
/**
 * The consent switching to `ref` needs. `live` is the session's live model list; `offers` are the
 * OpenRouter market models that need a key (the picker's connect offers). A connected model wins over
 * an offer of the same ref. An unlisted model is looked up in the whole catalog, ready or not, as the
 * TUI's /roles coder switch does today (confirmPaidSwitch).
 */
export function consentFor(ref, live, runtime, offers = []) {
    if (isAgentRoute(ref))
        return { kind: "none" };
    const known = live.find((model) => model.ref === ref);
    if (known)
        return known.isFree ? { kind: "none" } : { kind: "paid", model: known };
    const offer = offers.find((model) => model.ref === ref);
    if (offer)
        return offer.isFree ? { kind: "none" } : { kind: "needs-key", model: offer };
    const slash = ref.indexOf("/");
    const provider = slash > 0 ? runtime.catalog.providers.find((item) => item.id === ref.slice(0, slash)) : undefined;
    if (!provider)
        return { kind: "refused" };
    return mayCharge(provider, ref) ? { kind: "unknown-price", provider, modelId: ref.slice(slash + 1) } : { kind: "none" };
}
/** Full needs its own confirmation only on the host, outside chat-only (no commands run there). */
export function fullConsentNeeded(executor, chatOnly) {
    return executor === "host" && !chatOnly;
}
/**
 * Accept all (spec 2026-12-11): refused in a sandbox session; on the host it needs its own confirmation,
 * every time, outside chat-only, exactly where Full does.
 */
export function acceptAllConsent(executor, chatOnly) {
    if (executor === "sandbox")
        return "refused";
    return fullConsentNeeded(executor, chatOnly) ? "needed" : "none";
}
/** Auto turned on outside the sandbox prints the auto-host notice, every time (not in chat-only). */
export function autoHostNoticeNeeded(mode, executor, chatOnly) {
    return mode === "auto" && executor === "host" && !chatOnly;
}
