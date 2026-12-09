/**
 * The web client's pure modules (web spec §11 S4): ported from tests/dashboard.test.ts, which evaluated
 * these functions out of the old inline script. They now import the modules the page runs.
 */
import { describe, expect, it } from "vitest";
import { addSaveLoss, apiHistory, capChatMessages, fitChats, NO_SAVE_LOSS, parseChats, saveLossParts, storedMessage, validMessage, type ChatMessage, type SavedChat } from "../web/chat-store.js";
import { checks, parseEnvelope, validAppToken } from "../web/envelope.js";
import { formatDuration, formatSeconds } from "../web/format.js";
import { EN, ES, translate } from "../web/i18n-strings.js";
import { inlineTokens, linkShowsLabel, parseBlocks, safeHref, type InlineToken } from "../web/md-parse.js";
import { launchCode, LEGACY_HASHES, parseHash, routeHash } from "../web/route-parse.js";
import { friendlyError, GatewayError, handleSseLine, readSseBody } from "../web/sse.js";
import { noticeData, parseStatus, routeViews } from "../web/status-model.js";

const streamOf = (text: string): ReadableStream<Uint8Array> =>
  new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(text));
      controller.close();
    },
  });

describe("web client: chat stream", () => {
  it("reports the end of an answer only on [DONE] or a finish_reason", () => {
    const deltas: string[] = [];
    const push = (delta: string): void => void deltas.push(delta);
    expect(handleSseLine('data: {"choices":[{"delta":{"content":"Hi"}}]}', push)).toBe(false);
    expect(handleSseLine('data: {"choices":[{"delta":{},"finish_reason":"stop"}]}', push)).toBe(true);
    expect(handleSseLine("data: [DONE]", push)).toBe(true);
    expect(handleSseLine("data: {not json", push)).toBe(false);
    expect(handleSseLine(": keep-alive", push)).toBe(false);
    expect(deltas).toEqual(["Hi"]);
  });

  it("treats an error frame as a failure even when it also carries choices", () => {
    const noop = (): void => undefined;
    expect(() => handleSseLine('data: {"error":{"message":"boom"}}', noop)).toThrow("boom");
    expect(() => handleSseLine('data: {"error":{"message":"Provider returned error","code":502},"choices":[{"delta":{"content":""},"finish_reason":"error"}]}', noop)).toThrow("Provider returned error");
    expect(() => handleSseLine('data: {"choices":[{"delta":{"content":"x"},"finish_reason":"error"}]}', noop)).toThrow();
  });

  it("fails a stream that ends without [DONE] or a finish_reason, and an answer with no text", async () => {
    const noop = (): void => undefined;
    await expect(readSseBody(streamOf('data: {"choices":[{"delta":{"content":"half"}}]}\n'), noop)).rejects.toMatchObject({ code: "stream_error" });
    await expect(readSseBody(streamOf("data: [DONE]\n"), noop)).rejects.toMatchObject({ code: "empty_answer" });
    const deltas: string[] = [];
    await readSseBody(streamOf('data: {"choices":[{"delta":{"content":"ok"}}]}\r\ndata: [DONE]'), (delta) => void deltas.push(delta));
    expect(deltas).toEqual(["ok"]);
  });

  it("turns failures into friendly I18N parts, with the server's words kept as detail", () => {
    expect(friendlyError(Object.assign(new Error("x"), { name: "AbortError" }))).toMatchObject({ stopped: true, parts: [["stopped"]] });
    expect(friendlyError(new TypeError("fetch failed")).parts).toEqual([["eNetwork"]]);
    expect(friendlyError(new GatewayError(429, "", "slow down", 42)).parts).toEqual([["e429", { t: { durationMs: 42000 } }]]);
    expect(friendlyError(new GatewayError(502, "all_providers_failed", "upstream said no", 0))).toEqual({ parts: [["eAllFailed"]], detail: "upstream said no" });
    expect(friendlyError(new GatewayError(0, "no_token", "", 0)).parts).toEqual([["eNoToken"]]);
    expect(friendlyError(new GatewayError(502, "empty_answer", "", 0)).parts).toEqual([["eEmpty"]]);
  });
});

