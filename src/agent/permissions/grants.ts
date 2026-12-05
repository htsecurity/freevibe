/**
 * Session grants (spec §5.2): "Sí, y no volver a preguntar por «…» en esta sesión". In memory only,
 * listed and revocable with /permisos.
 *
 * The key is the exact command after trimming and collapsing runs of plain spaces. A command with any
 * invisible character (every control, newline and tab included, A15.4) has no key at all: it is never
 * granted and never matches a grant, so `npm\ntest` can never ride on a grant for `npm test`. Only
 * U+0020 is collapsed; other spaces (a no-break space) stay part of the key.
 */
import { hasInvisible } from "../../lib/sanitize.js";

export interface GrantStore {
  has(command: string): boolean;
  /** False when the command cannot be a grant key. The caller decides grantability (policy.grantFromDecision). */
  add(command: string): boolean;
  revoke(command: string): boolean;
  /** A snapshot, in the order the grants were made. */
  list(): readonly string[];
  clear(): void;
}

const SPACE_RUN = / {2,}/g;
/** Only U+0020: String.prototype.trim would also drop a no-break space, which the shell keeps in the word. */
const EDGE_SPACES = /^ +| +$/g;

/** The grant key, or undefined when the command can never be granted. */
export function grantKey(command: string): string | undefined {
  if (hasInvisible(command)) return undefined;
  const key = command.replace(EDGE_SPACES, "").replace(SPACE_RUN, " ");
  return key.length > 0 ? key : undefined;
}

export function createGrantStore(): GrantStore {
  let grants: readonly string[] = [];
  return {
    has: (command) => {
      const key = grantKey(command);
      return key !== undefined && grants.includes(key);
    },
    add: (command) => {
      const key = grantKey(command);
      if (key === undefined) return false;
      if (!grants.includes(key)) grants = [...grants, key];
      return true;
    },
    revoke: (command) => {
      const key = grantKey(command);
      if (key === undefined || !grants.includes(key)) return false;
      grants = grants.filter((grant) => grant !== key);
      return true;
    },
    list: () => grants,
    clear: () => {
      grants = [];
    },
  };
}
