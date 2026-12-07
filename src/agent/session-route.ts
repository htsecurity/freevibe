/**
 * A session's fallback chain (A3): the chosen model first, then alternates. The loop registers the part
 * of the chain it still wants as one in-memory gateway route and sends that alias, so the gateway's own
 * failover and benches apply: a benched or rate-limited model is skipped within the same request.
 *
 * The chain is computed once per model and kept; a new session (controller.open) builds a new router.
 */

/** What the loop needs (AgentSessionOptions.route). */
export interface SessionRoute {
  /** The ordered models to try for `model`, `model` itself first (at least one entry). */
  chain(model: string): readonly string[];
  /** Registers `models` as this session's route and returns the alias to send. */
  register(models: readonly string[]): string;
  /** Removes the route (the session closed). */
  release(): void;
}

/** The embedded gateway calls a session route uses. */
export interface RouteRegistry {
  setSessionRoute(alias: string, models: readonly string[]): void;
  clearSessionRoute(alias: string): void;
}

export const SESSION_ROUTE_PREFIX = "freevibe/session-";

let nextRouteId = 1;

/** Each session (subtask children included) gets its own alias, so one never overwrites another's. */
function newAlias(): string {
  const alias = `${SESSION_ROUTE_PREFIX}${nextRouteId}`;
  nextRouteId += 1;
  return alias;
}

/** Each model once, in order, blanks dropped. */
export function uniqueModels(models: readonly (string | undefined)[]): readonly string[] {
  const kept = models.filter((model): model is string => model !== undefined && model.trim() !== "");
  return kept.filter((model, index) => kept.indexOf(model) === index);
}

export function createSessionRoute(registry: RouteRegistry, chainFor: (model: string) => readonly string[]): SessionRoute {
  const alias = newAlias();
  const chains = new Map<string, readonly string[]>();
  return {
    chain(model) {
      const known = chains.get(model);
      if (known !== undefined) return known;
      const chain = uniqueModels([model, ...chainFor(model)]);
      chains.set(model, chain);
      return chain;
    },
    register(models) {
      registry.setSessionRoute(alias, models);
      return alias;
    },
    release() {
      registry.clearSessionRoute(alias);
    },
  };
}
