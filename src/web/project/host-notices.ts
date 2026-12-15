/**
 * The once-per-project notices of a web project (web spec P04, P70, P71), with the TUI's rules and words:
 * - `privacy-once`: the first answer from a provider of a class that warns (privacyNoticeOnce's key:
 *   provider and class), with PRIVACY_NOTICE_COPY;
 * - `outside-computer`: the first web tool on the host (the TUI's #webWarned);
 * - `host-network`: the first `!` on the host whose command uses the network (the TUI's #shellNetWarned).
 * Like the TUI's flags they last as long as the open project (a new or resumed session does not repeat
 * them). Each notice is published a microtask after the event that caused it, so it follows that frame.
 */
import {isAcpAgent,acpName} from "../../direct/acp-types.js";
import { OUTSIDE_COMPUTER_NOTICE, privacyNoticeText } from "../../agent/service/copy-notices.js";
import type { ServiceNotice } from "../../agent/service/service-event.js";
import type { AgentEvent } from "../../agent/types.js";

export interface HostNoticesDeps {
  readonly publish: (notice: ServiceNotice) => void;
  /** Whether commands run on the host now (S9 adds the sandbox). */
  readonly onHost: () => boolean;
}

export interface HostNotices {
  /** A raw core event of the session. */
  observe(event: AgentEvent): void;
  /** A `!` command ran; `network` from its classification. */
  shellRan(network: boolean): void;
}

const WEB_TOOLS = new Set(["web_search", "web_fetch"]);

export function createHostNotices(deps: HostNoticesDeps): HostNotices {
  let privacySeen: ReadonlySet<string> = new Set();
  let webWarned = false;
  let shellWarned = false;
  const later = (notice: ServiceNotice): void => queueMicrotask(() => deps.publish(notice));

  return {
    observe(event) {
      if (event.type === "answer") {
        const provider = event.origin.provider;
        const key = `${provider ?? ""}\u0000${event.privacy}`;
        const client=isAcpAgent(provider)?acpName(provider):provider==="claude"?"Claude Code":provider==="codex"?"Codex":undefined;
        const text = provider === undefined ? undefined : client&&event.privacy==="unknown"?{
          es:client+" puede guardar tus mensajes. No se pudo confirmar tu configuración de privacidad.",
          en:client+" may retain your messages. Your privacy settings could not be verified.",
        }:privacyNoticeText(client??provider, event.privacy);
        if (provider === undefined || text === undefined || privacySeen.has(key)) return;
        privacySeen = new Set([...privacySeen, key]);
        later({ kind: "privacy-once", text, provider });
        return;
      }
      if (event.type === "tool-end" && !webWarned && event.name !== undefined && WEB_TOOLS.has(event.name) && deps.onHost()) {
        webWarned = true;
        later({ kind: "outside-computer", text: OUTSIDE_COMPUTER_NOTICE });
      }
    },
    shellRan(network) {
      if (!network || shellWarned || !deps.onHost()) return;
      shellWarned = true;
      later({ kind: "host-network", text: OUTSIDE_COMPUTER_NOTICE });
    },
  };
}