describe("web client: saved chats", () => {
  const turn = (q: string, a: string): ChatMessage[] => [{ role: "user", content: q }, { role: "assistant", content: a }];
  const chat = (id: string, messages: ChatMessage[], updatedAt = 1): SavedChat => ({ id, title: id, model: "m", updatedAt, messages });
  const size = (list: readonly SavedChat[]): number => JSON.stringify(list).length;

  it("never re-sends an empty answer or the question it answered", () => {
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
    const stored = storedMessage({ role: "assistant", content: "half", by: { provider: "p", model: "m" }, cut: true });
    expect(validMessage(JSON.parse(JSON.stringify(stored)))).toEqual({ role: "assistant", content: "half", by: { provider: "p", model: "m" }, cut: true });
    expect(validMessage({ role: "user", content: "q", by: { provider: "p", model: "m" } })).toEqual({ role: "user", content: "q" });
  });

  it("validates what localStorage holds before using it (untrusted input)", () => {
    expect(parseChats("{not json")).toEqual([]);
    expect(parseChats('{"a":1}')).toEqual([]);
    const raw = JSON.stringify([chat("old", turn("a", "b"), 1), { id: 5 }, chat("new", turn("c", "d"), 2), { ...chat("bad", []), messages: [{ role: "system", content: "x" }] }]);
    expect(parseChats(raw).map((item) => item.id)).toEqual(["new", "old"]);
  });

  it("drops only as many of the oldest chats as needed, never the current one", () => {
    const chats = Array.from({ length: 30 }, (_, index) => chat(`c${index}`, turn(`q${index}`, "x".repeat(1000))));
    const limit = size(chats) - 500;
    let written: readonly SavedChat[] = [];
    const result = fitChats(chats, "c0", (list) => {
      if (size(list) > limit) return false;
      written = list;
      return true;
    });
    expect(result).toEqual({ saved: true, dropped: 1, trimmed: false });
    expect(written.map((item) => item.id)).toEqual(chats.slice(0, 29).map((item) => item.id));
  });

  it("never drops the current chat even when it is the oldest in the list", () => {
    let written: readonly SavedChat[] = [];
    const result = fitChats([chat("a", turn("a", "1")), chat("b", turn("b", "2")), chat("keep", turn("k", "3"))], "keep", (list) => {
      if (list.length > 1) return false;
      written = list;
      return true;
    });
    expect(result).toEqual({ saved: true, dropped: 2, trimmed: false });
    expect(written.map((item) => item.id)).toEqual(["keep"]);
  });

  it("trims the current chat's oldest turns when it alone is too big, and reports a failed save as losing nothing", () => {
    const big = chat("big", [...turn("t0", "y".repeat(500)), ...turn("t1", "y".repeat(500)), ...turn("t2", "y".repeat(500))]);
    let written: readonly SavedChat[] = [];
    const trimmed = fitChats([big, chat("old", turn("o", "z"))], "big", (list) => {
      if (size(list) > 1300) return false;
      written = list;
      return true;
    });
    expect(trimmed).toEqual({ saved: true, dropped: 1, trimmed: true });
    expect(written[0]?.messages.map((message) => message.content.slice(0, 2))).toEqual(["t1", "yy", "t2", "yy"]);
    expect(fitChats([big], "big", () => false)).toEqual({ saved: false, dropped: 0, trimmed: false });
  });

  it("caps one chat's text by dropping its oldest turns and always keeps the last turn", () => {
    const long = Array.from({ length: 12 }, (_, index) => turn(`q${index}`, "z".repeat(100 * 1024))).flat();
    const capped = capChatMessages(long);
    expect(capped.reduce((sum, message) => sum + message.content.length, 0)).toBeLessThanOrEqual(1024 * 1024);
    expect(capped[0]?.role).toBe("user");
    expect(capped.at(-2)?.content).toBe("q11");
    const huge = turn("only", "w".repeat(2 * 1024 * 1024));
    expect(capChatMessages(huge)).toEqual(huge);
  });

  it("keeps a loss reported by the question's save visible after the answer saves cleanly (S4-R1-10)", () => {
    const clean = { saved: true, dropped: 0, trimmed: false };
    const question = addSaveLoss(NO_SAVE_LOSS, { saved: true, dropped: 1, trimmed: false }, false);
    const answer = addSaveLoss(question, clean, false);
    expect(saveLossParts(answer)).toEqual([["chatDropped"]]);
    const more = addSaveLoss(answer, { saved: true, dropped: 2, trimmed: false }, false);
    expect(saveLossParts(more)).toEqual([["chatsDropped", { n: 3 }]]);
    // The next send starts from no loss, so a clean save shows nothing.
    expect(saveLossParts(addSaveLoss(NO_SAVE_LOSS, clean, false))).toEqual([]);
  });

  it("reports a failed save, and a trim over a cap, until a save succeeds (S4-R1-10)", () => {
    const failed = addSaveLoss(NO_SAVE_LOSS, { saved: false, dropped: 0, trimmed: false }, true);
    expect(saveLossParts(failed)).toEqual([["chatNotSaved"]]);
    const capped = addSaveLoss(failed, { saved: true, dropped: 0, trimmed: false }, true);
    expect(saveLossParts(capped)).toEqual([["chatCapped"]]);
    expect(saveLossParts(addSaveLoss(capped, { saved: true, dropped: 0, trimmed: true }, false))).toEqual([["chatTrimmed"]]);
  });
});

