/**
 * The S8 page formatters, rendered in both languages without a DOM (usage meters moved to
 * web-usage-format.test.ts): the saved-key note with its latency and OpenRouter credit (S8-R1-09, §9.2 step 4), and
 * the Probar verdicts, where a 429 reads "Limitado" (S8-R1-10, §9.5).
 */
import { describe, expect, it } from "vitest";
import { savedKeyText, verdictKey } from "../web/admin-format.js";
import { translate, type Lang, type MessageKey } from "../web/i18n-strings.js";

const tr = (lang: Lang) => (key: MessageKey, vars?: Readonly<Record<string, string | number>>): string => translate(lang, key, vars);

describe("the saved-key note (§9.2 step 4)", () => {
  it("a proven key shows the latency and OpenRouter's credit lines", () => {
    const text = savedKeyText("OpenRouter", { verdict: "ok", proven: true, ms: 320, restart: "now", credit: { limitUsd: 20, remainingUsd: 12.5, usageUsd: 7.5, isFreeTier: true } }, tr("es"));
    expect(text).toBe("✓ OpenRouter conectada y verificada (320 ms). Saldo de la clave: quedan $12.50 de $20.00 · gastado $7.50. Cuenta gratis: solo modelos gratis y con un límite diario más bajo. Añade saldo para usar modelos de pago.");
    expect(savedKeyText("OpenRouter", { verdict: "ok", proven: true, ms: 320, restart: "now", credit: { limitUsd: null } }, tr("en"))).toBe("✓ OpenRouter connected and verified (320 ms). Key credit: no limit on this key.");
  });

  it("an accepted key the provider does not prove is not called verified; an unreachable one says so", () => {
    expect(savedKeyText("BETA", { verdict: "ok", proven: false, ms: 40, restart: "now" }, tr("es"))).toContain("lista sus modelos sin clave");
    expect(savedKeyText("BETA", { verdict: "ok", proven: false, ms: 40, restart: "now" }, tr("es"))).not.toContain("verificada");
    expect(savedKeyText("BETA", { verdict: "unreachable", proven: false, ms: 0, restart: "now" }, tr("es"))).toBe("Clave de BETA guardada. BETA no ha respondido, así que no he podido comprobarla.");
  });

  it("a key saved from «Conectar OpenRouter y activar» says what became of the model (§8.4 step 5, J2)", () => {
    const saved = { verdict: "ok", proven: true, ms: 5, restart: "now" } as const;
    expect(savedKeyText("OpenRouter", { ...saved, consent: "switched" }, tr("es"))).toBe("✓ OpenRouter conectada y verificada (5 ms). El proyecto ya usa el modelo que elegiste.");
    expect(savedKeyText("OpenRouter", { ...saved, consent: "expired" }, tr("es"))).toBe("✓ OpenRouter conectada y verificada (5 ms). La activación del modelo caducó: elígelo otra vez en Modelo.");
    expect(savedKeyText("OpenRouter", { ...saved, consent: "unavailable" }, tr("es"))).toBe("✓ OpenRouter conectada y verificada (5 ms). No he podido activar el modelo: elígelo otra vez en Modelo.");
    expect(savedKeyText("OpenRouter", { ...saved, consent: "switched" }, tr("en"))).toBe("✓ OpenRouter connected and verified (5 ms). The project now uses the model you chose.");
    expect(savedKeyText("OpenRouter", saved, tr("es"))).not.toContain("Modelo");
  });

  it("a key saved while a task runs says when it applies", () => {
    expect(savedKeyText("BETA", { verdict: "ok", proven: true, ms: 5, restart: "after-turn" }, tr("es"))).toContain("Las claves nuevas se aplicarán al terminar esta tarea.");
  });
});

describe("Probar verdicts (§9.5)", () => {
  it("a rate-limited provider reads Limitado, not Error", () => {
    expect(tr("es")(verdictKey("rate_limited"))).toBe("Limitado");
    expect(tr("en")(verdictKey("rate_limited"))).toBe("Rate-limited");
    expect(tr("es")(verdictKey("something-new"))).toBe("Error");
  });
});
