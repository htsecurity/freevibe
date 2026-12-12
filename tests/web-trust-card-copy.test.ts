/**
 * The first card after `freevibe web <folder>` (audit a2#4): in a browser tab it must not speak terminal
 * (slash commands, Quit). The terminal keeps its own wording; the privacy warning stays in both.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { chatOnlyCard, trustFolderCard, type TrustFolderFacts } from "../src/agent/service/cards-confirm.js";

const KILO: TrustFolderFacts = { keyless: { name: "Kilo AI Gateway", hourlyLimit: 200, sharedNetwork: true, mayTrain: true } };
const lines = (card: ReturnType<typeof trustFolderCard>, lang: "en" | "es"): string[] => card.body.map((line) => line[lang]);
const labels = (card: ReturnType<typeof trustFolderCard>, lang: "en" | "es"): string[] => card.options.map((option) => option.label[lang]);

describe("trust card wording in the web panel (a2#4)", () => {
  it("names Settings instead of slash commands, in English and Spanish", () => {
    const card = trustFolderCard(KILO, "web");
    expect(lines(card, "en")).toEqual([
      "freevibe will read files here and ask before editing or running commands.",
      "Ready out of the box with Kilo AI Gateway (up to 200 requests per hour, shared with your network). You can add your own AI key later in Settings → Providers.",
      "Free Kilo AI Gateway may keep your messages. For private code, use local AI (Settings → Local AI).",
    ]);
    expect(lines(card, "es")).toEqual([
      "freevibe leerá archivos aquí y te pedirá permiso antes de editar o ejecutar comandos.",
      "Listo para empezar gratis con Kilo AI Gateway (hasta 200 peticiones por hora, compartidas con tu red). Puedes añadir tu propia clave más adelante en Ajustes → Proveedores.",
      "Kilo AI Gateway gratis puede guardar tus mensajes. Para código privado, usa la IA local (Ajustes → IA local).",
    ]);
  });

  it("no web variant mentions a slash command, with or without a provider or a local model", () => {
    for (const facts of [KILO, {}, { localSuggestion: "qwen3:8b" }] satisfies TrustFolderFacts[]) {
      const card = trustFolderCard(facts, "web");
      for (const lang of ["en", "es"] as const) expect(lines(card, lang).join("\n"), JSON.stringify(facts)).not.toMatch(/\/(apis|connect|conectar|local)\b/u);
    }
  });

  it("the second option is 'Not now', not 'Quit': a browser tab has nothing to quit", () => {
    expect(labels(trustFolderCard(KILO, "web"), "en")).toEqual(["Yes, trust this folder and start", "Not now"]);
    expect(labels(trustFolderCard(KILO, "web"), "es")).toEqual(["Sí, confiar en esta carpeta y empezar", "Ahora no"]);
    expect(labels(chatOnlyCard("web"), "es")[1]).toBe("Ahora no");
    // The values the gate decides on do not change.
    expect(trustFolderCard(KILO, "web").options.map((option) => option.value)).toEqual(["trust", "exit"]);
    expect(trustFolderCard(KILO, "web").cancelValue).toBe("exit");
  });

  it("the privacy warning is kept when the free provider may keep the messages", () => {
    expect(lines(trustFolderCard(KILO, "web"), "en").join(" ")).toContain("may keep your messages");
    expect(lines(trustFolderCard(KILO, "web"), "es").join(" ")).toContain("puede guardar tus mensajes");
  });

  it("the terminal keeps its wording", () => {
    expect(lines(trustFolderCard(KILO), "en").join(" ")).toContain("Add other AI services anytime with /connect.");
    expect(labels(trustFolderCard(KILO), "en")[1]).toBe("Quit");
    expect(labels(chatOnlyCard(), "es")[1]).toBe("Salir");
  });

  it("the web folder gate asks with the web wording", () => {
    const gate = readFileSync(join(import.meta.dirname, "..", "src", "web", "folder-gate.ts"), "utf8");
    expect(gate).toMatch(/trustFolderCard\(await deps\.trustFacts\(\), "web"\)/u);
    expect(gate).toMatch(/chatOnlyCard\("web"\)/u);
  });
});
