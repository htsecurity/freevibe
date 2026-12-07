/**
 * A1 item 3: reply in the language of the user's latest message. The system prompt says so (and stays
 * byte-stable); a Spanish turn under an English UI gets a one-line reminder on the wire only.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildSystemPrompt } from "../src/agent/prompt.js";
import { SPANISH_REPLY_REMINDER, isSpanishText, spanishAfter, spanishHistory, turnLanguage, withReplyReminder } from "../src/agent/reply-language.js";
import { loopNoticeOf, toWireMessage } from "../src/agent/history.js";
import { historyEntrySchema } from "../src/agent/session-store.js";
import type { HistoryEntry } from "../src/agent/types.js";
import type { HostExecutor } from "../src/agent/sandbox/types.js";
import { hostSession, recordingHost, scriptedTransport, textAnswer } from "./helpers/agent-fixtures.js";
import { createTempProject, type TempProject } from "./helpers/temp-project.js";

const host: HostExecutor = {
  kind: "host",
  root: "/p",
  shellLabel: "/bin/zsh",
  run: async () => ({ kind: "ran", result: { exitCode: 0, timedOut: false, interrupted: false, output: "", droppedBytes: 0, ms: 1 } }),
};
const ENV = { folder: "~/proj", gitRepo: true, os: "macOS", shell: "/bin/zsh", nodeVersion: "v22", date: "2026-12-06" };

/** The owner's real prompts (goal.md): no ¿, ¡ or ñ in most of them. */
const SPANISH = [
  "Quiero utilizar openrouter y modelos baratos para llegar a los mejores resultados posibles , que pueda estar programando un dia entero y gastar menos de 20$",
  "quiero programar toda la tarde con los mejores resultados y gastar menos de 20$",
  "quiero gastar 20$ tope durante el dia programando un juego",
  "quiero gastar 20$ tope durante el dia programando aplicaciones complejas , que me recomiendas utilizar?",
  "Haz un video de motion design sobre la herramienta de https://github.com/htsecurity/freevibe",
  "¿Funciona?",
  "arregla el bug del login",
];
const NOT_SPANISH = [
  "Make a motion design video about the freevibe tool",
  "fix the login bug and run the tests",
  "no, use the other file",
  "const a = de(la, el); // y en un",
  "```ts\nconst que = para(los, las);\n```",
  "npm install @motion-canvas/core",
  "ok",
  "",
];

describe("isSpanishText", () => {
  it("detects the owner's Spanish prompts", () => {
    for (const text of SPANISH) expect(isSpanishText(text), text).toBe(true);
  });

  it("does not fire on English, code or one-word messages", () => {
    for (const text of NOT_SPANISH) expect(isSpanishText(text), text).toBe(false);
  });
});

describe("conversation language", () => {
  it("a short or unclear turn keeps the previous language; clear English ends Spanish", () => {
    expect(turnLanguage("sigue")).toBeUndefined();
    expect(turnLanguage("vale")).toBeUndefined();
    expect(spanishAfter(true, "sigue")).toBe(true);
    expect(spanishAfter(false, "sigue")).toBe(false);
    expect(spanishAfter(true, "now fix the tests")).toBe(false);
    expect(spanishAfter(false, SPANISH[1] ?? "")).toBe(true);
  });

  it("a resumed history keeps the language of its newest clear user message, notes ignored", () => {
    const history: HistoryEntry[] = [
      { role: "user", text: SPANISH[1] ?? "" },
      { role: "user", text: "[Loop Detector: no-progress] 8 consecutive tool steps with no file changes or completion." },
      { role: "user", text: "sigue" },
    ];
    expect(spanishHistory(history)).toBe(true);
  });
});

describe("withReplyReminder", () => {
  const own = SPANISH[1] ?? "";
  const history: HistoryEntry[] = [{ role: "user", text: own }];
  const withNote: HistoryEntry[] = [...history, { role: "user", text: "[Loop Detector: no-progress] Synthesize what you already know." }];

  it("only for a Spanish conversation under another UI language", () => {
    expect(withReplyReminder(history, { lang: "en", spanish: true, ownText: own }).at(-1)).toEqual({ role: "user", text: `${own}\n\n${SPANISH_REPLY_REMINDER}` });
    expect(withReplyReminder(history, { lang: "es", spanish: true, ownText: own })).toBe(history);
    expect(withReplyReminder(history, { lang: "en", spanish: false, ownText: own })).toBe(history);
  });

  it("under lang=es too when the latest user message is an English note, not the user's own text", () => {
    const sent = withReplyReminder(withNote, { lang: "es", spanish: true, ownText: own });
    expect(sent.at(-1)).toMatchObject({ role: "user", text: expect.stringContaining(SPANISH_REPLY_REMINDER) as unknown });
    expect(withNote.at(-1)).toMatchObject({ text: expect.not.stringContaining(SPANISH_REPLY_REMINDER) as unknown });
  });
});

