import type { WorkBoard } from "../../direct/work-types.js";
import type { Localized } from "../../catalog/schema.js";
import type { SandboxEvent } from "../sandbox/types.js";
import type { AgentEvent } from "../types.js";
import type { InfoCard } from "./info-cards.js";
import type { HelpCommandId } from "./parity.js";
import type { PendingPrompt } from "./prompt-broker.js";
import type { StatusSnapshot } from "./status.js";

/**
 * What the service streams to its clients (web spec §2.7, D26): every core event wrapped as
 * `{type:"agent"}`, text released by TextHoldBack as `{type:"text"}`, and the service's own events.
 * Every frame passes redactEvent first (event-pipeline.ts, SC-13).
 *
 * `prompt-open` carries the broker's PendingPrompt (S3); like every frame it is redacted, so a client
 * renders danger from `card.tone`, which the service computed from the raw request. `ui-open` (PanelId)
 * and `card` (InfoCard) joined in S6; the exhaustive redaction fixtures (tests/service-redact-event.test.ts)
 * hold one each.
 */

/**
 * Every core event except text deltas, which reach clients only through TextHoldBack. A `reasoning`
 * event's `text` is held back too (event-pipeline.ts): its frames carry the released part, if any.
 */
export type AgentEventWire = Exclude<AgentEvent, { readonly type: "text" }>;

export type ActivityKind = "turn" | "compact" | "plan" | "advisor" | "shell" | "sandbox-open" | "restart" | "undo" | "session" | "sandbox-exit" | "sandbox-network";

export type ServiceNoticeKind =
  | "auto-host" | "full-on" | "after-sandbox" | "grants-cleared" | "host-network" | "outside-computer"
  | "privacy-once" | "restart-pending" | "spanish-offer" | "handoff";

/** A service notice: its kind and the words both clients show (copy.ts). */
export interface ServiceNotice {
  readonly kind: ServiceNoticeKind;
  readonly text: Localized;
  /** privacy-once: the provider it names. */
  readonly provider?: string;
}

/** One queued type-ahead item as clients show it. */
export interface QueuedItemView {
  /** Opaque random id a client removes it by (§2.4). */
  readonly id: string;
  readonly text: string;
}

export type ServiceEvent =
  | { readonly type: "agent"; readonly event: AgentEventWire }
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "user-message"; readonly text: string; readonly clientMsgId?: string; readonly during?: "sent"|"received"; readonly after?:number; readonly imageCount?: number; readonly blockCount?: number }
  | { readonly type: "status"; readonly status: StatusSnapshot }
  | { readonly type: "activity"; readonly kind: ActivityKind; readonly state: "start" | "end" }
  | { readonly type: "prompt-open"; readonly prompt: PendingPrompt }
  | { readonly type: "prompt-closed"; readonly id: string; readonly value: string; readonly by: "client" | "cancel" | "expired" }
  | { readonly type: "notice"; readonly notice: ServiceNotice }
  | { readonly type: "sandbox-progress"; readonly event: SandboxEvent }
  | { readonly type: "shell-output"; readonly command: string; readonly output: string; readonly sentToModel: boolean; readonly where: "host" | "sandbox" }
  | { readonly type: "queue"; readonly items: readonly QueuedItemView[] }
  /** Queued input back as one draft: after an unfinished turn, or (F15) from a host `!` typed before a write. */
  | { readonly type: "held-draft"; readonly text: string; readonly reason?: "unfinished" | "shell-after-write" | "steer-refused" | "steer-unknown" }
  | { readonly type: "info"; readonly work?:WorkBoard; readonly narration?:true|"inline"; readonly text: Localized; readonly tone: "ok" | "warn" | "error" }
  | { readonly type: "action"; readonly kind: "open-keys"; readonly suggestions: readonly string[] }
  | { readonly type: "action"; readonly kind: "connect"; readonly provider: string; readonly consentId: string }
  /** «Elegir otro modelo…» on a failure card: the turn stops and the clients open /modelo. */
  | { readonly type: "action"; readonly kind: "open-models" }
  | { readonly type: "session-opened"; readonly id: string; readonly resumed: boolean; readonly handoff?: Localized }
  /** The client must refetch /state. */
  | { readonly type: "reset" }
  /**
   * A typed slash command that opens a panel (S6, D8); `arg` is the typed argument, if any; `clientMsgId` is
   * the sending composer's id for the command, so only that tab follows it, however long it was queued (S6-R1-09).
   */
  | { readonly type: "ui-open"; readonly panel: PanelId; readonly arg?: string; readonly clientMsgId?: string }
  /** A typed slash command answered with an info card (S6, D8). */
  | { readonly type: "card"; readonly card: InfoCard };

/**
 * What a `ui-open` asks a client to open (S6): the slash command's own id, whose panel the client knows
 * (a client without that panel yet says so), or the palette for a bare `/`.
 */
export type PanelId = HelpCommandId | "palette";

/** A numbered frame (§2.7): `seq` grows by one per frame of a project; `at` is the server clock. */
export interface SeqEvent {
  readonly seq: number;
  readonly at: number;
  readonly session?: string;
  readonly e: ServiceEvent;
}
