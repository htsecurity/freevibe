import { liveBlendedPrice, type LiveModelInfo } from "../../providers/live-catalog.js";
import { isPrivateClass, privacyWorse } from "../guards.js";
import type { ModelPrivacyOf, PrivacyInput } from "../model-privacy.js";
import { uniqueModels } from "../session-route.js";
import { optimizeLiveTeam, planModeOf, type LiveRolePreferences } from "./live-scoring.js";

/**
 * The session's fallback chain (A3): the chosen model, then the best coder of a DIFFERENT family (so
 * one vendor's outage or one model's quirks do not take every fallback down with it), then the
 * architect. The alternate is picked by the same optimizer and preferences as /roles, so a free-only
 * user only ever falls back to free models.
 */

/** Routes the user picked for privacy or locality: never widened with cloud alternates, whatever they resolve to. */
const PINNED_ROUTES: ReadonlySet<string> = new Set(["freevibe/agent-local", "freevibe/agent-private"]);

export interface ChainInput extends PrivacyInput {
  readonly model: string;
  readonly liveModels: readonly LiveModelInfo[];
  /** The architect role's model, last in the chain (and the escalation target). */
  readonly architect?: string;
  readonly prefs: LiveRolePreferences;
  /**
   * The chosen model's session window: requests are sized for it, so a fallback whose context is
   * smaller (or unknown) is left out; a mix of 429 and "context too long" would end the turn instead
   * of counting down.
   */
  readonly minContext?: number;
}

/**
 * Sessions whose data stays private: no fallback, no escalation and no cloud advisor, and the request
 * goes out as the model itself (the embedded transport's local checks apply). Pinned: the local and
 * private routes, a model on a local provider, and by the class of its targets (model-privacy.ts) a
 * model whose targets are all local, a route whose targets are all local or no-train, and a model that
 * resolves to no target. A direct no-train `provider/model` is not pinned: it keeps private alternates.
 */
export function isPinnedModel(model: string, localProviders: ReadonlySet<string> = new Set(), privacyOf?: ModelPrivacyOf): boolean {
  if (PINNED_ROUTES.has(model) || localProviders.has(model.split("/", 1)[0] ?? "")) return true;
  const targets = privacyOf?.(model);
  if (targets === undefined) return false;
  if (targets.privacy === undefined || targets.privacy === "local") return true;
  return targets.route && isPrivateClass(targets.privacy);
}

export interface PrivacyGuard {
  /** No other model may serve the session (isPinnedModel). */
  readonly pinned: boolean;
  /** Whether `ref` may serve the session: never a model whose class is worse (guards.ts privacyWorse). */
  readonly allows: (ref: string) => boolean;
}

/** The privacy rule for models that may serve `model`'s session besides itself. */
export function privacyGuard(model: string, input: PrivacyInput): PrivacyGuard {
  if (isPinnedModel(model, input.localProviders, input.privacyOf)) return { pinned: true, allows: () => false };
  const resolve = input.privacyOf;
  const from = resolve?.(model).privacy;
  if (resolve === undefined || from === undefined) return { pinned: false, allows: () => true };
  return { pinned: false, allows: (ref) => !privacyWorse(from, resolve(ref).privacy ?? "unknown") };
}

/** The escalation target for a session on `model`: the architect, unless the session is pinned or it is less private. */
export function escalationTarget(model: string, architect: string | undefined, input: PrivacyInput): string | undefined {
  if (architect === undefined) return undefined;
  return privacyGuard(model, input).allows(architect) ? architect : undefined;
}

const fitsWindow = (minContext: number | undefined) => (m: Pick<LiveModelInfo, "contextLength">): boolean =>
  minContext === undefined || (m.contextLength !== undefined && m.contextLength >= minContext);

/** The maker of a session model: from live data, else the id (`openrouter/nvidia/x` → `nvidia`). */
function vendorOf(model: string, liveModels: readonly LiveModelInfo[]): string | undefined {
  const live = liveModels.find((m) => m.ref === model);
  if (live !== undefined) return live.vendor;
  const parts = model.split("/");
  return parts.length >= 3 ? parts[1] : undefined;
}

/** The best coder among the live models of another family; undefined when none qualifies. */
export function alternateCoder(liveModels: readonly LiveModelInfo[], model: string, prefs: LiveRolePreferences, minContext?: number): string | undefined {
  const vendor = vendorOf(model, liveModels);
  const fits = fitsWindow(minContext);
  const others = liveModels.filter((m) => m.ref !== model && (vendor === undefined || m.vendor !== vendor) && fits(m));
  if (others.length === 0) return undefined;
  return optimizeLiveTeam(others, prefs)?.assignments.coder ?? bestCoder(others, prefs);
}