describe("system prompt language line", () => {
  it("asks for the language of the user's latest message, the UI language when unclear", () => {
    const en = buildSystemPrompt({ lang: "en", executor: host, mode: "ask", environment: ENV, compact: false });
    const es = buildSystemPrompt({ lang: "es", executor: host, mode: "ask", environment: ENV, compact: false });
    expect(en).toContain("Reply in the language of the user's latest message");
    expect(en).toContain("English");
    expect(es).toContain("Reply in the language of the user's latest message");
    expect(es).toContain("Spanish (Spain)");
  });
});

describe("a Spanish turn under lang=en", () => {
  let project: TempProject;
  beforeEach(async () => {
    project = await createTempProject();
  });
  afterEach(async () => {
    await project.cleanup();
  });

  const lastUserText = (messages: readonly { readonly role: string; readonly content?: unknown }[] | undefined): string => {
    const last = [...(messages ?? [])].reverse().find((message) => message.role === "user");
    return typeof last?.content === "string" ? last.content : "";
  };

  it("adds the reminder to the request, not to the stored history, and keeps the system prompt identical", async () => {
    const transport = scriptedTransport([textAnswer("alpha", "Hecho"), textAnswer("alpha", "Done")]);
    const session = await hostSession(project.root, transport, recordingHost(), { lang: "en" });
    const spanish = "quiero programar toda la tarde con los mejores resultados";
    await session.runTurn(spanish, new AbortController().signal);
    await session.runTurn("now fix the tests", new AbortController().signal);
    const [first, second] = transport.requests();
    expect(lastUserText(first?.messages)).toBe(`${spanish}\n\n${SPANISH_REPLY_REMINDER}`);
    expect(lastUserText(second?.messages)).toBe("now fix the tests");
    expect(first?.messages[0]).toEqual(second?.messages[0]);
    expect(session.history().some((entry) => entry.role === "user" && entry.text.includes(SPANISH_REPLY_REMINDER))).toBe(false);
    // The earlier Spanish turn, resent in the second request, carries no reminder either.
    expect(second?.messages.some((message) => message.role === "user" && message.content === spanish)).toBe(true);
  });

  it("a short follow-up (\"sigue\") keeps the Spanish reminder", async () => {
    const transport = scriptedTransport([textAnswer("alpha", "Hecho"), textAnswer("alpha", "Hecho")]);
    const session = await hostSession(project.root, transport, recordingHost(), { lang: "en" });
    await session.runTurn("quiero programar toda la tarde con los mejores resultados", new AbortController().signal);
    await session.runTurn("sigue", new AbortController().signal);
    expect(lastUserText(transport.requests()[1]?.messages)).toBe(`sigue\n\n${SPANISH_REPLY_REMINDER}`);
  });

  it("no reminder under lang=es", async () => {
    const transport = scriptedTransport([textAnswer("alpha", "Hecho")]);
    const session = await hostSession(project.root, transport, recordingHost(), { lang: "es" });
    await session.runTurn("quiero programar toda la tarde", new AbortController().signal);
    expect(lastUserText(transport.requests()[0]?.messages)).toBe("quiero programar toda la tarde");
  });
});

describe("loop notes stored as their own entry kind", () => {
  const own = SPANISH[1] ?? "";
  const note: HistoryEntry = { role: "note", kind: "loop", loopKind: "no-progress", summary: "8 steps", text: "[Loop Detector: no-progress] Synthesize what you already know." };

  it("the Spanish reminder follows a loop note, the last thing the model reads as the user", () => {
    const history: HistoryEntry[] = [{ role: "user", text: own }, note];
    expect(withReplyReminder(history, { lang: "es", spanish: true, ownText: own }).at(-1)).toEqual({ ...note, text: `${note.text}\n\n${SPANISH_REPLY_REMINDER}` });
  });

  it("a loop note never sets the conversation language", () => {
    expect(spanishHistory([{ role: "user", text: own }, note])).toBe(true);
  });

  it("goes to the model as user content and survives the session file", () => {
    expect(toWireMessage(note)).toEqual({ role: "user", content: note.text });
    expect(historyEntrySchema.parse(note)).toEqual(note);
  });

  it("is shown as a loop notice on resume, and so is a loop note an older version saved as a user message", () => {
    expect(loopNoticeOf(note)).toEqual({ loopKind: "no-progress", summary: "8 steps" });
    expect(loopNoticeOf({ role: "user", text: "[Loop Detector: oscillation] A <-> B. Step back." })).toEqual({ loopKind: "oscillation", summary: "A <-> B. Step back." });
    expect(loopNoticeOf({ role: "user", text: own })).toBeUndefined();
  });
});
