/**
 * The browser reads core events through hand-written wire types (src/web/protocol.ts), because it cannot
 * import core modules. Each core type is assigned to its wire type here, so a core change the client
 * would misread fails `pnpm typecheck` (tsc includes tests) and this file.
 */
import { describe, expect, it } from "vitest";
import type { StatusSnapshot } from "../src/agent/service/status.js";
import type { AnswerOrigin, EffortLevel, FileDiff, PermissionMode, ToolResult, TurnSummary } from "../src/agent/types.js";
import type { HostEvent } from "../src/web/hub-events.js";
import type { AnswerOriginWire, EffortWire, FileDiffWire, HostEventWire, PermissionModeWire, StatusWire, ToolResultWire, TurnSummaryWire } from "../src/web/protocol.js";
import type { ActionResult } from "../src/agent/service/action-result.js";
import type { InfoCard } from "../src/agent/service/info-cards.js";
import type { ChangedFile } from "../src/agent/service/session-record.js";
import type { CompactOutcome, ContextFacts, LoopsStatus, SecurityModel, ThoughtView } from "../src/agent/service/session-tools.js";
import type { SessionSummary } from "../src/agent/session-store.js";
import type { UndoPlan } from "../src/agent/undo.js";
import type { ActionResultWire, ChangedFileWire, CompactWire, ContextWire, InfoCardWire, LoopsWire, SecurityWire, SessionSummaryWire, ThoughtWire, UndoPlanWire } from "../src/web/protocol.js";

type Assignable<From, To> = [From] extends [To] ? true : false;

describe("core types fit the client's wire types", () => {
  it("compiles every assignment", () => {
    const checks: readonly true[] = [
      // The meters leave through statusWire (src/web/wire.ts, P76); every other field passes through as is.
      true satisfies Assignable<Omit<StatusSnapshot, "meters">, Omit<StatusWire, "meters">>,
      true satisfies Assignable<AnswerOrigin, AnswerOriginWire>,
      true satisfies Assignable<PermissionMode, PermissionModeWire>,
      true satisfies Assignable<PermissionModeWire, PermissionMode>,
      true satisfies Assignable<EffortLevel, EffortWire>,
      true satisfies Assignable<FileDiff, FileDiffWire>,
      true satisfies Assignable<ToolResult, ToolResultWire>,
      true satisfies Assignable<TurnSummary, TurnSummaryWire>,
      true satisfies Assignable<HostEvent, HostEventWire>,
      // S6 session tools
      true satisfies Assignable<SessionSummary, SessionSummaryWire>,
      true satisfies Assignable<ActionResult, ActionResultWire>,
      true satisfies Assignable<ChangedFile, ChangedFileWire>,
      true satisfies Assignable<UndoPlan, UndoPlanWire>,
      true satisfies Assignable<ContextFacts, ContextWire>,
      true satisfies Assignable<CompactOutcome, CompactWire>,
      true satisfies Assignable<ThoughtView, ThoughtWire>,
      true satisfies Assignable<SecurityModel, SecurityWire>,
      true satisfies Assignable<LoopsStatus, LoopsWire>,
      true satisfies Assignable<InfoCard, InfoCardWire>,
    ];
    expect(checks.every(Boolean)).toBe(true);
  });
});
