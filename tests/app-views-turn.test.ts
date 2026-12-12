import { afterAll, describe, expect, it } from "vitest";
import type { LostReason, SandboxEvent } from "../src/agent/sandbox/types.js";
import type { AgentEvent, LoopError, Notice, TurnSummary } from "../src/agent/types.js";
import { getLang, setLang } from "../src/lib/lang.js";
import { footerLines, footerNotice, footerStop } from "../src/app/views/footer.js";
import {
  answerChanged, answerTag, countdownStatus, privacyNoticeLines, privacyNoticeOnce, eventLines, fallbackStatus, loopErrorLines, lostReasonText, noticeLines, questionPrompt, reasoningLine, thoughtBlockLines, thoughtSummaryLines, turnSummaryLines, userLines, waitingStatus,
  writingStatus,
} from "../src/app/views/turn.js";
import { label } from "../src/app/views/format.js";
import { createTheme } from "../src/tui/theme.js";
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
  { kind: "fork-tool-call", fork: "wrap-up", action: "text" },
  { kind: "fork-tool-call", fork: "summary", action: "retry" },
  { kind: "fork-tool-call", fork: "wrap-up", action: "no-tools" },
  { kind: "fork-tool-call", fork: "summary", action: "not-run" },
];

const NOTICE_KINDS: readonly Notice["kind"][] = [
  "no-tools-used", "suggest-model-switch", "pruned", "silent-truncation", "provider-switch", "near-quota", "chat-only", "length-cut", "retrying", "context-full", "waiting", "landing", "sandbox-lost", "fork-tool-call",
];