describe("web client: languages", () => {
  it("has every string in both languages", () => {
    const es = Object.keys(ES);
    expect(es.length).toBeGreaterThan(50);
    expect(Object.keys(EN).sort()).toEqual([...es].sort());
    for (const key of es) {
      expect(ES[key as keyof typeof ES].trim(), `es.${key}`).not.toBe("");
      expect(EN[key as keyof typeof EN].trim(), `en.${key}`).not.toBe("");
    }
  });

  it("labels the hop that answers now so Spanish does not read as 'the next one answers'", () => {
    expect(ES.hopNext).toBe("responde ahora");
    expect(ES.routesLede).not.toContain(ES.hopNext);
  });

  it("keeps every number with its unit when a countdown wraps", () => {
    for (const table of [ES, EN]) {
      for (const key of ["unitS", "unitM", "unitMOnly", "unitH"] as const) {
        expect(table[key]).toMatch(/\}\u00a0/);
        expect(table[key]).not.toMatch(/\} [a-z]/);
      }
    }
    expect(formatSeconds(1500, "en")).toBe("1.5\u00a0s");
    // S5-R1-06: Spanish seconds use a decimal comma, like the rest of the page.
    expect(formatSeconds(4500, "es")).toBe("4,5\u00a0s");
    expect(formatSeconds(12_000, "es")).toBe("12,0\u00a0s");
    expect(formatDuration(42_000, (key, vars) => translate("es", key, vars))).toBe("42\u00a0s");
  });

  it("uses the §5.5 copy for the gateway being down and the re-entry screen", () => {
    expect(ES.nBodyDown).toContain("¿Sigue abierta la terminal?");
    expect(ES.entryExpired).toBe("freevibe se ha reiniciado. Vuelve a abrir el panel con freevibe web.");
    expect(EN.entryExpired).toBe("freevibe restarted. Open the panel again with freevibe web.");
    expect(translate("es", "originReadOnly", { origin: "http://127.0.0.1:4141" })).toBe("Para seguir chateando, abre http://127.0.0.1:4141");
  });
});

