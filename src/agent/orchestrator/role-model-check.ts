/**
 * Whether a model a person names for a role (`/roles reviewer <model>`, the web Roles page) is one freevibe
 * could run. `/roles reviewer bogus/does-not-exist` used to be saved, listed with an invented $1/$3 price
 * and silently replaced by another model when the role ran.
 *  - `ok`: `auto`, one of freevibe's routes or gateway aliases, or a model the live list or the catalog has;
 *    also a model of a known API whose list is not here (offline): it cannot be checked, so it is taken.
 *  - `unknown`: no API freevibe knows could serve it (a typo, a made-up provider, a bare name).
 *  - `unlisted`: its API is known and its list is here but does not show the name. Lists can hide models,
 *    so the caller saves it with a warning instead of refusing.
 */
import { routeCandidates, type TargetContext } from "../../gateway/targets.js";
import type { LiveModelInfo } from "../../providers/live-catalog.js";
import { isAgentRoute } from "../gateway/agent-routes.js";
import { availableModelRefs } from "./roles.js";

export type RoleModelCheck =
  | { readonly kind: "ok" }
  | { readonly kind: "unknown" }
  | { readonly kind: "unlisted"; readonly provider: string };

export function checkRoleModel(model: string, live: readonly Pick<LiveModelInfo, "ref" | "providerId">[], runtime: TargetContext): RoleModelCheck {
  if (model === "auto" || isAgentRoute(model)) return { kind: "ok" };
  if (live.some((item) => item.ref === model)) return { kind: "ok" };
  // One of the gateway's own aliases (freevibe/coder, freevibe/fast…): it picks the model itself.
  if (routeCandidates(model, runtime) !== undefined) return { kind: "ok" };
  if (availableModelRefs(runtime).some((item) => item.ref === model)) return { kind: "ok" };
  const provider = runtime.catalog.providers.find((item) => model.startsWith(`${item.id}/`) && model.length > item.id.length + 1);
  if (provider === undefined) return { kind: "unknown" };
  return live.some((item) => item.providerId === provider.id) ? { kind: "unlisted", provider: provider.name } : { kind: "ok" };
}