/** When no whole team can be formed from the other families: the best tool-capable coder among them. */
function bestCoder(models: readonly LiveModelInfo[], prefs: LiveRolePreferences): string | undefined {
  const freeOnly = planModeOf(prefs) === "free-only";
  const usable = models.filter((m) => m.eligible && m.supportsTools && (!freeOnly || m.isFree));
  return [...usable].sort((a, b) => b.coding - a.coding)[0]?.ref;
}

/**
 * The alternates that follow `model` (the model itself is not included). When the best alternate is
 * paid, the best free one of another family follows it: a free session with no ceiling drops paid links
 * at send time (loop.ts chainRest) and must still have a free fallback.
 */
export function fallbackChain(input: ChainInput): readonly string[] {
  const guard = privacyGuard(input.model, input);
  if (guard.pinned) return [];
  const liveModels = input.liveModels.filter((m) => m.ref === input.model || guard.allows(m.ref));
  const alternate = alternateCoder(liveModels, input.model, input.prefs, input.minContext);
  const alternatePaid = liveModels.find((m) => m.ref === alternate)?.isFree === false;
  const freeAlternate = alternatePaid ? alternateCoder(liveModels.filter((m) => m.isFree), input.model, input.prefs, input.minContext) : undefined;
  const architectInfo = liveModels.find((m) => m.ref === input.architect);
  const architectFits = input.minContext === undefined || (architectInfo !== undefined && fitsWindow(input.minContext)(architectInfo));
  const architect = architectFits ? escalationTarget(input.model, input.architect, input) : undefined;
  return [alternate, freeAlternate, architect].filter((ref): ref is string => ref !== undefined && ref !== input.model);
}

/** Advisors of another family worth asking before the advisor role itself. */
const MAX_QUALIFIED_ADVISORS = 2;

export interface AdvisorInput extends PrivacyInput {
  readonly coder: string;
  readonly liveModels: readonly LiveModelInfo[];
  /** The advisor role's model: asked after the qualified ones (it may be weaker than the coder). */
  readonly advisor?: string;
  readonly prefs: LiveRolePreferences;
}

/**
 * Who to ask when the coder loops (A3): models of another family at least as capable as the coder
 * (general capability, the same scale the optimizer uses), cheapest first, then the advisor role.
 * A free-only user only gets free advisors. When the coder is not in the live data, any other family counts.
 * Never an advisor less private than the coder (privacyGuard); a pinned (local or private) coder gets
 * only local advisors, else itself: the loop then asks the same model to reflect, nothing leaves. The
 * same when privacy removed every candidate of an unpinned coder (a direct no-train model with no other
 * no-train family): itself, not [], which would give no advice and no reflection at all.
 */
export function advisorCandidates(input: AdvisorInput): readonly string[] {
  const guard = privacyGuard(input.coder, input);
  if (guard.pinned) return pinnedAdvisors(input);
  const coder = input.liveModels.find((m) => m.ref === input.coder);
  const vendor = vendorOf(input.coder, input.liveModels);
  const freeOnly = planModeOf(input.prefs) === "free-only";
  const ranked = input.liveModels
    .filter((m) => m.ref !== input.coder && m.eligible && (vendor === undefined || m.vendor !== vendor))
    .filter((m) => (!freeOnly || m.isFree) && (coder === undefined || m.general >= coder.general))
    .sort((a, b) => liveBlendedPrice(a) - liveBlendedPrice(b) || b.general - a.general)
    .map((m) => m.ref);
  const qualified = ranked.filter(guard.allows).slice(0, MAX_QUALIFIED_ADVISORS);
  const wanted = uniqueModels([...ranked, input.advisor]).filter((ref) => ref !== input.coder);
  const kept = uniqueModels([...qualified, input.advisor]).filter((ref) => ref !== input.coder && guard.allows(ref));
  return kept.length === 0 && wanted.length > 0 ? [input.coder] : kept;
}

/** A pinned coder's advisors: the local ones among the advisor role and the live models, else the coder itself. */
function pinnedAdvisors(input: AdvisorInput): readonly string[] {
  const resolve = input.privacyOf;
  const local = resolve === undefined
    ? []
    : uniqueModels([input.advisor, ...input.liveModels.map((m) => m.ref)]).filter((ref) => ref !== input.coder && resolve(ref).privacy === "local");
  return local.length > 0 ? local : [input.coder];
}
