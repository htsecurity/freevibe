/** A plan is created by the web session, never decoded from a model name or persisted in run.json.
 * Accounts use the same managed JSON tools as a project. No native client tools, team or fallback. */
import type { Redactor, Transport } from "../agent/types.js";
import { projectTransport } from "../direct/project-agent.js";
import { modelId } from "../direct/model-types.js";
import type { Reviewer } from "../guardian/reviewer.js";

export interface ArenaAccount {
  readonly who: Reviewer;
  readonly id: string;
  readonly enabled: () => Promise<boolean>;
}
export type ArenaAccounts = ReadonlyMap<string, ArenaAccount>;

export function accountRef(who: Reviewer, id: string): string {
  return `account/${who}/${id}`;
}

export function exactAccount(id: string): boolean {
  return modelId.test(id) && !/^(?:auto|default|latest|opus|sonnet|haiku|best|recommended)$/u.test(id);
}

export function verifiedAccount(ref: string, accounts?: ArenaAccounts): ArenaAccount | undefined {
  const match = accounts?.get(ref);
  return match && (match.who === "claude" || match.who === "codex") && exactAccount(match.id)
    && accountRef(match.who, match.id) === ref ? match : undefined;
}

/** projectTransport identifies the caller as (client, full requested ref). Store that exact
 * selection in the usual Arena (provider, model) format. Never disguise a different origin. */
export function accountTransport(plan: ArenaAccount, root: string, redactor: Redactor, spanish: boolean): Transport {
  const { who, id, enabled } = plan;
  const ref = accountRef(who, id);
  const managed = projectTransport({ who, enabled, model: { id }, permission: "ask" }, root, s => redactor.redact(s), spanish);
  return {
    async *send(request, signal) {
      if (request.model !== ref || !exactAccount(id)) {
        yield { type: "error", error: { kind: "http", status: 400, message: spanish ? "Modelo de cuenta no válido." : "Invalid account model." } };
        return;
      }
      for await (const event of managed.send(request, signal)) {
        if (event.type === "served" && event.provider === who && event.model === ref) {
          yield { type: "served", provider: "account", model: `${who}/${id}` };
        } else yield event;
      }
    },
  };
}
