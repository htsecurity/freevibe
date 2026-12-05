import { afterAll, describe, expect, it } from "vitest";
import type { LostReason, SandboxEvent } from "../src/agent/sandbox/types.js";
import type { AgentEvent, LoopError, Notice, TurnSummary } from "../src/agent/types.js";
import { getLang, setLang } from "../src/lib/lang.js";
import { footerNotice, footerStop } from "../src/app/views/footer.js";
import {
  answerChanged, countdownStatus, eventLines, fallbackStatus, loopErrorLines, lostReasonText, noticeLines, questionPrompt, reasoningLine, turnSummaryLines, userLines, waitingStatus,
} from "../src/app/views/turn.js";
import { LANGS, NOW, ORIGIN, overflowing, plain, viewContext, WIDTHS } from "./app-views-fixtures.js";

/**
 * The turn view (spec §7.5, §6.4, §6.7) and the A13.11 duty: every Notice variant, including
 * `waiting`, `landing` and `sandbox-lost`, and every `stoppedBy` value, including `requests`,
 * `deadline`, `stuck` and `sandbox-lost`, has its own es and en text in turn.ts and footer.ts;
 * AgentEvent `sandbox` draws nothing until S25. The switches are exhaustive (a new member fails
 * typecheck); these lists make the render side fail too.
 */

const NOTICES: readonly Notice[] = [
  { kind: "no-tools-used", provider: "kilo", served: "reflection/beam-contributor" },
  { kind: "suggest-model-switch" },
  { kind: "pruned", messages: 12 },
  { kind: "silent-truncation" },
  { kind: "provider-switch", from: ORIGIN, to: { provider: "groq", model: "openai/gpt-oss-120b", served: "openai/gpt-oss-120b" }, privacyWorse: true },
  { kind: "near-quota", provider: "kilo", used: 160, limit: 200, window: "última hora", shared: true },
  { kind: "chat-only" },
  { kind: "length-cut", calls: 2 },
  { kind: "retrying", reason: "empty" },
  { kind: "retrying", reason: "stream_broken" },
  { kind: "retrying", reason: "stall" },
  { kind: "retrying", reason: "context" },
  { kind: "context-full", estimate: 20_000, limit: 16_384 },
  { kind: "context-full" },
  { kind: "waiting", until: NOW + 23 * 60_000, reason: "pace" },
  { kind: "waiting", until: NOW + 23 * 60_000, reason: "shared-hour" },
  { kind: "waiting", until: NOW + 23 * 60_000, reason: "bench" },
  { kind: "waiting", until: NOW + 23 * 60_000, reason: "quota" },
  { kind: "landing" },
  { kind: "sandbox-lost", reason: "vm-changed" },
];

const NOTICE_KINDS: readonly Notice["kind"][] = [
  "no-tools-used", "suggest-model-switch", "pruned", "silent-truncation", "provider-switch", "near-quota", "chat-only", "length-cut", "retrying", "context-full", "waiting", "landing", "sandbox-lost",
];

const STOPS: readonly NonNullable<TurnSummary["stoppedBy"]>[] = ["done", "step-cap", "user", "error", "quota", "requests", "deadline", "stuck", "sandbox-lost"];
const LOST: readonly LostReason[] = ["docker-error", "inspect-mismatch", "engine-changed", "vm-changed", "vm-stopped", "timeout"];

const ERRORS: readonly LoopError[] = [
  { kind: "rate_limited", retryAfterMs: 300_000, attempts: [{ provider: "kilo", model: "kilo-auto/free", kind: "rate_limited", status: 429 }] },
  { kind: "all_failed", attempts: [{ provider: "groq", model: "x", kind: "auth", status: 401 }] },
  { kind: "no_providers" },
  { kind: "http", status: 400, message: "context too long \u001b]0;pwned\u0007 tail" },
  { kind: "stream_broken", partialText: "half" },
  { kind: "stall" },
  { kind: "aborted" },
  { kind: "network", message: "ECONNREFUSED" },
  { kind: "malformed", provider: "kilo", model: "m" },
  { kind: "empty", provider: "kilo", model: "m" },
];

function summary(stoppedBy: TurnSummary["stoppedBy"]): TurnSummary {
  return { requests: 5, byProvider: { kilo: 4, groq: 1 }, filesChanged: [{ path: "a.js", added: 30, removed: 1 }, { path: "b.js", added: 1, removed: 0 }], commandsRun: 1, ms: 9_800, ...(stoppedBy ? { stoppedBy } : {}) };
}

