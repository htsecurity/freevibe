import { readFile, readdir } from "node:fs/promises";
import { request } from "node:http";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { dashboardFontsDir, dashboardPath, startGateway, type RunningGateway } from "../src/gateway/server.js";
import { testCatalog, testConfig } from "./helpers/fixtures.js";

let html: string;

beforeAll(async () => {
  html = await readFile(dashboardPath(), "utf8");
});

describe("dashboard HTML", () => {
  it("has the token meta placeholder and nonce placeholders", () => {
    expect(html).toContain('<meta name="freevibe-token" content="{{FREEVIBE_TOKEN}}">');
    expect(html).toContain('<style nonce="{{NONCE}}">');
    expect(html).toContain('<script nonce="{{NONCE}}">');
  });

  it("has no inline style attributes or inline event handlers", () => {
    expect(html).not.toContain('style="');
    expect(html).not.toMatch(/ on[a-z]+=/i);
  });

  it("puts the nonce on every <script> and <style> tag", () => {
    const tags = html.match(/<(script|style)\b[^>]*>/gi) ?? [];
    expect(tags.length).toBeGreaterThanOrEqual(2);
    for (const tag of tags) expect(tag).toContain('nonce="{{NONCE}}"');
  });

  it("loads nothing from other hosts", () => {
    expect(html).not.toMatch(/\b(src|href)="https?:/i);
    expect(html).not.toMatch(/url\(["']?https?:/i);
  });

  it("only references fonts that ship in the fonts folder", async () => {
    const shipped = new Set(await readdir(dashboardFontsDir()));
    const referenced = [...html.matchAll(/\/assets\/fonts\/([^"')]+)/g)].map((match) => match[1]);
    expect(referenced.length).toBeGreaterThan(0);
    for (const name of referenced) expect(shipped.has(name ?? "")).toBe(true);
  });
});

function styleText(): string {
  return /<style\b[^>]*>([\s\S]*?)<\/style>/.exec(html)?.[1] ?? "";
}

function scriptText(): string {
  return /<script\b[^>]*>([\s\S]*?)<\/script>/.exec(html)?.[1] ?? "";
}

/** Custom properties declared directly in a `:root { … }` block (not nested blocks). */
function declaredTokens(block: string): Set<string> {
  return new Set([...block.matchAll(/(--[a-z0-9-]+)\s*:/g)].map((match) => match[1] ?? ""));
}

function rootBlocks(css: string): { dark: string; light: string; all: string[] } {
  const all = [...css.matchAll(/:root\s*\{([^}]*)\}/g)].map((match) => match[1] ?? "");
  const light = /@media\s*\(prefers-color-scheme:\s*light\)\s*\{\s*:root\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
  return { dark: all[0] ?? "", light, all };
}

/** Evaluates the page's own I18N table literal (static text in this repo, not user input). */
function i18nTable(): Record<string, Record<string, string>> {
  const script = scriptText();
  const start = script.indexOf("const I18N = {");
  const end = script.indexOf("\n  };\n", start);
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  const literal = script.slice(start + "const I18N = ".length, end + "\n  }".length);
  return new Function(`return (${literal});`)() as Record<string, Record<string, string>>;
}

const COLOR_TOKENS = ["--bg", "--side", "--surface", "--raised", "--line", "--text", "--muted", "--accent", "--accent-strong", "--on-accent", "--gold", "--danger"];

describe("dashboard design guarantees", () => {
  it("defines every colour token in both the dark and the light scheme", () => {
    const { dark, light } = rootBlocks(styleText());
    expect(light).not.toBe("");
    const darkTokens = declaredTokens(dark);
    const lightTokens = declaredTokens(light);
    for (const token of COLOR_TOKENS) {
      expect(darkTokens.has(token), `dark ${token}`).toBe(true);
      expect(lightTokens.has(token), `light ${token}`).toBe(true);
    }
    // The light block may only redefine scheme tokens, never introduce ones the dark default lacks.
    for (const token of lightTokens) expect(darkTokens.has(token), `light-only ${token}`).toBe(true);
  });

  it("declares every custom property it uses", () => {
    const css = styleText();
    const declared = new Set(rootBlocks(css).all.flatMap((block) => [...declaredTokens(block)]));
    // --pane-count is set from script with a fallback in the var() itself.
    const used = [...css.matchAll(/var\((--[a-z0-9-]+)(,[^)]*)?\)/g)].filter((match) => !match[2]).map((match) => match[1] ?? "");
    expect(used.length).toBeGreaterThan(0);
    for (const name of used) expect(declared.has(name), name).toBe(true);
  });

  it("takes every colour from tokens: no literal colours outside the token blocks", () => {
    const css = styleText()
      .replace(/:root\s*\{[^}]*\}/g, "")
      .replace(/data:[a-z/+]+;base64,[A-Za-z0-9+/=]+/g, "");
    const literal = /:[^;{}]*(#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\()/.exec(css);
    expect(literal?.[0]).toBeUndefined();
  });

  it("has a page and a nav link for every hash route, and no element id that equals a route", () => {
    const match = /const ROUTES = (\[[^\]]*\]);/.exec(scriptText());
    expect(match).not.toBeNull();
    const routes = JSON.parse(match?.[1] ?? "[]") as string[];
    expect(routes).toEqual(["chat", "comparar", "conectar", "proveedores", "rutas"]);
    for (const route of routes) {
      expect(html, route).toContain(`data-page="${route}"`);
      expect(html, route).toContain(`href="#${route}" data-route="${route}"`);
      // An element with that id would make the browser scroll to it on navigation.
      expect(html, route).not.toContain(`id="${route}"`);
    }
  });

  it("never builds markup from strings", () => {
    const script = scriptText();
    expect(script).not.toMatch(/\.(innerHTML|outerHTML)\b/);
    expect(script).not.toMatch(/insertAdjacentHTML|document\.write|createContextualFragment|DOMParser/);
    expect(script).not.toMatch(/setAttribute\(\s*["']style["']/);
  });

  it("only touches localStorage inside the guarded storage helpers", () => {
    const script = scriptText();
    const helpers = ["storageGet", "storageSet"].map((name) => {
      const found = new RegExp(`function ${name}\\([^)]*\\) \\{[\\s\\S]*?\\n  \\}`).exec(script);
      expect(found, name).not.toBeNull();
      return found?.[0] ?? "";
    });
    for (const body of helpers) {
      expect(body).toMatch(/try \{[\s\S]*localStorage[\s\S]*\} catch/);
    }
    let rest = script;
    for (const body of helpers) rest = rest.replace(body, "");
    expect(rest).not.toContain("localStorage");
    expect(rest).not.toContain("sessionStorage");
  });

  it("validates saved chats before using them", () => {
    const script = scriptText();
    const readChats = /function readChats\(\) \{[\s\S]*?\n {2}\}/.exec(script)?.[0] ?? "";
    expect(readChats).toMatch(/try \{\s*data = JSON\.parse\(raw\);\s*\} catch/);
    expect(readChats).toContain("Array.isArray(data)");
    expect(readChats).toContain(".map(validChat)");
    expect(readChats).toContain(".slice(0, MAX_CHATS)");
    expect(script).toContain('const CHATS_KEY = "freevibe.chats";');
    expect(script).toContain("const MAX_CHATS = 30;");
    expect(script).toContain("const MAX_CONTENT_CHARS = 100 * 1024;");
  });

  it("has every string in both languages, and every key the page names exists", () => {
    const table = i18nTable();
    const en = Object.keys(table.en ?? {});
    const es = Object.keys(table.es ?? {});
    expect(en.length).toBeGreaterThan(50);
    expect([...es].sort()).toEqual([...en].sort());
    for (const key of en) expect((table.es?.[key] ?? "").trim(), `es.${key}`).not.toBe("");
    const named = [
      ...[...html.matchAll(/data-i18n(?:-aria|-ph)?="([A-Za-z0-9]+)"/g)].map((match) => match[1] ?? ""),
      ...[...scriptText().matchAll(/\bt\("([A-Za-z0-9]+)"/g)].map((match) => match[1] ?? ""),
      ...[...scriptText().matchAll(/i18nAria?: "([A-Za-z0-9]+)"/g)].map((match) => match[1] ?? ""),
      ...[...scriptText().matchAll(/\bpart\("([A-Za-z0-9]+)"/g)].map((match) => match[1] ?? ""),
      ...[...scriptText().matchAll(/\binfo\("([A-Za-z0-9]+)"/g)].map((match) => match[1] ?? ""),
    ];
    expect(named.length).toBeGreaterThan(40);
    for (const key of named) expect(en, key).toContain(key);
  });

  it("respects reduced motion and keeps the chat log a live log", () => {
    expect(styleText()).toMatch(/@media \(prefers-reduced-motion: reduce\)/);
    expect(html).toMatch(/id="log" role="log"/);
  });
});

/** The source of one top-level function (or class) of the page script, up to its closing brace. */
function scriptBlock(signature: string): string {
  const script = scriptText();
  const start = script.indexOf(`\n  ${signature}`);
  expect(start, signature).toBeGreaterThan(-1);
  const end = script.indexOf("\n  }\n", start);
  expect(end, signature).toBeGreaterThan(start);
  return script.slice(start + 1, end + "\n  }".length);
}

/** Evaluates DOM-free page functions (static code from this repo) and returns them by name. */
function pageFunctions<T>(signatures: string[], names: string[], prelude = ""): T {
  const source = signatures.map(scriptBlock).join("\n");
  return new Function(`${prelude}\n${source}\nreturn { ${names.join(", ")} };`)() as T;
}

describe("dashboard chat stream", () => {
  type Sse = { handleSseLine: (line: string, onDelta: (delta: string) => void) => boolean };
  const sse = (): Sse => pageFunctions<Sse>(["class ApiError", "function handleSseLine("], ["handleSseLine"]);

  it("reports the end of an answer only on [DONE] or a finish_reason", () => {
    const { handleSseLine } = sse();
    const deltas: string[] = [];
    const push = (delta: string): number => deltas.push(delta);
    expect(handleSseLine('data: {"choices":[{"delta":{"content":"Hi"}}]}', push)).toBe(false);
    expect(handleSseLine('data: {"choices":[{"delta":{},"finish_reason":"stop"}]}', push)).toBe(true);
    expect(handleSseLine("data: [DONE]", push)).toBe(true);
    expect(handleSseLine("data: {not json", push)).toBe(false);
    expect(handleSseLine(": keep-alive", push)).toBe(false);
    expect(deltas).toEqual(["Hi"]);
  });

  it("treats an error frame as a failure even when it also carries choices", () => {
    const { handleSseLine } = sse();
    const noop = (): void => undefined;
    expect(() => handleSseLine('data: {"error":{"message":"boom"}}', noop)).toThrow("boom");
    expect(() => handleSseLine('data: {"error":{"message":"Provider returned error","code":502},"choices":[{"delta":{"content":""},"finish_reason":"error"}]}', noop)).toThrow("Provider returned error");
    expect(() => handleSseLine('data: {"choices":[{"delta":{"content":"x"},"finish_reason":"error"}]}', noop)).toThrow();
  });

  it("fails a stream that ends without [DONE] or a finish_reason, and an answer with no text", () => {
    const body = scriptBlock("async function streamChat(");
    expect(body).toMatch(/if \(!finished\) throw new ApiError\(502, "stream_error"/);
    expect(body.match(/if \(!gotText\) throw new ApiError\(502, "empty_answer"/g)?.length).toBe(2);
    expect(scriptBlock("function friendlyError(")).toContain('error.code === "empty_answer"');
  });

  it("never re-sends an empty answer or the question it answered", () => {
    type History = { apiHistory: (messages: Array<{ role: string; content: string }>) => Array<{ role: string; content: string }> };
    const { apiHistory } = pageFunctions<History>(["function apiHistory("], ["apiHistory"]);
    const history = apiHistory([
      { role: "user", content: "q1" },
      { role: "assistant", content: "a1" },
      { role: "user", content: "q2" },
      { role: "assistant", content: "" },
      { role: "user", content: "q3 failed" },
      { role: "user", content: "q4" },
      { role: "assistant", content: "a4" },
    ]);
    expect(history.map((message) => `${message.role}:${message.content}`)).toEqual(["user:q1", "assistant:a1", "user:q4", "assistant:a4"]);
  });

  it("keeps a cut-off answer marked as cut when it is saved and reopened", () => {
    expect(scriptBlock("function validMessage(")).toContain('value.cut === true) message.cut = true');
    expect(scriptBlock("function storedMessage(")).toContain("stored.cut = true");
    expect(scriptBlock("function messageNode(")).toContain("if (message.cut) shell.body.append(cutNote())");
    expect(scriptBlock("async function sendChat(")).toContain("keepAnswer(true)");
  });
});

describe("dashboard saved chats under a full quota", () => {
  type Msg = { role: string; content: string };
  type Chat = { id: string; messages: Msg[] };
  type Fit = {
    fitChats: (chats: Chat[], keepId: string | null, tryWrite: (list: Chat[]) => boolean) => { saved: boolean; dropped: number; trimmed: boolean };
    capChatMessages: (messages: Msg[]) => Msg[];
  };
  const fit = (): Fit =>
    pageFunctions<Fit>(
      ["function withoutOldestTurn(", "function contentChars(", "function capChatMessages(", "function fitChats("],
      ["fitChats", "capChatMessages"],
      "const MAX_CHATS = 30; const MAX_CHAT_CHARS = 1024 * 1024;",
    );
  const turn = (q: string, a: string): Msg[] => [{ role: "user", content: q }, { role: "assistant", content: a }];
  const size = (list: Chat[]): number => JSON.stringify(list).length;

  it("drops only as many of the oldest chats as needed, never the current one", () => {
    const chats: Chat[] = Array.from({ length: 30 }, (_, index) => ({ id: `c${index}`, messages: turn(`q${index}`, "x".repeat(1000)) }));
    const limit = size(chats) - 500;
    let written: Chat[] = [];
    const result = fit().fitChats(chats, "c0", (list) => {
      if (size(list) > limit) return false;
      written = list;
      return true;
    });
    expect(result).toEqual({ saved: true, dropped: 1, trimmed: false });
    expect(written.map((chat) => chat.id)).toEqual(chats.slice(0, 29).map((chat) => chat.id));
  });

  it("never drops the current chat even when it is the oldest in the list", () => {
    const chats: Chat[] = [{ id: "a", messages: turn("a", "1") }, { id: "b", messages: turn("b", "2") }, { id: "keep", messages: turn("k", "3") }];
    let written: Chat[] = [];
    const result = fit().fitChats(chats, "keep", (list) => {
      if (list.length > 1) return false;
      written = list;
      return true;
    });
    expect(result).toEqual({ saved: true, dropped: 2, trimmed: false });
    expect(written.map((chat) => chat.id)).toEqual(["keep"]);
  });

  it("trims the current chat's oldest turns when it alone is too big, and reports a failed save as losing nothing", () => {
    const big: Chat = { id: "big", messages: [...turn("t0", "y".repeat(500)), ...turn("t1", "y".repeat(500)), ...turn("t2", "y".repeat(500))] };
    let written: Chat[] = [];
    const trimmed = fit().fitChats([big, { id: "old", messages: turn("o", "z") }], "big", (list) => {
      if (size(list) > 1200) return false;
      written = list;
      return true;
    });
    expect(trimmed).toEqual({ saved: true, dropped: 1, trimmed: true });
    expect(written[0]?.messages.map((message) => message.content.slice(0, 2))).toEqual(["t1", "yy", "t2", "yy"]);
    expect(fit().fitChats([big], "big", () => false)).toEqual({ saved: false, dropped: 0, trimmed: false });
  });

  it("caps one chat's text by dropping its oldest turns and always keeps the last turn", () => {
    const { capChatMessages } = fit();
    const long = Array.from({ length: 12 }, (_, index) => turn(`q${index}`, "z".repeat(100 * 1024))).flat();
    const capped = capChatMessages(long);
    expect(capped.reduce((sum, message) => sum + message.content.length, 0)).toBeLessThanOrEqual(1024 * 1024);
    expect(capped[0]?.role).toBe("user");
    expect(capped.at(-2)?.content).toBe("q11");
    const huge = turn("only", "w".repeat(2 * 1024 * 1024));
    expect(capChatMessages(huge)).toEqual(huge);
  });

  it("says when saving lost something, and never falls back to keeping only the newest few", () => {
    const script = scriptText();
    expect(script).toContain("const MAX_CHAT_CHARS = 1024 * 1024;");
    expect(script).not.toContain("Math.ceil(MAX_CHATS / 3)");
    const save = scriptBlock("function saveCurrentChat(");
    expect(save).toContain("writeChats([record, ...saved.filter((chat) => chat.id !== record.id)], record.id)");
    expect(save).toContain("showSaveNote(result, capped.length < messages.length)");
    const note = scriptBlock("function showSaveNote(");
    for (const key of ["chatNotSaved", "chatDropped", "chatsDropped", "chatTrimmed", "chatCapped"]) expect(note).toContain(`part("${key}"`);
    expect(html).toMatch(/id="save-note"[^>]*role="status"/);
    expect(scriptBlock("function renderRecents(")).toContain("chats.length > 0 || state.saveFailed");
  });

  it("keeps a loss reported by the question's save visible after the answer saves cleanly", () => {
    type Note = { showSaveNote: (result: { saved: boolean; dropped: number; trimmed: boolean }, capped: boolean) => void; hideSaveNote: () => void; note: { hidden: boolean; text: string } };
    const prelude = `
      const note = { hidden: true, text: "" };
      const state = { saveFailed: false, saveLoss: { failed: false, dropped: 0, trimmed: false, capped: false } };
      const $ = () => note;
      function part(key, vars) { return vars ? [key, vars] : [key]; }
      function setLocalText(node, parts) { node.text = parts.map((p) => p[0] + (p[1] ? ":" + p[1].n : "")).join(" "); }`;
    const { showSaveNote, hideSaveNote, note } = pageFunctions<Note>(["function showSaveNote(", "function hideSaveNote("], ["showSaveNote", "hideSaveNote", "note"], prelude);
    showSaveNote({ saved: true, dropped: 1, trimmed: false }, false);
    showSaveNote({ saved: true, dropped: 0, trimmed: false }, false);
    expect(note).toEqual({ hidden: false, text: "chatDropped" });
    showSaveNote({ saved: true, dropped: 2, trimmed: false }, false);
    expect(note.text).toBe("chatsDropped:3");
    hideSaveNote();
    expect(note.hidden).toBe(true);
    showSaveNote({ saved: true, dropped: 0, trimmed: false }, false);
    expect(note.hidden).toBe(true);
    expect(scriptBlock("async function sendChat(")).toMatch(/hideSaveNote\(\);\s*appendMessage\(\{ role: "user", content: prompt \}\);/);
  });

  it("keeps two tabs in step instead of letting the last writer win", () => {
    const script = scriptText();
    expect(script).toMatch(/window\.addEventListener\("storage", \(event\) => \{\s*if \(event\.key !== CHATS_KEY && event\.key !== null\) return;/);
    expect(scriptBlock("function syncOpenChat(")).toContain("stored.updatedAt <= state.chatSavedAt");
    expect(scriptBlock("function saveCurrentChat(")).toMatch(/stored\.updatedAt > state\.chatSavedAt\)\) \{\s*state\.chatId = newChatId\(\);/);
  });
});

describe("dashboard chat controls", () => {
  it("ignores a Stop click that is the tail of a double-click on Send", () => {
    const script = scriptText();
    expect(script).toMatch(/const STOP_GUARD_MS = \d+;/);
    const handler = /\$\("send"\)\.addEventListener\("click", \(\) => \{[\s\S]*?\n {2}\}\);/.exec(script)?.[0] ?? "";
    expect(handler).toContain("performance.now() - state.runningSince < STOP_GUARD_MS");
    expect(scriptBlock("function setRunning(")).toContain("state.runningSince = running ? performance.now() : 0;");
  });

  it("stops a running answer on Escape from anywhere on the page", () => {
    const script = scriptText();
    const docKeys = /document\.addEventListener\("keydown", \(event\) => \{\s*if \(event\.key !== "Escape"\) return;[\s\S]*?\n {2}\}\);/.exec(script)?.[0] ?? "";
    expect(docKeys).toMatch(/else if \(state\.running\.length\) \{\s*\/\/[^\n]*\n\s*stopAll\(\);/);
  });

  it("checks the compare picks before clearing the prompt", () => {
    const body = scriptBlock("async function send(");
    const check = body.indexOf("comparePicks().length < 2");
    expect(check).toBeGreaterThan(-1);
    expect(check).toBeLessThan(body.indexOf('input.value = "";'));
  });

  it("gives up on a status poll that hangs, so a frozen gateway shows as down", () => {
    expect(scriptText()).toMatch(/const STATUS_TIMEOUT_MS = \d+;/);
    expect(scriptBlock("async function fetchStatus(")).toContain("signal: timeoutSignal(STATUS_TIMEOUT_MS)");
  });

  it("only defers an unknown model before the first status, and a new choice clears it", () => {
    expect(scriptBlock("function setModel(")).toContain('state.pendingModel = state.status ? "" : value;');
    expect(scriptBlock("function startNewChat(")).toContain('state.pendingModel = "";');
    expect(scriptText()).toMatch(/\$\("model"\)\.addEventListener\("change", \(\) => \{\s*state\.pendingModel = "";/);
  });

  it("does not pull a reader who scrolled up back to the bottom when the answer ends", () => {
    const body = scriptBlock("async function sendChat(");
    const finallyBlock = body.slice(body.lastIndexOf("} finally {"));
    expect(finallyBlock).toContain("if (stick) log.scrollTop = log.scrollHeight;");
    expect(finallyBlock).not.toMatch(/^\s*log\.scrollTop = log\.scrollHeight;/m);
  });
});

describe("dashboard language switch", () => {
  it("re-renders text built at runtime from stored I18N parts", () => {
    type Local = { localText: (parts: unknown[], separator: string) => string };
    const prelude = `
      const lang = { value: "en" };
      const TABLE = { en: { answeredBy: "Answered by {p} · {m}", total: "done in {t}", e429: "Try again in {t}" }, es: { answeredBy: "Respondió {p} · {m}", total: "terminó en {t}", e429: "Vuelve a probar en {t}" } };
      function t(key, vars) { let text = TABLE[lang.value][key]; for (const [n, v] of Object.entries(vars || {})) text = text.split("{" + n + "}").join(String(v)); return text; }
      function formatDuration(ms) { return (ms / 1000) + (lang.value === "es" ? "\u00a0seg" : "\u00a0sec"); }
      function formatSeconds(ms) { return (ms / 1000).toFixed(1) + "\u00a0s"; }
      function providerName(id) { return id === "kilo" ? "Kilo AI Gateway" : id; }
      globalThis.__setLang = (value) => { lang.value = value; };`;
    const { localText } = pageFunctions<Local>(["function resolveVars(", "function localText("], ["localText"], prelude);
    const parts = [["answeredBy", { p: { provider: "kilo" }, m: "kilo-auto/free" }], ["total", { t: { elapsedMs: 1500 } }]];
    expect(localText(parts, ", ")).toBe("Answered by Kilo AI Gateway · kilo-auto/free, done in 1.5\u00a0s");
    (globalThis as unknown as { __setLang: (value: string) => void }).__setLang("es");
    expect(localText(parts, ", ")).toBe("Respondió Kilo AI Gateway · kilo-auto/free, terminó en 1.5\u00a0s");
    expect(localText([["e429", { t: { durationMs: 42000 } }]], ", ")).toBe("Vuelve a probar en 42\u00a0seg");
  });

  it("keeps error notes, Stopped, the waiting label and compare meta in step with the language", () => {
    const script = scriptText();
    const setLang = scriptBlock("function setLang(");
    expect(setLang).toContain("applyStaticText();");
    expect(setLang).toContain("refreshLocalText();");
    expect(scriptBlock("function errorNode(")).toMatch(/localNode\("p", \{ className: "stopped" \}, info\.parts\)/);
    expect(scriptBlock("function friendlyError(")).toContain('info("e429", "", { t: { durationMs:');
    expect(scriptBlock("function thinkingNode(")).toContain('dataset: { i18nAria: "waiting" }');
    const runPane = scriptBlock("async function runPane(");
    expect(runPane).not.toMatch(/meta\.textContent\s*=/);
    expect(runPane).toContain("setLocalText(meta, metaParts(extra));");
    expect(script).not.toContain('`${t("you")}: `');
    expect(scriptBlock("function userMessageNode(")).toContain('[el("span", { dataset: { i18n: "you" }, text: t("you") }), ": "]');
  });

  it("puts the server's English detail behind a Details disclosure", () => {
    const body = scriptBlock("function errorNode(");
    expect(body).toMatch(/el\("details", \{ className: "err-more" \}, \[\s*el\("summary", \{ dataset: \{ i18n: "errDetails" \}/);
    expect(body).toContain('el("p", { className: "detail", text: info.detail })');
  });

  it("labels the hop that answers now so Spanish does not read as 'the next one answers'", () => {
    const table = i18nTable();
    expect(table.es?.hopNext).toBe("responde ahora");
    expect(table.es?.routesLede).not.toContain(table.es?.hopNext ?? "");
  });

  it("keeps every number with its unit when a countdown wraps", () => {
    const table = i18nTable();
    for (const lang of ["en", "es"]) {
      for (const key of ["unitS", "unitM", "unitMOnly", "unitH"]) {
        const value = table[lang]?.[key] ?? "";
        expect(value, `${lang}.${key}`).toMatch(/\}\u00a0/);
        expect(value, `${lang}.${key}`).not.toMatch(/\} [a-z]/);
      }
    }
    expect(scriptBlock("function formatSeconds(")).toContain("\\u00a0s");
  });
});

describe("dashboard Markdown rendering", () => {
  type Block = { type: string; [key: string]: unknown };
  type Token = { type: string; text?: string; href?: string; children?: Token[] };
  type Md = { parseBlocks: (text: string) => Block[]; inlineTokens: (text: string) => Token[]; safeHref: (raw: string) => string };
  const md = (): Md => {
    const script = scriptText();
    const constants = ["FENCE", "HEADING", "RULE", "LIST_ITEM", "QUOTE", "TABLE_SEP", "INLINE"].map((name) => {
      const line = new RegExp(`\\n  const ${name} = [^\\n]*;`).exec(script)?.[0];
      expect(line, name).toBeDefined();
      return line ?? "";
    });
    return pageFunctions<Md>(
      ["function isTableStart(", "function tableCells(", "function tableAlign(", "function startsBlock(", "function parseBlocks(", "function safeHref(", "function inlineTokens("],
      ["parseBlocks", "inlineTokens", "safeHref"],
      constants.join("\n"),
    );
  };
  const flat = (tokens: Token[]): string => tokens.map((token) => (token.children ? `<${token.type}>${flat(token.children)}</${token.type}>` : token.type === "text" ? token.text : `<${token.type}>${token.text}</${token.type}>`)).join("");

  it("parses headings, rules, lists, quotes, tables and code instead of leaving the markers as text", () => {
    const text = ["## ¿Qué es una API REST?", "Texto **normal**.", "### Características", "- Usa verbos HTTP", "  - anidado", "- Es *sin estado*", "", "1. Primero", "", "2. Segundo", "---", "> Una cita", "| Caso | Verbo |", "| :--- | ---: |", "| Leer | GET |", "```js", "const a = 1;", "```"].join("\n");
    const blocks = md().parseBlocks(text);
    expect(blocks.map((block) => block.type)).toEqual(["heading", "p", "heading", "list", "list", "hr", "quote", "table", "code"]);
    expect(blocks[0]).toMatchObject({ level: 2, text: "¿Qué es una API REST?" });
    expect((blocks[3]?.items as Array<{ indent: number; text: string }>).map((item) => `${item.indent}:${item.text}`)).toEqual(["0:Usa verbos HTTP", "2:anidado", "0:Es *sin estado*"]);
    // A blank line between numbered items keeps one list, so the numbering does not restart.
    expect((blocks[4]?.items as Array<{ num: number }>).map((item) => item.num)).toEqual([1, 2]);
    expect(blocks[7]).toMatchObject({ head: ["Caso", "Verbo"], align: ["", "right"], rows: [["Leer", "GET"]] });
    expect(blocks[8]).toMatchObject({ type: "code", lang: "js", text: "const a = 1;" });
  });

  it("tolerates half-streamed text", () => {
    const { parseBlocks } = md();
    expect(parseBlocks("| a | b |").map((block) => block.type)).toEqual(["p"]);
    expect(parseBlocks("| a | b |\n| --- | --- |")).toMatchObject([{ type: "table", head: ["a", "b"], rows: [] }]);
    expect(parseBlocks("```py\nprint(1)")).toMatchObject([{ type: "code", lang: "py", text: "print(1)" }]);
    expect(parseBlocks("1. ")).toMatchObject([{ type: "list", items: [{ ordered: true, num: 1, text: "" }] }]);
    expect(parseBlocks("- a\n1. b").map((block) => block.type)).toEqual(["list", "list"]);
  });

  it("strips a list item's indent from a fenced block under it, so «Copiar» copies the code as written", () => {
    const { parseBlocks } = md();
    const text = ["1. Instala:", "   ```bash", "   npm install", "     --save-dev x", "   ```", "2. Prueba:", "  ```", "  npm test", " ```"].join("\n");
    const code = parseBlocks(text).filter((block) => block.type === "code");
    expect(code).toMatchObject([{ lang: "bash", text: "npm install\n  --save-dev x", closed: true }, { lang: "", text: "npm test", closed: true }]);
    // Only the opening fence's own indent goes: a less indented line loses what it has, nothing more.
    expect(parseBlocks("  ```\n x\nyy\n    z\n  ```")).toMatchObject([{ type: "code", text: "x\nyy\n  z" }]);
  });

  it("formats inline code, bold, italics and safe links, but not snake_case or arithmetic", () => {
    const { inlineTokens } = md();
    expect(flat(inlineTokens("Use `npm i`, **bold `x`** and *italic* or _this_."))).toBe("Use <code>npm i</code>, <strong>bold <code>x</code></strong> and <em>italic</em> or <em>this</em>.");
    expect(flat(inlineTokens("snake_case_name and 2 * 3 * 4 and a*b*c"))).toBe("snake_case_name and 2 * 3 * 4 and a*b*c");
    const link = inlineTokens("See [the docs](https://example.com/a?b=1).");
    expect(link[1]).toMatchObject({ type: "link", href: "https://example.com/a?b=1" });
    expect(flat(inlineTokens("[x](javascript:alert(1)) [y](/relative) [z](data:text/html,hi)"))).toBe("[x](javascript:alert(1)) [y](/relative) [z](data:text/html,hi)");
  });

  it("only links http and https, and builds anchors that cannot reach the opener", () => {
    const { safeHref } = md();
    expect(safeHref("https://example.com")).toBe("https://example.com/");
    expect(safeHref("http://localhost:3000/x")).toBe("http://localhost:3000/x");
    for (const bad of ["javascript:alert(1)", "JAVASCRIPT:alert(1)", "data:text/html,x", "/relative", "vbscript:x", "file:///etc/passwd"]) expect(safeHref(bad), bad).toBe("");
    expect(scriptBlock("function tokenNode(")).toContain('el("a", { href: token.href, target: "_blank", rel: "noopener noreferrer" }, children)');
  });
});

describe("dashboard small screens", () => {
  /** The body of the first @media block whose query starts with `query`. */
  function mediaBlock(query: string): string {
    const css = styleText();
    const start = css.indexOf(`@media ${query}`);
    expect(start, query).toBeGreaterThan(-1);
    let depth = 0;
    for (let index = css.indexOf("{", start); index < css.length; index += 1) {
      if (css[index] === "{") depth += 1;
      if (css[index] === "}") depth -= 1;
      if (depth === 0) return css.slice(css.indexOf("{", start) + 1, index);
    }
    return "";
  }

  it("keeps the vertical padding of the log and the dock below 900px", () => {
    const small = mediaBlock("(max-width: 899px)");
    expect(small).toMatch(/\.column \{ padding-left: 14px; padding-right: 14px; \}/);
    expect(small).not.toMatch(/\.column \{[^}]*padding:/);
  });

  it("keeps the model menu inside the screen on phones", () => {
    expect(mediaBlock("(max-width: 899px)")).toMatch(/\.menu \{ position: fixed;[^}]*left: 16px; right: 16px;[^}]*max-width: none;/);
  });

  it("draws focus rings inside the boxes that sit in clipping scrollers", () => {
    expect(styleText()).toMatch(/\.recent-open:focus-visible, \.recent-del:focus-visible, \.codeblock pre:focus-visible \{ outline-offset: -2px; \}/);
  });

  it("gives touch targets at least 44px below 900px", () => {
    const small = mediaBlock("(max-width: 899px)");
    expect(small).toMatch(/\.icon-btn, \.icon-btn-lg, \.send \{ width: 44px; height: 44px; \}/);
    const rule = /\n\s*([^{}]+)\{ min-height: 44px; \}/.exec(small)?.[1] ?? "";
    for (const selector of [".side-btn", ".nav a", ".recent-open", ".menu-item", ".btn", ".pill select", ".seg button", ".idle-hops summary", ".model-btn"]) {
      expect(rule.split(",").map((item) => item.trim()), selector).toContain(selector);
    }
  });

  it("keeps the composer one line high before and after the first send", () => {
    expect(scriptBlock("function autoGrow(")).toContain('input.style.height = input.value ? `${input.scrollHeight}px` : "";');
    expect(styleText()).toMatch(/\.box textarea::placeholder \{[^}]*white-space: nowrap;[^}]*text-overflow: ellipsis;/);
    expect((i18nTable().es?.promptPh ?? "").length).toBeLessThanOrEqual(40);
  });

  it("hides the keyboard hint on touch screens", () => {
    expect(styleText()).toContain("@media (hover: none) and (pointer: coarse) { .hint { display: none; } }");
  });

  it("keeps a provider's command and its copy button together, and the request count in the header", () => {
    const row = scriptBlock("function providerRow(");
    expect(row).toMatch(/el\("span", \{ className: "cmd-pill" \}, \[\s*el\("code", \{ text: command \}\),\s*el\("button"/);
    expect(row).toMatch(/providerBadge\(item\),\s*el\("span", \{ className: "prov-req", text: requests \}\),\s*\]\),/);
  });
});

const TOKEN = "fv-local-test-token-0123456789";
let gateway: RunningGateway;

function rawGet(path: string, headers: Record<string, string> = {}): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const req = request(
      { host: "127.0.0.1", port: gateway.port, path, method: "GET", headers: { host: `127.0.0.1:${gateway.port}`, ...headers } },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
      },
    );
    req.on("error", reject);
    req.end();
  });
}

describe("font route", () => {
  beforeEach(async () => {
    gateway = await startGateway({
      catalog: testCatalog({ alpha: "http://127.0.0.1:9", beta: "http://127.0.0.1:9", gamma: "http://127.0.0.1:9" }),
      config: testConfig({ port: 0, token: TOKEN }),
      keys: {},
      version: "test",
      log: () => undefined,
    });
  });

  afterEach(async () => {
    await gateway?.close();
  });

  it("serves a shipped woff2 with the font type and a day of caching", async () => {
    const name = (await readdir(dashboardFontsDir())).find((file) => file.endsWith(".woff2"));
    expect(name).toBeDefined();
    const response = await rawGet(`/assets/fonts/${name ?? ""}`);
    expect(response.status).toBe(200);
    expect(response.headers["content-type"]).toBe("font/woff2");
    expect(response.headers["cache-control"]).toBe("public, max-age=86400");
    // Every woff2 file starts with the "wOF2" signature.
    expect(response.body.subarray(0, 4).toString("latin1")).toBe("wOF2");
  });

  it("rejects traversal and unknown names with 404", async () => {
    for (const path of [
      "/assets/fonts/..%2f..%2fpackage.json",
      "/assets/fonts/..%2F..%2Fsrc%2Fgateway%2Fserver.ts",
      "/assets/fonts/..%5c..%5cpackage.json",
      "/assets/fonts/OFL.txt",
      "/assets/fonts/nope.woff2",
      "/assets/fonts/",
    ]) {
      const response = await rawGet(path);
      expect(response.status, path).toBe(404);
    }
  });

  it("keeps the Host check in front of fonts", async () => {
    const name = (await readdir(dashboardFontsDir())).find((file) => file.endsWith(".woff2")) ?? "";
    const response = await rawGet(`/assets/fonts/${name}`, { host: `evil.example:${gateway.port}` });
    expect(response.status).toBe(421);
  });
  it("never passes a conditional null to replaceChildren (the DOM would print \"null\")", () => {
    const calls = html.match(/replaceChildren\([^;]*\);/g) ?? [];
    expect(calls.length).toBeGreaterThan(0);
    for (const call of calls) expect(call, call).not.toMatch(/:\s*null\s*[,)]/);
  });
});
