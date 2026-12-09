/**
 * P72: every agent Notice kind gets the TUI's tone in the web (turn.ts noticeLines): muted information for
 * pruned, retrying, landing and fork-tool-call; red for sandbox-lost; amber for the rest; provider-switch is
 * amber only when the new provider is worse for privacy. Service notices keep their own information tone.
 */
import { describe, expect, it } from "vitest";
import { AGENT_NOTICE_KINDS, noticeTone, serviceNoticeTone } from "../web/project/notice-tone.js";

describe("notice tones", () => {
  it("covers the 17 agent notice kinds of the parity row, plus the fork-tool-call line", () => {
    expect([...AGENT_NOTICE_KINDS].sort()).toEqual([
      "advisor-unavailable", "chat-only", "context-full", "escalated", "fork-tool-call", "landing", "length-cut", "loop-detected", "near-quota",
      "no-tools-used", "premium-window", "provider-switch", "pruned", "retrying", "sandbox-lost", "silent-truncation", "suggest-model-switch", "waiting",
    ]);
  });

  it("matches the TUI's tone per kind", () => {
    const tones = Object.fromEntries([...AGENT_NOTICE_KINDS].map((kind) => [kind, noticeTone({ kind })]));
    expect(tones).toMatchObject({ pruned: "info", retrying: "info", landing: "info", "fork-tool-call": "info", "sandbox-lost": "error", waiting: "warn", "no-tools-used": "warn", "context-full": "warn", "chat-only": "warn" });
    expect(noticeTone({ kind: "provider-switch", privacyWorse: false })).toBe("info");
    expect(noticeTone({ kind: "provider-switch", privacyWorse: true })).toBe("warn");
    expect(noticeTone({ kind: "something-new" })).toBe("warn");
  });

  it("keeps service notices as information unless they warn", () => {
    expect(serviceNoticeTone("handoff")).toBe("info");
    expect(serviceNoticeTone("auto-host")).toBe("warn");
  });
});