describe("turn view", () => {
  const lang = getLang();
  afterAll(() => setLang(lang));

  it("covers every Notice kind", () => {
    expect(new Set(NOTICES.map((notice) => notice.kind))).toEqual(new Set(NOTICE_KINDS));
  });

  it("renders every notice in es and en, differently, inside the width", () => {
    for (const notice of NOTICES) {
      const rendered = LANGS.map((language) => {
        const ctx = viewContext(40, language);
        const lines = noticeLines(notice, ctx);
        expect(lines.length, notice.kind).toBeGreaterThan(0);
        expect(overflowing(lines, ctx.width)).toEqual([]);
        return plain(lines).join("\n");
      });
      expect(rendered[0], notice.kind).not.toBe(rendered[1]);
    }
  });

  it("A13.11: the waiting, landing and sandbox-lost notices also show in the footer; the others are lines only", () => {
    for (const language of LANGS) {
      const ctx = viewContext(80, language);
      for (const notice of NOTICES) {
        const shown = footerNotice(notice, ctx);
        if (notice.kind === "waiting" || notice.kind === "landing" || notice.kind === "sandbox-lost") expect(shown, notice.kind).toBeDefined();
        else expect(shown, notice.kind).toBeUndefined();
      }
      expect(plain([footerNotice(NOTICES[14] ?? { kind: "landing" }, ctx) ?? ("" as never)])[0]).toContain("11:05");
    }
  });

  it("waiting gives its until time in local time; sandbox-lost says nothing ran outside the copy", () => {
    const es = plain(noticeLines({ kind: "waiting", until: NOW + 23 * 60_000, reason: "shared-hour" }, viewContext(120, "es"))).join(" ").replace(/\s+/gu, " ");
    expect(es).toContain("En pausa hasta las 11:05: Kilo sin clave está cerca de 200 peticiones");
    const lost = plain(noticeLines({ kind: "sandbox-lost", reason: "timeout" }, viewContext(120, "en"))).join(" ").replace(/\s+/gu, " ");
    expect(lost).toContain("freevibe ran no command outside the copy");
  });

  it("every LostReason has its own text", () => {
    for (const language of LANGS) {
      viewContext(80, language);
      expect(new Set(LOST.map((reason) => lostReasonText(reason))).size).toBe(LOST.length);
    }
  });

  it("A13.11: every stoppedBy renders its own summary in es and en; footer gives a short status for all but done", () => {
    for (const language of LANGS) {
      const ctx = viewContext(80, language);
      const texts = STOPS.map((stop) => plain(turnSummaryLines(summary(stop), ctx)).join("\n"));
      expect(new Set(texts).size).toBe(STOPS.length);
      for (const stop of STOPS) {
        const short = footerStop(stop, ctx);
        if (stop === "done") expect(short).toBeUndefined();
        else expect(short, stop).toBeDefined();
      }
    }
    expect(plain(turnSummaryLines(summary(undefined), viewContext(120, "es")))[0]).toBe(" ✓ Hecho · 5 peticiones (kilo ×4, groq ×1) · 2 archivos (+31 −1) · 1 comando · 9,8 s");
    expect(plain(turnSummaryLines(summary("requests"), viewContext(120, "es")))[0]).toContain("Paró al llegar a tu límite de peticiones (5).");
  });

  it("AgentEvent sandbox draws nothing until S25", () => {
    const events: SandboxEvent[] = [{ kind: "probe-start" }, { kind: "lost", reason: "docker-error" }, { kind: "budget", attemptsUsed: 1, maxAttempts: 200, deadline: NOW }];
    for (const event of events) expect(eventLines({ type: "sandbox", event }, viewContext(80, "es"))).toEqual([]);
  });

  it("eventLines: answer tags only when the provider or served model changes", () => {
    const ctx = viewContext(80, "es");
    const answer: AgentEvent = { type: "answer", origin: ORIGIN, privacy: "yes" };
    expect(eventLines(answer, ctx)).toHaveLength(1);
    expect(eventLines(answer, ctx, ORIGIN)).toEqual([]);
    expect(answerChanged(ORIGIN, { ...ORIGIN, served: "other" })).toBe(true);
    expect(plain(eventLines({ type: "turn-end", summary: summary("done") }, ctx))[0]).toContain("Hecho");
    expect(eventLines({ type: "text", text: "hola" }, ctx)).toEqual([]);
  });

  it("renders every loop error inside the width, sanitizing provider text", () => {
    for (const language of LANGS) {
      for (const columns of WIDTHS) {
        const ctx = viewContext(columns, language);
        for (const error of ERRORS) {
          const lines = loopErrorLines(error, ctx);
          expect(lines.length, error.kind).toBeGreaterThan(0);
          expect(overflowing(lines, ctx.width)).toEqual([]);
          expect(plain(lines).join("")).not.toContain("\u001b]");
        }
      }
    }
    const http = plain(loopErrorLines(ERRORS[3] ?? { kind: "stall" }, viewContext(120, "en"))).join("");
    expect(http).toContain("tail");
  });

  it("status lines never carry model text and show the fallback", () => {
    const ctx = viewContext(120, "es");
    expect(plain([waitingStatus({ provider: "kilo", model: "kilo-auto/free" }, 3_400)])[0]).toBe("esperando a kilo › kilo-auto/free · 3 s · Esc para parar");
    expect(plain([fallbackStatus({ provider: "gemini", model: "g", kind: "rate_limited", status: 429 }, { provider: "groq", model: "openai/gpt-oss-120b" }, ctx)])[0]).toBe("↪ gemini: límite, 429 → probando groq › openai/gpt-oss-120b");
    expect(plain([countdownStatus(42)])[0]).toContain("42 s");
  });

  it("user and reasoning lines", () => {
    const ctx = viewContext(80, "es");
    expect(plain(userLines("añade tests\u001b[2J", ctx))[0]).toBe(" › añade tests");
    expect(plain(reasoningLine(1353, ctx))[0]).toBe("   pensó 1.353 caracteres");
  });

  it("repeating and markup-leak questions", () => {
    const ctx = viewContext(80, "es");
    const repeating = questionPrompt({ kind: "repeating", tool: "read_file", times: 3 }, ctx);
    expect(repeating.options.map((option) => option.value)).toEqual(["continue", "stop", "tell"]);
    expect(repeating.cancelValue).toBe("stop");
    const leak = questionPrompt({ kind: "markup-leak", origin: ORIGIN }, ctx);
    expect(leak.options.map((option) => option.value)).toEqual(["retry-other-model", "stop"]);
  });
});
