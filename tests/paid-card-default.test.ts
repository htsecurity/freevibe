/**
 * §8.4 defaults of the shared paid cards (S7-R1-05): a paid or unknown-price consent preselects Cancelar, so a
 * stray Enter never spends; "Conectar OpenRouter y activar" (step 5, bold in the spec) stays the default of
 * the connect card, since it only opens Conectar and nothing switches before a key is saved.
 */
import { describe, expect, it } from "vitest";
import { paidModelCard, unknownPriceCard } from "../src/agent/service/cards.js";

const FACTS = { model: "Claude Sonnet", inputPrice: "$3.00", outputPrice: "$15.00", provider: "OpenRouter", needsConnect: false } as const;

describe("paid card defaults (§8.4)", () => {
  it("paid and unknown-price consents preselect Cancelar", () => {
    expect(paidModelCard(FACTS).defaultValue).toBe("cancel");
    expect(unknownPriceCard({ modelId: "x/y", provider: "OpenRouter" }).defaultValue).toBe("cancel");
  });

  it("the connect-and-activate card keeps Conectar first and preselected", () => {
    const card = paidModelCard({ ...FACTS, needsConnect: true });
    expect(card.defaultValue).toBe("activate");
    expect(card.options[0]?.value).toBe("activate");
    expect(card.cancelValue).toBe("cancel");
  });
});