describe("web client: Markdown", () => {
  const flat = (tokens: readonly InlineToken[]): string =>
    tokens.map((token) => ("children" in token ? `<${token.type}>${flat(token.children)}</${token.type}>` : token.type === "text" ? token.text : `<code>${token.text}</code>`)).join("");

  it("parses headings, rules, lists, quotes, tables and code instead of leaving the markers as text", () => {
    const text = ["## ¿Qué es una API REST?", "Texto **normal**.", "### Características", "- Usa verbos HTTP", "  - anidado", "- Es *sin estado*", "", "1. Primero", "", "2. Segundo", "---", "> Una cita", "| Caso | Verbo |", "| :--- | ---: |", "| Leer | GET |", "```js", "const a = 1;", "```"].join("\n");
    const blocks = parseBlocks(text);
    expect(blocks.map((block) => block.type)).toEqual(["heading", "p", "heading", "list", "list", "hr", "quote", "table", "code"]);
    expect(blocks[0]).toMatchObject({ level: 2, text: "¿Qué es una API REST?" });
    expect(blocks[3]).toMatchObject({ items: [{ indent: 0, text: "Usa verbos HTTP" }, { indent: 2, text: "anidado" }, { indent: 0, text: "Es *sin estado*" }] });
    // A blank line between numbered items keeps one list, so the numbering does not restart.
    expect(blocks[4]).toMatchObject({ items: [{ num: 1 }, { num: 2 }] });
    expect(blocks[7]).toMatchObject({ head: ["Caso", "Verbo"], align: ["", "right"], rows: [["Leer", "GET"]] });
    expect(blocks[8]).toMatchObject({ type: "code", lang: "js", text: "const a = 1;" });
  });

  it("tolerates half-streamed text", () => {
    expect(parseBlocks("| a | b |").map((block) => block.type)).toEqual(["p"]);
    expect(parseBlocks("| a | b |\n| --- | --- |")).toMatchObject([{ type: "table", head: ["a", "b"], rows: [] }]);
    expect(parseBlocks("```py\nprint(1)")).toMatchObject([{ type: "code", lang: "py", text: "print(1)" }]);
    expect(parseBlocks("1. ")).toMatchObject([{ type: "list", items: [{ ordered: true, num: 1, text: "" }] }]);
    expect(parseBlocks("- a\n1. b").map((block) => block.type)).toEqual(["list", "list"]);
  });

  it("strips a list item's indent from a fenced block under it, so «Copiar» copies the code as written", () => {
    const text = ["1. Instala:", "   ```bash", "   npm install", "     --save-dev x", "   ```", "2. Prueba:", "  ```", "  npm test", " ```"].join("\n");
    expect(parseBlocks(text).filter((block) => block.type === "code")).toMatchObject([{ lang: "bash", text: "npm install\n  --save-dev x", closed: true }, { lang: "", text: "npm test", closed: true }]);
    expect(parseBlocks("  ```\n x\nyy\n    z\n  ```")).toMatchObject([{ type: "code", text: "x\nyy\n  z" }]);
  });

  it("formats inline code, bold, italics and safe links, but not snake_case or arithmetic", () => {
    expect(flat(inlineTokens("Use `npm i`, **bold `x`** and *italic* or _this_."))).toBe("Use <code>npm i</code>, <strong>bold <code>x</code></strong> and <em>italic</em> or <em>this</em>.");
    expect(flat(inlineTokens("snake_case_name and 2 * 3 * 4 and a*b*c"))).toBe("snake_case_name and 2 * 3 * 4 and a*b*c");
    expect(inlineTokens("See [the docs](https://example.com/a?b=1).")[1]).toMatchObject({ type: "link", href: "https://example.com/a?b=1" });
    expect(flat(inlineTokens("[x](javascript:alert(1)) [y](/relative) [z](data:text/html,hi)"))).toBe("[x](javascript:alert(1)) [y](/relative) [z](data:text/html,hi)");
  });

  it("only links http and https", () => {
    expect(safeHref("https://example.com")).toBe("https://example.com/");
    expect(safeHref("http://localhost:3000/x")).toBe("http://localhost:3000/x");
    for (const bad of ["javascript:alert(1)", "JAVASCRIPT:alert(1)", "data:text/html,x", "/relative", "vbscript:x", "file:///etc/passwd"]) expect(safeHref(bad), bad).toBe("");
  });

  it("SC-10: a link shows its full URL; a label that differs from it (a spoofed one) is shown beside it, never alone (S4-R1-08)", () => {
    const [spoof] = inlineTokens("[https://banco.es/login](https://evil.example/phish)");
    expect(spoof).toMatchObject({ type: "link", href: "https://evil.example/phish" });
    if (spoof?.type !== "link") throw new Error("not a link");
    expect(linkShowsLabel(spoof)).toBe(true);
    const [plain] = inlineTokens("[https://example.com](https://example.com)");
    if (plain?.type !== "link") throw new Error("not a link");
    expect(linkShowsLabel(plain)).toBe(false);
    const [same] = inlineTokens("[https://example.com/a?b=1](https://example.com/a?b=1)");
    if (same?.type !== "link") throw new Error("not a link");
    expect(linkShowsLabel(same)).toBe(false);
    const [named] = inlineTokens("[la documentación](https://example.com/docs)");
    if (named?.type !== "link") throw new Error("not a link");
    expect(linkShowsLabel(named)).toBe(true);
  });

  it("keeps links to the app's own loopback origin as text (SC-10)", () => {
    for (const own of ["http://127.0.0.1:4141/#/ajustes/sistema", "http://localhost:4141/", "http://[::1]:4141/x"]) expect(safeHref(own, "4141"), own).toBe("");
    expect(safeHref("http://127.0.0.1:3000/", "4141")).toBe("http://127.0.0.1:3000/");
    expect(flat(inlineTokens("[panel](http://127.0.0.1:4141/#/entrar)", "4141"))).toBe("[panel](http://127.0.0.1:4141/#/entrar)");
  });
});

