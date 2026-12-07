/**
 * USAGE-LOCAL-COPY: the /uso row of the local provider promises «no sale de tu ordenador» only when the
 * model really is local. With a `:cloud` local model (or a `:cloud` model that answered last) it says it
 * leaves the computer, in the footer's own words.
 */
import { afterAll, describe, expect, it } from "vitest";
import { usagePanelLines, type UsageRow } from "../src/app/views/usage-panel.js";
import { getLang, setLang } from "../src/lib/lang.js";
import type { UsageEvent } from "../src/usage/types.js";
import { buildProviderUsage } from "../src/usage/view.js";
import { MINUTE, NOW, plain, provider, viewContext, ZONE } from "./app-views-fixtures.js";

const before = getLang();
afterAll(() => setLang(before));

function ollamaRow(localModel: string, served?: string): UsageRow {
  const events: UsageEvent[] = [
    { v: 1, k: "req", t: NOW - 10 * MINUTE, src: "app", p: "ollama", m: localModel, o: "ok", pt: 1000, ct: 100 },
    ...(served === undefined ? [] : [{ v: 1, k: "tok", t: NOW - 9 * MINUTE, p: "ollama", m: localModel, served, pt: 1000, ct: 100 } as const]),
  ];
  const usage = buildProviderUsage({
    provider: provider("ollama"), availability: { available: true, baseUrl: "http://127.0.0.1:11434/v1", apiKey: undefined }, hasKey: true,
    cooldowns: [], events, daily: [], now: NOW, timeZone: ZONE, local: { running: true, model: localModel },
  });
  return { usage, provider: provider("ollama") };
}

const text = (row: UsageRow, lang: "es" | "en"): string => {
  setLang(lang);
  return plain(usagePanelLines([row], viewContext(120, lang, false))).join("\n");
};

describe("USAGE-LOCAL-COPY", () => {
  it("a truly local model keeps «no sale de tu ordenador»", () => {
    expect(text(ollamaRow("qwen3.5:latest"), "es")).toContain("sin límite · no sale de tu ordenador");
    expect(text(ollamaRow("qwen3.5:latest"), "en")).toContain("no limit · doesn't leave your computer");
  });

  it("a ':cloud' local model says it leaves the computer", () => {
    const es = text(ollamaRow("gpt-oss:120b-cloud"), "es");
    expect(es).not.toContain("no sale de tu ordenador");
    expect(es).toContain("Ollama Cloud: sale de tu ordenador");
    expect(text(ollamaRow("gpt-oss:120b-cloud"), "en")).toContain("Ollama Cloud: leaves your computer");
  });

  it("a ':cloud' model that answered last, with a local model configured, drops the claim too", () => {
    const es = text(ollamaRow("qwen3.5:latest", "gpt-oss:120b-cloud"), "es");
    expect(es).not.toContain("no sale de tu ordenador");
    expect(es).toContain("Ollama Cloud: sale de tu ordenador");
  });
});
