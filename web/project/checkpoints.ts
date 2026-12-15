import type { GuardianState, Rule } from "../guardian/protocol.js";

type Indicator = { path: string; rule: Rule };
export interface Checkpoint {
  time: number;
  revision: number;
  total: number;
  count: number;
  partial: boolean;
  location: string;
  signals: Indicator[];
  firstSeen: Indicator[];
  returned: Indicator[];
  missing: Indicator[];
}

const key = (item: Indicator): string => JSON.stringify([item.path, item.rule]);
const keys = (mark:Checkpoint): Set<string> => new Set(mark.signals.map(key));

/** Compare a rule per file, never raw snippets. A moved line is not a new problem.
 * Incomplete reads cannot establish that a previous warning disappeared.
 */
export function checkpoint(state: GuardianState, previous: readonly Checkpoint[] = []): Checkpoint {
  const current = new Map<string,Indicator>();
  for (const {path, rule} of state.findings) current.set(key({path,rule}),{path,rule});
  const signals = Array.from(current.values());
  const history = previous.map(keys);
  const firstSeen: Indicator[] = [], returned: Indicator[] = [], missing: Indicator[] = [];
  for (const item of signals) {
    const id = key(item);
    const seen = history.findIndex(active => active.has(id));
    if (seen === -1) firstSeen.push(item);
    else if (seen > 0 && previous.slice(0,seen).some(mark => !mark.partial)) returned.push(item);
  }
  const last = previous[0];
  if (!state.partial && last && !last.partial) {
    for (const item of last.signals) if (!current.has(key(item))) missing.push(item);
  }
  const first = state.findings[0];
  const location = first ? first.path + (first.line ? ":" + first.line : "") : state.changes[0]?.path ?? "";
  return { time:Date.now(), revision:state.revision, total:state.total, count:state.findings.length,
    partial:state.partial, location, signals, firstSeen, returned, missing };
}