describe("web client: routes (§5.1)", () => {
  it("sends every old dashboard hash to its new home", () => {
    expect(LEGACY_HASHES).toEqual({ "#chat": "#/chat", "#comparar": "#/comparar", "#conectar": "#/ajustes/herramientas", "#proveedores": "#/proveedores", "#rutas": "#/ajustes/modelos" });
    expect(parseHash("#conectar")).toEqual({ route: { name: "ajustes", page: "herramientas" }, redirect: "#/ajustes/herramientas" });
    expect(parseHash("#rutas")).toEqual({ route: { name: "ajustes", page: "modelos" }, redirect: "#/ajustes/modelos" });
  });

  it("names the pages and reserves the project routes", () => {
    expect(parseHash("")).toEqual({ route: { name: "home" } });
    expect(parseHash("#/")).toEqual({ route: { name: "home" } });
    expect(parseHash("#/chat")).toEqual({ route: { name: "chat" } });
    expect(parseHash("#/entrar")).toEqual({ route: { name: "entrar" } });
    expect(parseHash("#/ajustes")).toEqual({ route: { name: "ajustes", page: "general" }, redirect: "#/ajustes/general" });
    expect(parseHash("#/ajustes/nope")).toEqual({ route: { name: "ajustes", page: "general" }, redirect: "#/ajustes/general" });
    expect(parseHash("#/p/0123456789abcdef/s/abc_1")).toEqual({ route: { name: "project", pid: "0123456789abcdef", sessionId: "abc_1" } });
    for (const bad of ["#/p/XYZ", "#/chat/extra", "#/%E0%A4%A", "#/unknown", "#/p/0123456789abcdef/s/a/b"]) expect(parseHash(bad), bad).toEqual({ route: { name: "home" }, redirect: "#/" });
    expect(routeHash({ name: "ajustes", page: "sistema" })).toBe("#/ajustes/sistema");
  });

  it("reads a launch code only from an exact #k= fragment (SC-1)", () => {
    const code = "A".repeat(43);
    expect(launchCode(`#k=${code}`)).toBe(code);
    for (const bad of [`#k=${code}x`, `#k=${code.slice(1)}`, `#/k=${code}`, `#k=${code}&x`, "#k="]) expect(launchCode(bad), bad).toBeUndefined();
  });
});

describe("web client: plane envelope and stored token", () => {
  it("accepts only an app token with the issued shape", () => {
    expect(validAppToken("a".repeat(43))).toBe("a".repeat(43));
    for (const bad of [null, undefined, "", "a".repeat(42), "a".repeat(44), `${"a".repeat(42)}=`, `${"a".repeat(42)}<`]) expect(validAppToken(bad)).toBeUndefined();
  });

  it("checks data shapes and keeps the server's localized message", () => {
    expect(parseEnvelope(200, { ok: true, data: { token: "t" } }, checks.token)).toEqual({ ok: true, data: { token: "t" } });
    expect(parseEnvelope(200, { ok: true, data: { token: 5 } }, checks.token)).toEqual({ ok: false, status: 200, code: "malformed" });
    expect(parseEnvelope(429, { ok: false, error: { code: "rate-limit", message: { es: "espera", en: "wait" } } }, checks.token)).toEqual({ ok: false, status: 429, code: "rate-limit", message: { es: "espera", en: "wait" } });
    expect(parseEnvelope(500, "nope", checks.any)).toEqual({ ok: false, status: 500, code: "malformed" });
  });
});

describe("web client: status views", () => {
  const status = parseStatus({
    name: "freevibe",
    version: "0.3.0",
    baseUrl: "http://127.0.0.1:4141/v1",
    catalogVerifiedAt: "2026-12-01",
    providers: [
      { id: "a", name: "Alpha", kind: "cloud", available: true, summary: {}, signupUrl: "", benched: [{ scope: "provider", remainingMs: 60_000 }] },
      { id: "b", name: "Beta", kind: "cloud", available: true, summary: {}, signupUrl: "", benched: [] },
    ],
    routes: [{ alias: "freevibe/coder", description: {}, candidates: [{ provider: "a", model: "m1", ready: true, remainingMs: 0 }, { provider: "b", model: "m2", ready: true, remainingMs: 0 }, { provider: "b", model: "@local", ready: false, remainingMs: 0 }] }],
    usageToday: [],
    models: ["freevibe/coder"],
  });

  it("rejects anything that is not freevibe's status", () => {
    expect(parseStatus({ name: "other" })).toBeUndefined();
    expect(status?.providers.map((item) => item.id)).toEqual(["a", "b"]);
  });

  it("marks a resting provider's hop and the hop that answers now", () => {
    if (!status) throw new Error("status");
    const [route] = routeViews(status, 1_000_000);
    expect(route?.hops.map((hop) => hop.state)).toEqual(["resting", "next", "nolocal"]);
  });

  it("shows the gateway-down notice first, and none while a provider is ready", () => {
    expect(noticeData(status, "down", false, 0)).toMatchObject({ tone: "error", title: "nTitleDown" });
    expect(noticeData(status, "up", false, 0)).toBeNull();
  });
});
