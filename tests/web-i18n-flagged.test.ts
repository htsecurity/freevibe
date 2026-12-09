/**
 * UI-04: in Spanish, "marcar" means ticking a file on the apply card, so the flagged group (a safety
 * decision: hooks, manifests, install scripts) is named with another word, "señalado", everywhere the
 * card shows it, in the web and in the TUI card alike.
 */
import { describe, expect, it } from "vitest";
import { SANDBOX_ES } from "../web/i18n-sandbox.js";
import { SANDBOX_PANEL_ES } from "../web/i18n-sandbox-panel.js";
import { sandboxApplyReviewCard } from "../src/agent/service/cards-sandbox.js";

const FLAGGED_WEB = ["applyFlagged", "applyOptFlagged", "applyOptFlaggedOne", "applyOptFlaggedNone"] as const;

describe("the Spanish flagged group is never 'marcado' (UI-04)", () => {
  it("web apply card", () => {
    for (const key of FLAGGED_WEB) expect({ key, text: SANDBOX_ES[key] }).toEqual({ key, text: expect.stringMatching(/señalad/iu) });
    for (const key of FLAGGED_WEB) expect({ key, text: SANDBOX_ES[key] }).not.toEqual({ key, text: expect.stringMatching(/marcad/iu) });
    expect(SANDBOX_PANEL_ES.sbxGroupFlagged).toBe("señalado");
  });

  it("the card the TUI and the web wire share", () => {
    const card = sandboxApplyReviewCard({ blocked: 0, flagged: 2, code: 1, media: 0, deleted: 0 });
    const text = JSON.stringify(card);
    expect(text).toContain("Señalados (2)");
    expect(text).not.toMatch(/[Mm]arcados \(/u);
  });
});