const STOPS: readonly NonNullable<TurnSummary["stoppedBy"]>[] = ["done", "step-cap", "user", "error", "quota", "requests", "deadline", "stuck", "sandbox-lost", "budget"];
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

  it("R4-1: a fork's tool call says in es that it did not run and what happens next", () => {
    const render = (notice: Notice): string => plain(noticeLines(notice, viewContext(120, "es"))).join(" ").replace(/\s+/gu, " ");
    expect(render({ kind: "fork-tool-call", fork: "summary", action: "retry" })).toContain("al resumir: no se ejecutó; le pido de nuevo que responda sin herramientas");
    expect(render({ kind: "fork-tool-call", fork: "summary", action: "no-tools" })).toContain("envío la petición sin herramientas");
    const actions = (["text", "retry", "no-tools", "not-run"] as const).map((action) => render({ kind: "fork-tool-call", fork: "wrap-up", action }));
    expect(new Set(actions).size).toBe(4);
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
    // v0.6.0: providers by their catalog name; one model and one provider need no breakdown.
    const names = { providerName: (id: string): string => ({ kilo: "Kilo", groq: "Groq" })[id] ?? id };
    expect(plain(turnSummaryLines(summary(undefined), viewContext(120, "es"), { ...names, team: true }))[0]).toContain("5 peticiones (Kilo ×4, Groq ×1)");
    expect(plain(turnSummaryLines(summary(undefined), viewContext(120, "es"), { ...names, team: false }))[0]).toContain("5 peticiones (Kilo ×4, Groq ×1)");
    const one = { ...summary(undefined), requests: 1, byProvider: { kilo: 1 } };
    expect(plain(turnSummaryLines(one, viewContext(120, "es"), { ...names, team: false }))[0]).toBe(" ✓ Hecho · 1 petición · 2 archivos (+31 −1) · 1 comando · 9,8 s");
    expect(plain(turnSummaryLines(one, viewContext(120, "es"), { ...names, team: true }))[0]).toContain("1 petición (Kilo ×1)");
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

  it("answer tag: one muted line, display name · provider · price badge; no privacy sentence", () => {
    const ctx = viewContext(80, "es");
    const origin = { provider: "openrouter", model: "nvidia/nemotron-3-ultra-550b-a55b:free", served: "nvidia/nemotron-3-ultra-550b-a55b:free" };
    const free = { name: "NVIDIA: Nemotron 3 Ultra", isFree: true, inputPer1M: 0, outputPer1M: 0 };
    expect(plain(answerTag(origin, "yes", ctx, free))).toEqual(["  Nemotron 3 Ultra · openrouter · gratis"]);
    const paid = { name: "Claude Opus 5.5", isFree: false, inputPer1M: 4, outputPer1M: 20 };
    expect(plain(answerTag({ provider: "openrouter", model: "anthropic/claude-opus-5.5" }, "no", ctx, paid))).toEqual(["  Claude Opus 5.5 · openrouter · $4/$20"]);
    expect(plain(answerTag({ provider: "x", model: "y/z" }, "no", ctx, { ...paid, priceGuessed: true }))[0]).toContain("~$4/$20");
    expect(answerTag(origin, "yes", ctx, paid)[0]).toContain("\x1b[38;5;203m");
  });

  it("privacy notice: one warning line per class that needs it, none for no/local", () => {
    for (const language of LANGS) {
      const ctx = viewContext(80, language);
      expect(privacyNoticeLines("openrouter", "no", ctx)).toEqual([]);
      expect(privacyNoticeLines("ollama", "local", ctx)).toEqual([]);
      for (const privacy of ["yes", "opt-out", "unknown", "leaves-machine"] as const) {
        const rows = plain(privacyNoticeLines("openrouter", privacy, ctx));
        expect(rows[0]?.startsWith("! ")).toBe(true);
        expect(overflowing(privacyNoticeLines("openrouter", privacy, viewContext(40, language)), 39)).toEqual([]);
      }
    }
  });

  it("privacy notice once per provider and class: Ollama going from local to cloud still warns", () => {
    const ctx = viewContext(80, "es");
    const first = privacyNoticeOnce(new Set(), "openrouter", "yes", ctx);
    expect(first.lines.length).toBeGreaterThan(0);
    expect(privacyNoticeOnce(first.seen, "openrouter", "yes", ctx).lines).toEqual([]);
    const local = privacyNoticeOnce(first.seen, "ollama", "local", ctx);
    expect(local.lines).toEqual([]);
    expect(plain(privacyNoticeOnce(local.seen, "ollama", "leaves-machine", ctx).lines)[0]).toContain("salen de tu ordenador");
  });

  it("status line: one line, no provider meter even near its limit (it lives in /uso), no raw ids or «ctx ?»", () => {
    const ctx = viewContext(120, "es");
    const meter = { quotaId: "q", unit: "requests" as const, window: "hour" as const, used: 41, usedBasis: "freevibe-only" as const, limit: 200, counted: { from: 0, to: 1, kind: "rolling" as const }, sharedScope: false };
    const base = { model: "openrouter/nvidia/nemotron-3-ultra-550b-a55b:free", turnRequests: 0, mode: "ask" as const, chatOnly: false, running: false, context: { estimate: 500 } };
    const calm = plain(footerLines({ ...base, meters: [{ provider: "kilo", meter }] }, ctx));
    expect(calm).toHaveLength(1);
    expect(calm[0]).not.toContain("kilo");
    expect(calm[0]).not.toContain("nvidia/");
    expect(calm[0]).not.toContain("?");
    const hot = plain(footerLines({ ...base, meters: [{ provider: "kilo", meter: { ...meter, used: 180 } }] }, ctx));
    expect(hot).toEqual(calm);
    // No Shift+Tab hint in the footer any more: /modo names Mayús+Tab.
    const ascii = { ...ctx, theme: createTheme({ color: false, ascii: true }) };
    expect(plain(footerLines({ ...base, meters: [] }, ascii))[0]).not.toContain("Shift+Tab");
  });

  it("status line: while a turn runs the Esc hint (the only one on screen) survives a narrow line", () => {
    const busy = { model: "openrouter/nvidia/nemotron-3-ultra-550b-a55b:free", turnRequests: 5, mode: "ask" as const, chatOnly: false, running: true, meters: [], effort: "medium" as const, context: { estimate: 3_100 } };
    expect(plain(footerLines(busy, viewContext(48, "es"))).join(" ")).toContain("Esc parar");
    expect(plain(footerLines(busy, viewContext(48, "en"))).join(" ")).toContain("Esc stop");
  });

  it("status line: a $0 cap shows «solo gratis» / «free only»", () => {
    const uncapped = { model: "openrouter/nvidia/nemotron-3-ultra-550b-a55b:free", turnRequests: 0, mode: "ask" as const, chatOnly: false, running: false, meters: [], sessionCostUsd: 0 };
    const freeOnly = { ...uncapped, budgetUsd: 0 };
    expect(plain(footerLines(freeOnly, viewContext(120, "es")))[0]).toContain("solo gratis");
    expect(plain(footerLines(freeOnly, viewContext(120, "en")))[0]).toContain("free only");
    expect(plain(footerLines(uncapped, viewContext(120, "es")))[0]).not.toContain("solo gratis");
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
    expect(plain([waitingStatus({ provider: "kilo", name: label("kilo-auto/free") }, 3_400)])[0]).toBe("esperando a kilo › kilo-auto/free · 3 s");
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

describe("thoughts", () => {
  it("collapses a thought into one faint line that says how to read it", () => {
    const ctx = viewContext(80, "es");
    expect(plain(thoughtSummaryLines(2_300, 1_240, ctx))).toEqual(["✻ Pensó 2,3 s · Ctrl+T"]);
    expect(plain(thoughtSummaryLines(2_300, 1_240, viewContext(80, "en")))).toEqual(["✻ Thought for 2,3 s · Ctrl+T".replace("2,3", "2.3")]);
    const ascii = { ...viewContext(80, "es"), theme: createTheme({ color: false, ascii: true }) };
    expect(plain(thoughtSummaryLines(2_300, 1_240, ascii))[0]?.startsWith("* Pensó")).toBe(true);
  });

  it("expands a thought wrapped and unstyled", () => {
    const ctx = viewContext(40, "en");
    const lines = thoughtBlockLines(2, 3, "line one\nline two **not markdown**", ctx);
    const shown = plain(lines).join("\n");
    expect(shown).toContain("Thought 2 of 3");
    expect(shown).toContain("line two **not markdown**");
    expect(overflowing(lines, ctx.width)).toEqual([]);
  });
});

describe("live write status", () => {
  const original = getLang();
  afterAll(() => setLang(original));

  it("reads «✎ escribiendo src/app.ts… 4,1 kB» once the path is known (es) and in English", () => {
    expect(plain([writingStatus({ name: "write_file", chars: 4_130, path: "src/app.ts" }, viewContext(80, "es"))])).toEqual(["✎ escribiendo src/app.ts… 4,1 kB"]);
    expect(plain([writingStatus({ name: "write_file", chars: 4_130, path: "src/app.ts" }, viewContext(80, "en"))])).toEqual(["✎ writing src/app.ts… 4.1 kB"]);
  });

  it("counts bytes before the path arrives, says editando for edits and names other tools", () => {
    const ctx = viewContext(80, "es");
    expect(plain([writingStatus({ name: "write_file", chars: 820 }, ctx)])).toEqual(["✎ escribiendo… 820 B"]);
    expect(plain([writingStatus({ name: "edit_file", chars: 1_200, path: "a.ts" }, ctx)])).toEqual(["✎ editando a.ts… 1,2 kB"]);
    expect(plain([writingStatus({ name: "run_command", chars: 90 }, ctx)])).toEqual(["✎ preparando run_command… 90 B"]);
    expect(plain([writingStatus({ name: "read_file", chars: 23, path: "src/index.ts" }, ctx)])).toEqual(["✎ preparando read_file… 23 B"]);
    expect(plain([writingStatus({ name: "str_replace", chars: 300, path: "b.ts" }, ctx)])).toEqual(["✎ editando b.ts… 300 B"]);
    expect(plain([writingStatus({ name: "write", chars: 5, path: "c.ts" }, ctx)])).toEqual(["✎ escribiendo c.ts… 5 B"]);
  });

  it("falls back to ASCII and never prints control characters from the path", () => {
    setLang("es");
    const ascii = { ...viewContext(80, "es", false), theme: createTheme({ color: false, ascii: true }) };
    expect(plain([writingStatus({ name: "write_file", chars: 10, path: "a\u001b[31m.ts" }, ascii)])[0]).toMatch(/^~ escribiendo a.*\.ts… 10 B$/u);
    expect(plain([writingStatus({ name: "write_file", chars: 10, path: "a\u001b[31m.ts" }, ascii)])[0]).not.toContain("\u001b");
  });
});
