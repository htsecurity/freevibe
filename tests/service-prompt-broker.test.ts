/**
 * PromptBroker (web spec §1.5, §11 S3 "Security: broker validation"): a value that was not offered, a
 * note where none is asked or an empty required note → 422; an answer inside keyGuardMs of the server's
 * open time → 425; a second answer → 409; the prompt stays open after every rejected answer. An option
 * with `requires:"full-diff"` counts as offered to a client only after that client was served the whole
 * diff (F17). Turn prompts resolve to their cancel value on abort, close and the 8 h orphan ceiling; ui
 * prompts expire after 10 min, when a newer prompt of the same kind opens for the same scope, or when
 * their bound target changes. Ids are 128-bit random base64url.
 */
import { describe, expect, it } from "vitest";
import { permissionCard, questionCard, yesCancelCard } from "../src/agent/service/cards.js";
import type { CardSpec } from "../src/agent/service/card-spec.js";
import {
  createPromptBroker,
  decodePermissionAnswer,
  decodeQuestionAnswer,
  PROMPT_ORPHAN_MS,
  PROMPT_UI_TTL_MS,
  TUI_CLIENT,
  type PromptResolution,
} from "../src/agent/service/prompt-broker.js";
import type { ServiceEvent } from "../src/agent/service/service-event.js";
import type { PermissionRequest } from "../src/agent/types.js";

const ORIGIN = { provider: "kilo", model: "m" } as const;
const WEB = { id: "tab-1", kind: "web" } as const;
const OTHER_WEB = { id: "tab-2", kind: "web" } as const;
const PROJECT = { kind: "project", pid: "p1" } as const;

const fileRequest: PermissionRequest = {
  kind: "file", tool: "write_file", requestedBy: ORIGIN, diff: { path: "a.ts", isNewFile: false, added: 1, removed: 0, lines: [] },
};

function setup() {
  let now = 1_000_000;
  const events: ServiceEvent[] = [];
  const broker = createPromptBroker({ clock: () => now, emit: (event) => events.push(event) });
  return { broker, events, advance: (ms: number) => { now += ms; } };
}

const guarded: CardSpec = { ...yesCancelCard({ es: "¿Seguro?", en: "Sure?" }, [], "normal"), keyGuardMs: 250 };

