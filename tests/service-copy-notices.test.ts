/**
 * S2-R1-03 (web spec §1.2 copy.ts, §11 S2, P70–P72): the notice texts live in the shared copy. noticeText
 * gives every one of the 18 core Notice kinds a filled Localized for the web, with the TUI's own words;
 * the privacy-once and outside-computer texts are shared too, and the TUI keeps no inline copy of them.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import * as copy from "../src/agent/service/copy.js";
import type { Notice } from "../src/agent/types.js";
import { getLang, setLang } from "../src/lib/lang.js";
import type { PrivacyClass } from "../src/usage/types.js";
import { noticeLines, privacyNoticeLines } from "../src/app/views/turn.js";
import { NOW, ORIGIN, plain, viewContext, ZONE } from "./app-views-fixtures.js";

const PLACEHOLDER = /\{\w+\}/u;

/** One notice per kind (a Record, so a new kind fails to compile until it is listed). */
const BY_KIND: Readonly<Record<Notice["kind"], Notice>> = {
  "no-tools-used": { kind: "no-tools-used", provider: "kilo", served: "reflection/beam-contributor" },
  "suggest-model-switch": { kind: "suggest-model-switch" },
  pruned: { kind: "pruned", messages: 12 },
  "silent-truncation": { kind: "silent-truncation" },
  "provider-switch": { kind: "provider-switch", from: ORIGIN, to: { provider: "groq", model: "openai/gpt-oss-120b", served: "openai/gpt-oss-120b" }, privacyWorse: true },
  "near-quota": { kind: "near-quota", provider: "kilo", used: 1_160, limit: 2_000, window: "última hora", shared: true },
  "chat-only": { kind: "chat-only" },
  "length-cut": { kind: "length-cut", calls: 2 },
  retrying: { kind: "retrying", reason: "context" },
  "context-full": { kind: "context-full", estimate: 20_000, limit: 16_384 },
  waiting: { kind: "waiting", until: NOW + 23 * 60_000, reason: "shared-hour" },
  landing: { kind: "landing" },
  "sandbox-lost": { kind: "sandbox-lost", reason: "vm-changed" },
  "loop-detected": { kind: "loop-detected", loopKind: "repeat", summary: "read_file a.ts x3", advisorUsed: "deepseek/r1" },
  "premium-window": { kind: "premium-window", promptTokens: 120_000, costUsd: 0.42, stepCapUsd: 0.05 },
  "advisor-unavailable": { kind: "advisor-unavailable", reason: "429", fallback: "kimi-k2" },
  escalated: { kind: "escalated", from: "kilo-auto/free", to: "glm-4.6", reason: "loop" },
  "fork-tool-call": { kind: "fork-tool-call", fork: "summary", action: "text" },
};

const EXTRA: readonly Notice[] = [
  { kind: "no-tools-used", provider: "kilo" },
  { kind: "provider-switch", from: ORIGIN, to: { provider: "groq", model: "m" }, privacyWorse: false },
  { kind: "near-quota", provider: "kilo", used: 1, limit: 2, window: "hour", shared: false },
  { kind: "retrying", reason: "empty" },
  { kind: "retrying", reason: "stream_broken" },
  { kind: "retrying", reason: "stall" },
  { kind: "context-full" },
  { kind: "waiting", until: NOW, reason: "pace" },
  { kind: "waiting", until: NOW, reason: "bench" },
  { kind: "waiting", until: NOW, reason: "quota" },
  { kind: "loop-detected", loopKind: "repeat", summary: "s" },
  { kind: "advisor-unavailable", reason: "empty" },
  ...(["docker-error", "inspect-mismatch", "engine-changed", "vm-stopped", "timeout"] as const).map((reason): Notice => ({ kind: "sandbox-lost", reason })),
  ...(["repeat", "empty", "malformed"] as const).map((reason): Notice => ({ kind: "escalated", from: "a", to: "b", reason })),
  ...(["retry", "no-tools", "not-run"] as const).map((action): Notice => ({ kind: "fork-tool-call", fork: "wrap-up", action })),
];

const ALL = [...Object.values(BY_KIND), ...EXTRA];
const oneLine = (text: string): string => text.replace(/\s+/gu, " ").trim();

describe("noticeText (S2-R1-03)", () => {
  const lang = getLang();
  afterAll(() => setLang(lang));

  it("fills every notice in both languages, with no placeholder left", () => {
    for (const notice of ALL) {
      const text = copy.noticeText(notice, ZONE);
      expect(text.es.trim(), JSON.stringify(notice)).not.toBe("");
      expect(text.en.trim(), JSON.stringify(notice)).not.toBe("");
      expect(text.es, JSON.stringify(notice)).not.toMatch(PLACEHOLDER);
      expect(text.en, JSON.stringify(notice)).not.toMatch(PLACEHOLDER);
    }
  });

  it("says exactly what the TUI prints, in es and en", () => {
    for (const language of ["es", "en"] as const) {
      const ctx = viewContext(400, language, false);
      for (const notice of ALL) {
        const tui = oneLine(plain(noticeLines(notice, ctx)).join(" "));
        expect(tui, JSON.stringify(notice)).toContain(oneLine(copy.noticeText(notice, ZONE)[language]));
      }
    }
  });

  it("fills values the way the web shows them", () => {
    expect(copy.noticeText(BY_KIND.pruned, ZONE).es).toBe("Para que quepa en el contexto, he dejado fuera 12 mensajes antiguos (/contexto).");
    expect(copy.noticeText(BY_KIND["near-quota"], ZONE)).toEqual({ es: "kilo: 1.160*/2.000 última hora — compartido con otro tráfico.", en: "kilo: 1,160*/2,000 última hora — shared with other traffic." });
    expect(copy.noticeText(BY_KIND.waiting, ZONE).es).toContain("11:05");
    expect(copy.noticeText(BY_KIND["provider-switch"], ZONE).es).toBe("ahora responde groq › openai/gpt-oss-120b (antes kilo) · ! cambia la privacidad: mira el aviso del pie");
  });

  it("shares the privacy-once and outside-computer texts with the TUI", () => {
    const classes: readonly PrivacyClass[] = ["yes", "opt-out", "unknown", "leaves-machine"];
    for (const language of ["es", "en"] as const) {
      const ctx = viewContext(400, language, false);
      for (const privacy of classes) {
        const text = copy.privacyNoticeText("groq", privacy);
        expect(text, privacy).toBeDefined();
        expect(oneLine(plain(privacyNoticeLines("groq", privacy, ctx)).join(" "))).toContain(text?.[language] ?? "?");
      }
    }
    expect(copy.privacyNoticeText("ollama", "local")).toBeUndefined();
    expect(copy.privacyNoticeText("x", "no")).toBeUndefined();
    expect(copy.OUTSIDE_COMPUTER_NOTICE.es).toContain("Sin sandbox");
  });
});

/** Every Localized pair reachable from a value. */
function pairs(value: unknown): copy.Localized[] {
  if (typeof value === "object" && value !== null && "es" in value && "en" in value && Object.keys(value).length === 2) return [value as copy.Localized];
  if (typeof value === "object" && value !== null) return Object.values(value).flatMap(pairs);
  return [];
}

describe("no inline copy of the notice texts (S2-R1-03)", () => {
  it("the TUI views, commands and controller keep no copy of a shared notice string", () => {
    const shared = pairs([copy.NOTICE_COPY, copy.NOTICE_RETRY_COPY, copy.NOTICE_WAITING_COPY, copy.NOTICE_LOST_REASONS, copy.NOTICE_ESCALATION_REASONS, copy.PRIVACY_NOTICE_COPY, copy.OUTSIDE_COMPUTER_NOTICE])
      .flatMap((text) => [text.es, text.en])
      .filter((text) => text.length >= 12);
    expect(shared.length).toBeGreaterThan(40);
    const files = ["src/app/views", "src/app/commands"].flatMap((dir) => readdirSync(dir).filter((name) => name.endsWith(".ts")).map((name) => join(dir, name)));
    for (const file of [...files, "src/app/controller.ts"]) {
      const source = readFileSync(file, "utf8");
      for (const text of shared) expect(source.includes(text), `${file}: ${text}`).toBe(false);
    }
  });
});