describe("ids", () => {
  it("are 128-bit random base64url and unique", () => {
    const { broker } = setup();
    const ids = Array.from({ length: 50 }, () => broker.open({ kind: "confirm/undo", scope: PROJECT, lifetime: "turn", card: guarded }).prompt.id);
    for (const id of ids) expect(id).toMatch(/^[A-Za-z0-9_-]{22}$/u);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe("ids the redactor would change are drawn again", () => {
  it("skips an id the acceptId check refuses", () => {
    const ids = ["sk-AAAAAAAAAAAAAAAAAAA", "plainIdAAAAAAAAAAAAAAA"];
    const broker = createPromptBroker({ clock: () => 0, newId: () => ids.shift() ?? "x", acceptId: (id) => !id.startsWith("sk-") });
    expect(broker.open({ kind: "confirm/undo", scope: PROJECT, lifetime: "turn", card: guarded }).prompt.id).toBe("plainIdAAAAAAAAAAAAAAA");
  });
});

describe("validation keeps the prompt open", () => {
  it("rejects a value that was not offered with 422 not-offered", () => {
    const { broker } = setup();
    const { prompt } = broker.open({ kind: "confirm/undo", scope: PROJECT, lifetime: "turn", card: { ...guarded, keyGuardMs: 0 } });
    expect(broker.answer(prompt.id, { value: "allow-session" }, WEB)).toEqual({ ok: false, status: 422, code: "not-offered" });
    expect(broker.pending().map((open) => open.id)).toEqual([prompt.id]);
  });

  it("rejects a malformed answer with 422 invalid-answer", () => {
    const { broker } = setup();
    const { prompt } = broker.open({ kind: "confirm/undo", scope: PROJECT, lifetime: "turn", card: { ...guarded, keyGuardMs: 0 } });
    for (const bad of [null, {}, { value: 3 }, { value: "yes", extra: 1 }, { value: "x".repeat(65) }, { value: "yes", note: "n".repeat(4_001) }]) {
      expect(broker.answer(prompt.id, bad, WEB)).toEqual({ ok: false, status: 422, code: "invalid-answer" });
    }
    expect(broker.pending()).toHaveLength(1);
  });

  it("rejects a note on an option without one, and an empty required note, with 422 invalid-note", () => {
    const { broker } = setup();
    const card: CardSpec = {
      ...guarded, keyGuardMs: 0,
      options: [{ value: "yes", label: { es: "Sí", en: "Yes" } }, { value: "tell", label: { es: "Di", en: "Tell" }, note: { prompt: { es: "?", en: "?" }, required: true } }],
    };
    const { prompt } = broker.open({ kind: "question/repeating", scope: PROJECT, lifetime: "turn", card });
    expect(broker.answer(prompt.id, { value: "yes", note: "hola" }, WEB)).toEqual({ ok: false, status: 422, code: "invalid-note" });
    expect(broker.answer(prompt.id, { value: "tell" }, WEB)).toEqual({ ok: false, status: 422, code: "invalid-note" });
    expect(broker.answer(prompt.id, { value: "tell", note: "   " }, WEB)).toEqual({ ok: false, status: 422, code: "invalid-note" });
    expect(broker.pending()).toHaveLength(1);
    expect(broker.answer(prompt.id, { value: "tell", note: "hazlo así" }, WEB)).toEqual({ ok: true });
  });

  it("rejects a field the option does not take, a missing one and one over maxLength with 422 invalid-field", () => {
    const { broker } = setup();
    const card: CardSpec = {
      ...guarded, keyGuardMs: 0,
      options: [{ value: "create", label: { es: "Crear", en: "Create" }, field: { kind: "text", label: { es: "Nombre", en: "Name" }, maxLength: 8 } }, { value: "cancel", label: { es: "No", en: "No" } }],
    };
    const { prompt } = broker.open({ kind: "consent/refused-folder", scope: { kind: "hub" }, lifetime: "ui", card });
    expect(broker.answer(prompt.id, { value: "cancel", field: "x" }, WEB)).toEqual({ ok: false, status: 422, code: "invalid-field" });
    expect(broker.answer(prompt.id, { value: "create" }, WEB)).toEqual({ ok: false, status: 422, code: "invalid-field" });
    expect(broker.answer(prompt.id, { value: "create", field: "123456789" }, WEB)).toEqual({ ok: false, status: 422, code: "invalid-field" });
    expect(broker.answer(prompt.id, { value: "create", field: "app" }, WEB)).toEqual({ ok: true });
  });

  it("rejects an answer inside keyGuardMs of the server's open time with 425 too-early", () => {
    const { broker, advance } = setup();
    const { prompt } = broker.open({ kind: "confirm/undo", scope: PROJECT, lifetime: "turn", card: guarded });
    advance(249);
    expect(broker.answer(prompt.id, { value: "yes" }, WEB)).toEqual({ ok: false, status: 425, code: "too-early" });
    expect(broker.pending()).toHaveLength(1);
    advance(1);
    expect(broker.answer(prompt.id, { value: "yes" }, WEB)).toEqual({ ok: true });
  });

  it("the in-process TUI is not refused with 425: its own view enforces keyGuardMs", () => {
    const { broker } = setup();
    const { prompt } = broker.open({ kind: "confirm/undo", scope: PROJECT, lifetime: "turn", card: guarded });
    expect(broker.answer(prompt.id, { value: "yes" }, TUI_CLIENT)).toEqual({ ok: true });
  });

  it("the first valid answer wins; later ones get 409, unknown ids 404", async () => {
    const { broker, advance, events } = setup();
    const opened = broker.open({ kind: "confirm/undo", scope: PROJECT, lifetime: "turn", card: guarded });
    advance(300);
    expect(broker.answer(opened.prompt.id, { value: "yes" }, WEB)).toEqual({ ok: true });
    expect(broker.answer(opened.prompt.id, { value: "cancel" }, OTHER_WEB)).toEqual({ ok: false, status: 409, code: "already-answered" });
    expect(broker.answer("nope", { value: "yes" }, WEB)).toEqual({ ok: false, status: 404, code: "not-found" });
    await expect(opened.result).resolves.toEqual({ value: "yes", by: "client", client: WEB } satisfies PromptResolution);
    expect(events).toContainEqual({ type: "prompt-closed", id: opened.prompt.id, value: "yes", by: "client" });
    expect(broker.pending()).toEqual([]);
  });
});

describe("requires: full-diff (F17)", () => {
  const card = (): CardSpec => permissionCard(fileRequest, { fullDiffSession: true });

  it("the file card marks its session option", () => {
    expect(card().options.find((option) => option.value === "allow-session")?.requires).toBe("full-diff");
    expect(permissionCard(fileRequest).options.find((option) => option.value === "allow-session")?.requires).toBeUndefined();
  });

  it("is refused until this client was served the whole diff; another client's load does not count", () => {
    const { broker, advance } = setup();
    const { prompt } = broker.open({ kind: "permission/file", scope: PROJECT, lifetime: "turn", card: card(), detail: { request: fileRequest } });
    advance(300);
    expect(broker.answer(prompt.id, { value: "allow-session" }, WEB)).toEqual({ ok: false, status: 422, code: "not-offered" });
    broker.markFullDiff(prompt.id, OTHER_WEB);
    expect(broker.answer(prompt.id, { value: "allow-session" }, WEB)).toEqual({ ok: false, status: 422, code: "not-offered" });
    broker.markFullDiff(prompt.id, WEB);
    expect(broker.answer(prompt.id, { value: "allow-session" }, WEB)).toEqual({ ok: true });
  });

  it("other options never need it", () => {
    const { broker, advance } = setup();
    const { prompt } = broker.open({ kind: "permission/file", scope: PROJECT, lifetime: "turn", card: card(), detail: { request: fileRequest } });
    advance(300);
    expect(broker.answer(prompt.id, { value: "allow" }, TUI_CLIENT)).toEqual({ ok: true });
  });
});

describe("lifetimes", () => {
  it("abort resolves every turn prompt to its cancel value and leaves ui prompts", async () => {
    const { broker, events } = setup();
    const turn = broker.open({ kind: "permission/file", scope: PROJECT, lifetime: "turn", card: permissionCard(fileRequest), detail: { request: fileRequest } });
    const ui = broker.open({ kind: "consent/full-mode", scope: PROJECT, lifetime: "ui", card: guarded, binding: { action: "set-mode", target: "full" } });
    broker.cancelTurn();
    await expect(turn.result).resolves.toEqual({ value: "deny", by: "cancel" });
    expect(events).toContainEqual({ type: "prompt-closed", id: turn.prompt.id, value: "deny", by: "cancel" });
    expect(broker.pending().map((open) => open.id)).toEqual([ui.prompt.id]);
  });

  it("close resolves everything to cancel values", async () => {
    const { broker } = setup();
    const question = broker.open({ kind: "question/repeating", scope: PROJECT, lifetime: "turn", card: questionCard({ kind: "repeating", tool: "grep", times: 3 }) });
    const ui = broker.open({ kind: "confirm/undo", scope: PROJECT, lifetime: "ui", card: guarded });
    broker.close();
    await expect(question.result).resolves.toEqual({ value: "stop", by: "cancel" });
    await expect(ui.result).resolves.toEqual({ value: "cancel", by: "cancel" });
    expect(broker.pending()).toEqual([]);
  });

  it("ui prompts expire after 10 min; turn prompts at the 8 h orphan ceiling", async () => {
    const { broker, advance, events } = setup();
    const ui = broker.open({ kind: "confirm/undo", scope: PROJECT, lifetime: "ui", card: guarded });
    const turn = broker.open({ kind: "question/repeating", scope: PROJECT, lifetime: "turn", card: questionCard({ kind: "repeating", tool: "grep", times: 3 }) });
    expect(ui.prompt.expiresAt).toBe(ui.prompt.createdAt + PROMPT_UI_TTL_MS);
    expect(turn.prompt.expiresAt).toBeUndefined();
    advance(PROMPT_UI_TTL_MS - 1);
    broker.sweep();
    expect(broker.pending()).toHaveLength(2);
    advance(1);
    broker.sweep();
    await expect(ui.result).resolves.toEqual({ value: "cancel", by: "expired" });
    expect(events).toContainEqual({ type: "prompt-closed", id: ui.prompt.id, value: "cancel", by: "expired" });
    advance(PROMPT_ORPHAN_MS);
    broker.sweep();
    await expect(turn.result).resolves.toEqual({ value: "stop", by: "expired" });
    expect(broker.answer(ui.prompt.id, { value: "yes" }, WEB)).toEqual({ ok: false, status: 409, code: "already-answered" });
  });

  it("the TUI's own answer to a turn card left open past the orphan ceiling still counts (no sweep ran)", async () => {
    const { broker, advance } = setup();
    const turn = broker.open({ kind: "permission/file", scope: PROJECT, lifetime: "turn", card: permissionCard(fileRequest), detail: { request: fileRequest } });
    advance(PROMPT_ORPHAN_MS + 1);
    expect(broker.answer(turn.prompt.id, { value: "allow" }, WEB)).toEqual({ ok: false, status: 409, code: "already-answered" });
    const tui = broker.open({ kind: "permission/file", scope: PROJECT, lifetime: "turn", card: permissionCard(fileRequest), detail: { request: fileRequest } });
    advance(PROMPT_ORPHAN_MS + 1);
    expect(broker.answer(tui.prompt.id, { value: "allow" }, TUI_CLIENT)).toEqual({ ok: true });
    await expect(tui.result).resolves.toMatchObject({ value: "allow", by: "client" });
  });

  it("an answer after expiry is refused even before a sweep ran", () => {
    const { broker, advance } = setup();
    const ui = broker.open({ kind: "confirm/undo", scope: PROJECT, lifetime: "ui", card: guarded });
    advance(PROMPT_UI_TTL_MS);
    expect(broker.answer(ui.prompt.id, { value: "yes" }, WEB)).toEqual({ ok: false, status: 409, code: "already-answered" });
  });

  it("a newer ui prompt of the same kind and scope replaces the older one", async () => {
    const { broker } = setup();
    const first = broker.open({ kind: "consent/paid-model", scope: PROJECT, lifetime: "ui", card: guarded });
    const otherScope = broker.open({ kind: "consent/paid-model", scope: { kind: "project", pid: "p2" }, lifetime: "ui", card: guarded });
    const second = broker.open({ kind: "consent/paid-model", scope: PROJECT, lifetime: "ui", card: guarded });
    await expect(first.result).resolves.toEqual({ value: "cancel", by: "expired" });
    expect(broker.pending().map((open) => open.id).sort()).toEqual([otherScope.prompt.id, second.prompt.id].sort());
  });

  it("a ui consent bound to a target is cancelled when the target changes, and its resolution names the binding", async () => {
    const { broker, advance } = setup();
    const paid = broker.open({ kind: "consent/paid-model", scope: PROJECT, lifetime: "ui", card: guarded, binding: { action: "set-model", target: "openrouter/a" } });
    broker.retarget(PROJECT, "set-model", "openrouter/a");
    expect(broker.pending()).toHaveLength(1);
    broker.retarget(PROJECT, "set-model", "openrouter/b");
    await expect(paid.result).resolves.toEqual({ value: "cancel", by: "cancel" });
    const kept = broker.open({ kind: "consent/paid-model", scope: PROJECT, lifetime: "ui", card: guarded, binding: { action: "set-model", target: "openrouter/b" } });
    advance(300);
    broker.answer(kept.prompt.id, { value: "yes" }, WEB);
    await expect(kept.result).resolves.toEqual({ value: "yes", by: "client", client: WEB, binding: { action: "set-model", target: "openrouter/b" } });
  });

  it("a ui consent cannot run a different target: after a retarget its late yes is refused and resolves nothing bound", async () => {
    const { broker, advance } = setup();
    const ran: string[] = [];
    // What a service does with a ui consent: run the bound action only on a confirming answer, for the binding it carries.
    const consent = broker.open({ kind: "consent/paid-model", scope: PROJECT, lifetime: "ui", card: guarded, binding: { action: "set-model", target: "openrouter/a" } });
    const acting = consent.result.then((resolution) => { if (resolution.value === "yes" && resolution.binding) ran.push(resolution.binding.target); });
    advance(300);
    broker.retarget(PROJECT, "set-model", "openrouter/b");
    expect(broker.answer(consent.prompt.id, { value: "yes" }, WEB)).toMatchObject({ ok: false, status: 409 });
    await acting;
    expect(ran).toEqual([]);
    // A consent for another scope's target is untouched by this retarget and cannot be answered with a different binding.
    const other = broker.open({ kind: "consent/paid-model", scope: { kind: "project", pid: "p2" }, lifetime: "ui", card: guarded, binding: { action: "set-model", target: "openrouter/a" } });
    advance(300);
    expect(broker.answer(other.prompt.id, { value: "yes", binding: { action: "set-model", target: "openrouter/b" } }, WEB)).toMatchObject({ ok: false, status: 422 });
    expect(broker.answer(other.prompt.id, { value: "yes" }, WEB)).toEqual({ ok: true });
    await expect(other.result).resolves.toMatchObject({ value: "yes", binding: { action: "set-model", target: "openrouter/a" } });
  });

  it("the open hook gets the raw prompt (the TUI renders from it), pending() lists it, the binding never leaves", () => {
    const seen: string[] = [];
    const broker = createPromptBroker({ clock: () => 0, onOpen: (prompt) => seen.push(prompt.id) });
    const { prompt } = broker.open({ kind: "consent/full-mode", scope: PROJECT, lifetime: "ui", card: guarded, binding: { action: "set-mode", target: "full" } });
    expect(seen).toEqual([prompt.id]);
    expect(JSON.stringify(broker.pending())).not.toContain("set-mode");
  });
});

describe("decoding", () => {
  it("permission answers map to PermissionDecision", () => {
    expect(decodePermissionAnswer({ value: "allow" })).toEqual({ kind: "allow" });
    expect(decodePermissionAnswer({ value: "allow-session" })).toEqual({ kind: "allow-session" });
    expect(decodePermissionAnswer({ value: "deny" })).toEqual({ kind: "deny" });
    expect(decodePermissionAnswer({ value: "deny-tell", note: "usa pnpm" })).toEqual({ kind: "deny", note: "usa pnpm" });
    expect(decodePermissionAnswer({ value: "deny-tell", note: "" })).toEqual({ kind: "deny", note: "" });
    expect(decodePermissionAnswer({ value: "deny-tell" })).toEqual({ kind: "deny", note: "" });
    expect(decodePermissionAnswer({ value: "show-diff" })).toEqual({ kind: "deny" });
  });

  it("question answers map 1:1 to LoopAnswer; wait-until carries the server's time; add-key stops", () => {
    expect(decodeQuestionAnswer({ value: "continue" }, {})).toEqual({ answer: { kind: "continue" } });
    expect(decodeQuestionAnswer({ value: "stop" }, {})).toEqual({ answer: { kind: "stop" } });
    expect(decodeQuestionAnswer({ value: "tell", note: "más corto" }, {})).toEqual({ answer: { kind: "tell", note: "más corto" } });
    // The TUI stops on an empty note (controller.question): the same here.
    expect(decodeQuestionAnswer({ value: "tell", note: "" }, {})).toEqual({ answer: { kind: "stop" } });
    expect(decodeQuestionAnswer({ value: "tell" }, {})).toEqual({ answer: { kind: "stop" } });
    expect(decodeQuestionAnswer({ value: "retry-other-model" }, {})).toEqual({ answer: { kind: "retry-other-model" } });
    expect(decodeQuestionAnswer({ value: "use-local" }, {})).toEqual({ answer: { kind: "use-local" } });
    expect(decodeQuestionAnswer({ value: "wait-until" }, { waitUntil: 42 })).toEqual({ answer: { kind: "wait-until", at: 42 } });
    expect(decodeQuestionAnswer({ value: "wait-until" }, {})).toEqual({ answer: { kind: "stop" } });
    expect(decodeQuestionAnswer({ value: "add-key" }, {})).toEqual({ answer: { kind: "stop" }, openKeys: true });
    expect(decodeQuestionAnswer({ value: "unknown" }, {})).toEqual({ answer: { kind: "stop" } });
  });
});
