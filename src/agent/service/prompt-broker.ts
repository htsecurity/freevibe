/**
 * The PromptBroker (web spec §1.5): every question a client must answer is a PendingPrompt with a
 * CardSpec, and only the broker decides whether an answer counts. It keeps the offered option values and
 * rejects, leaving the prompt open:
 *  - a malformed answer, or a value the card did not offer to this client → 422 (`requires:"full-diff"`
 *    counts only after markFullDiff for that client, F17);
 *  - a note on an option without one, or an empty required note → 422 invalid-note; a field likewise;
 *  - an answer within keyGuardMs of the server's open time → 425 (defence in depth; F3 is the client's;
 *    the in-process TUI is exempt, its view already ignores keys that long);
 *  - every answer after the first valid one → 409; an unknown id → 404.
 * Turn prompts resolve to their cancel value on abort (cancelTurn), close and the 8 h orphan ceiling;
 * ui prompts also expire after 10 min, when a newer one of the same kind opens for the same scope, or when
 * their bound `{action, target}` changes (retarget). The binding stays on the server: clients only ever
 * see the prompt. Ids are 128-bit random base64url, a single-use capability. Pure apart from the id
 * source and the clock, both injectable.
 */
import type { ApplyReviewDetail } from "./sandbox-apply.js";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import type { OtherAgent } from "../permissions/changes.js";
import type { LoopAnswer, LoopQuestion, PermissionDecision, PermissionRequest } from "../types.js";
import type { CardOption, CardSpec } from "./card-spec.js";
import type { QuotaCardFacts } from "./cards.js";
import type { ServiceEvent } from "./service-event.js";

/** §1.7 (D10): a turn prompt nobody answers resolves to its cancel value after 8 h. */
export const PROMPT_ORPHAN_MS = 8 * 60 * 60 * 1_000;
/** §1.5: a ui prompt (consent for a click) lives 10 min. */
export const PROMPT_UI_TTL_MS = 10 * 60 * 1_000;
/** Answered ids remembered for the 409; older ones fall back to 404. */
const ANSWERED_MEMORY = 512;
const ID_BYTES = 16;
/** Draws before an id refused by acceptId is used anyway (a 128-bit draw is almost never refused). */
const ID_DRAWS = 16;
const MAX_VALUE = 64;
const MAX_NOTE = 4_000;
const MAX_FIELD = 1_000;
/** §2.10: a `confirm/sandbox-apply` selection names at most this many entries. */
export const MAX_SELECTION = 2_000;

export type PromptKind =
  | "permission/file" | "permission/command" | "permission/web" | "permission/mcp"
  | "question/repeating" | "question/markup-leak" | "question/quota" | "question/spend-checkpoint" | "question/model-failed"
  | "consent/full-mode" | "consent/accept-all" | "consent/paid-model" | "consent/unknown-price" | "consent/trust-folder" | "consent/home-folder" | "consent/refused-folder"
  | "confirm/undo" | "confirm/undo-overwrite" | "confirm/sandbox-resume" | "confirm/sandbox-apply" | "confirm/sandbox-reset" | "confirm/vm-stop"
  | "confirm/provider-test" | "confirm/local-setup" | "confirm/catalog-update" | "confirm/configure-apply" | "confirm/ide-apply"
  | "confirm/plan-apply" | "confirm/key-remove" | "confirm/shutdown" | "confirm/token-rotate";

export type PromptScope = { readonly kind: "hub" } | { readonly kind: "project"; readonly pid: string };
export type PromptLifetime = "turn" | "ui";

/** Structured extras by kind; text the model, a file or the network controls travels here, not in the card. */
export interface PromptDetail {
  readonly request?: PermissionRequest;
  readonly question?: LoopQuestion;
  /** `question/quota`: the facts the card was built from (its wait time is the one `wait-until` resumes at). */
  readonly quota?: QuotaCardFacts;
  /** The dirty card while another agent works on a related root (F4): which client, since when. */
  readonly otherAgent?: OtherAgent;
  /** A folder-gate card's folder as the user knows it (`~/…`, invisible characters spelled), web only (S5-R2-01). */
  readonly folder?: string;
  /** A folder-gate card's chain id (S5-R3-04): the tab that started the chain knows its cards by it, web only. */
  readonly chain?: string;
  /** `confirm/undo` and `confirm/undo-overwrite`: the turn and its files as the undo plan lists them (S6). */
  readonly undo?: { readonly turnId: string; readonly files: readonly { readonly rel: string; readonly state: string; readonly action: string }[] };
  /** `confirm/sandbox-apply`: the review the card was built from (§7.5). */
  readonly applyReview?: ApplyReviewDetail;
  /** `confirm/sandbox-reset`: the first unapplied files that would be lost (§7.2). */
  readonly resetFiles?: readonly string[];
  /** `confirm/sandbox-reset`: the files deleted in the copy among those it names (never applicable, S9a-R1-09). */
  readonly resetDeleted?: readonly string[];
}

export interface PendingPrompt {
  readonly id: string;
  readonly kind: PromptKind;
  readonly scope: PromptScope;
  readonly lifetime: PromptLifetime;
  readonly card: CardSpec;
  readonly detail?: PromptDetail;
  readonly createdAt: number;
  readonly expiresAt?: number;
}

/** Who answers: the in-process TUI, or one web tab. */
export interface ClientRef {
  readonly id: string;
  readonly kind: "tui" | "web";
}

/** The TUI shows the whole diff (or `d` opens it) before any answer, so it satisfies `full-diff` (F17). */
export const TUI_CLIENT: ClientRef = { id: "tui", kind: "tui" };

/** What a ui consent may do once confirmed; checked again by the service before acting. */
export interface PromptBinding {
  readonly action: string;
  readonly target: string;
}

export const PromptAnswerSchema = z
  .object({
    value: z.string().min(1).max(MAX_VALUE),
    note: z.string().max(MAX_NOTE).optional(),
    field: z.string().max(MAX_FIELD).optional(),
    /** Indices of offered, selectable entries (`confirm/sandbox-apply` only, §7.5 step 4); unique. */
    selection: z.array(z.number().int().min(0)).max(MAX_SELECTION).refine((list) => new Set(list).size === list.length).optional(),
  })
  .strict();
export type PromptAnswer = z.infer<typeof PromptAnswerSchema>;

export type AnswerResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly status: 404; readonly code: "not-found" }
  | { readonly ok: false; readonly status: 409; readonly code: "already-answered" }
  | { readonly ok: false; readonly status: 422; readonly code: "invalid-answer" | "not-offered" | "invalid-note" | "invalid-field" }
  | { readonly ok: false; readonly status: 425; readonly code: "too-early" };

export interface PromptResolution {
  readonly value: string;
  readonly by: "client" | "cancel" | "expired";
  readonly note?: string;
  readonly field?: string;
  readonly client?: ClientRef;
  readonly binding?: PromptBinding;
  /** The entries a client chose, all of them among the prompt's `selectable` (checked before it resolves). */
  readonly selection?: readonly number[];
}

export interface OpenPrompt {
  readonly kind: PromptKind;
  readonly scope: PromptScope;
  readonly lifetime: PromptLifetime;
  readonly card: CardSpec;
  readonly detail?: PromptDetail;
  readonly binding?: PromptBinding;
  /** The entry indices an answer may select (§7.5 step 4); without it any selection is refused. */
  readonly selectable?: readonly number[];
}

export interface PromptBrokerOptions {
  readonly clock?: () => number;
  readonly newId?: () => string;
  /** An id the wire redactor would change is drawn again (frames pass redactEvent; the id must survive it). */
  readonly acceptId?: (id: string) => boolean;
  /** `prompt-closed` frames (the caller sends `prompt-open` itself, redacted). */
  readonly emit?: (event: Extract<ServiceEvent, { readonly type: "prompt-closed" }>) => void;
  /** The raw prompt as it opens, before any redaction (the in-process TUI renders from it). */
  readonly onOpen?: (prompt: PendingPrompt) => void;
}

export interface PromptBroker {
  open(request: OpenPrompt): { readonly prompt: PendingPrompt; readonly result: Promise<PromptResolution> };
  answer(id: string, answer: unknown, by: ClientRef): AnswerResult;
  /** F17: this client was served the whole diff of this prompt. */
  markFullDiff(id: string, by: ClientRef): void;
  pending(): readonly PendingPrompt[];
  /** Esc / abort / stop: every turn prompt resolves to its cancel value. */
  cancelTurn(): void;
  /** One prompt resolves to its cancel value (a client could not show or answer it). */
  cancel(id: string): void;
  /** Cancels the ui prompts bound to `action` in `scope` whose target is not `target` (or all of them). */
  retarget(scope: PromptScope, action: string, target?: string): void;
  /** Expires what is due now; the service calls it on a timer and before listing. */
  sweep(): void;
  /** Service close: everything resolves to its cancel value; a prompt opened afterwards resolves to it at once. */
  close(): void;
}

interface Entry {
  readonly prompt: PendingPrompt;
  readonly binding?: PromptBinding;
  readonly selectable?: ReadonlySet<number>;
  readonly served: Set<string>;
  readonly resolve: (resolution: PromptResolution) => void;
}

const newPromptId = (): string => randomBytes(ID_BYTES).toString("base64url");
const sameScope = (a: PromptScope, b: PromptScope): boolean => a.kind === b.kind && (a.kind === "hub" || (b.kind === "project" && a.pid === b.pid));

/** Why `answer` does not fit `option`, or undefined when it does. */
/** The cancel value with no note and no field: Esc, always safe (F3). */
function isBareCancel(card: CardSpec, answer: PromptAnswer): boolean {
  return answer.value === card.cancelValue && answer.note === undefined && answer.field === undefined && answer.selection === undefined;
}

function optionProblem(option: CardOption, answer: PromptAnswer): AnswerResult | undefined {
  if (answer.note !== undefined && option.note === undefined) return { ok: false, status: 422, code: "invalid-note" };
  if (option.note?.required === true && (answer.note ?? "").trim() === "") return { ok: false, status: 422, code: "invalid-note" };
  if (option.field === undefined) return answer.field !== undefined ? { ok: false, status: 422, code: "invalid-field" } : undefined;
  const field = answer.field?.trim() ?? "";
  if (field === "" || field.length > option.field.maxLength) return { ok: false, status: 422, code: "invalid-field" };
  return undefined;
}

export function createPromptBroker(options: PromptBrokerOptions = {}): PromptBroker {
  const clock = options.clock ?? Date.now;
  const newId = options.newId ?? newPromptId;
  const drawId = (): string => {
    let id = newId();
    for (let draw = 1; draw < ID_DRAWS && options.acceptId?.(id) === false; draw += 1) id = newId();
    return id;
  };
  const open = new Map<string, Entry>();
  const answered: string[] = [];
  let closed = false;

  const settle = (entry: Entry, resolution: Omit<PromptResolution, "binding">): void => {
    open.delete(entry.prompt.id);
    answered.push(entry.prompt.id);
    if (answered.length > ANSWERED_MEMORY) answered.shift();
    // Only a client's answer carries the binding: the service acts on nothing else.
    entry.resolve(entry.binding !== undefined && resolution.by === "client" ? { ...resolution, binding: entry.binding } : resolution);
    options.emit?.({ type: "prompt-closed", id: entry.prompt.id, value: resolution.value, by: resolution.by });
  };
  const cancel = (entry: Entry, by: "cancel" | "expired"): void => settle(entry, { value: entry.prompt.card.cancelValue, by });
  const due = (entry: Entry, now: number): boolean =>
    entry.prompt.expiresAt !== undefined ? now >= entry.prompt.expiresAt : now - entry.prompt.createdAt >= PROMPT_ORPHAN_MS;
  const sweep = (): void => {
    const now = clock();
    for (const entry of [...open.values()]) if (due(entry, now)) cancel(entry, "expired");
  };

  return {
    open(request) {
      if (request.lifetime === "ui") {
        for (const entry of [...open.values()]) {
          if (entry.prompt.lifetime === "ui" && entry.prompt.kind === request.kind && sameScope(entry.prompt.scope, request.scope)) cancel(entry, "expired");
        }
      }
      const createdAt = clock();
      const prompt: PendingPrompt = {
        id: drawId(),
        kind: request.kind,
        scope: request.scope,
        lifetime: request.lifetime,
        card: request.card,
        ...(request.detail !== undefined ? { detail: request.detail } : {}),
        createdAt,
        ...(request.lifetime === "ui" ? { expiresAt: createdAt + PROMPT_UI_TTL_MS } : {}),
      };
      // After close nobody can answer: the prompt resolves to its cancel value at once and is never listed.
      if (closed) return { prompt, result: Promise.resolve({ value: request.card.cancelValue, by: "cancel" }) };
      let resolve: (resolution: PromptResolution) => void = () => undefined;
      const result = new Promise<PromptResolution>((done) => { resolve = done; });
      open.set(prompt.id, {
        prompt, served: new Set(), resolve,
        ...(request.binding !== undefined ? { binding: request.binding } : {}),
        ...(request.selectable !== undefined ? { selectable: new Set(request.selectable) } : {}),
      });
      options.onOpen?.(prompt);
      return { prompt, result };
    },

    answer(id, raw, by) {
      const entry = open.get(id);
      if (entry === undefined) return answered.includes(id) ? { ok: false, status: 409, code: "already-answered" } : { ok: false, status: 404, code: "not-found" };
      const now = clock();
      // The in-process TUI's own turn card stays answerable however long it was open, as it always was;
      // a sweep (pending(), a later part's timer) still resolves it at the orphan ceiling.
      const tuiTurn = by.kind === "tui" && entry.prompt.lifetime === "turn";
      if (!tuiTurn && due(entry, now)) {
        cancel(entry, "expired");
        return { ok: false, status: 409, code: "already-answered" };
      }
      const parsed = PromptAnswerSchema.safeParse(raw);
      if (!parsed.success) return { ok: false, status: 422, code: "invalid-answer" };
      const answer = parsed.data;
      // Esc (F3): the cancel value alone is the safe answer, offered or not and inside the key guard too.
      if (isBareCancel(entry.prompt.card, answer)) {
        settle(entry, { value: answer.value, by: "client", client: by });
        return { ok: true };
      }
      const option = entry.prompt.card.options.find((candidate) => candidate.value === answer.value);
      if (option === undefined || (option.requires === "full-diff" && by.kind !== "tui" && !entry.served.has(by.id))) return { ok: false, status: 422, code: "not-offered" };
      const problem = optionProblem(option, answer);
      if (problem !== undefined) return problem;
      // §7.5 step 4: a selection names only entries this prompt offered as selectable (a forged index is refused).
      const selectable = entry.selectable;
      if (answer.selection !== undefined && (selectable === undefined || answer.selection.some((index) => !selectable.has(index)))) {
        return { ok: false, status: 422, code: "not-offered" };
      }
      // The in-process TUI's own view ignores keys for keyGuardMs; its scripted screens answer at once.
      if (by.kind !== "tui" && now - entry.prompt.createdAt < entry.prompt.card.keyGuardMs) return { ok: false, status: 425, code: "too-early" };
      settle(entry, {
        value: answer.value,
        by: "client",
        client: by,
        ...(answer.note !== undefined ? { note: answer.note } : {}),
        ...(answer.field !== undefined ? { field: answer.field.trim() } : {}),
        ...(answer.selection !== undefined ? { selection: answer.selection } : {}),
      });
      return { ok: true };
    },

    markFullDiff(id, by) {
      open.get(id)?.served.add(by.id);
    },

    pending() {
      sweep();
      return [...open.values()].map((entry) => entry.prompt);
    },

    cancelTurn() {
      for (const entry of [...open.values()]) if (entry.prompt.lifetime === "turn") cancel(entry, "cancel");
    },

    cancel(id) {
      const entry = open.get(id);
      if (entry !== undefined) cancel(entry, "cancel");
    },

    retarget(scope, action, target) {
      for (const entry of [...open.values()]) {
        const binding = entry.binding;
        if (binding === undefined || binding.action !== action || !sameScope(entry.prompt.scope, scope)) continue;
        if (target === undefined || binding.target !== target) cancel(entry, "cancel");
      }
    },

    sweep,

    close() {
      closed = true;
      for (const entry of [...open.values()]) cancel(entry, "cancel");
    },
  };
}

/** `permission/*`: allow, allow-session, deny, deny-tell + note (an empty note stops the turn); anything else denies. */
export function decodePermissionAnswer(answer: Pick<PromptAnswer, "value" | "note">): PermissionDecision {
  switch (answer.value) {
    case "allow": return { kind: "allow" };
    case "allow-session": return { kind: "allow-session" };
    case "deny-tell": return { kind: "deny", note: answer.note ?? "" };
    default: return { kind: "deny" };
  }
}

export interface DecodedQuestion {
  readonly answer: LoopAnswer;
  /** `question/quota` add-key: stop, and the clients open the keys screen (`action open-keys`). */
  readonly openKeys?: true;
  /** pick-model (model-failed, single-model quota or markup-leak): stop, and the clients open /modelo (`action open-models`). */
  readonly openModels?: true;
}

/** `question/*` maps 1:1 to LoopAnswer; `wait-until` takes the server-computed time; unknown values stop. */
export function decodeQuestionAnswer(answer: Pick<PromptAnswer, "value" | "note">, facts: { readonly waitUntil?: number }): DecodedQuestion {
  switch (answer.value) {
    case "continue": return { answer: { kind: "continue" } };
    // model-failed: the same model again.
    case "retry": return { answer: { kind: "continue" } };
    case "pick-model": return { answer: { kind: "stop" }, openModels: true };
    // An empty note stops, as the TUI always did.
    case "tell": return { answer: answer.note !== undefined && answer.note !== "" ? { kind: "tell", note: answer.note } : { kind: "stop" } };
    case "retry-other-model": return { answer: { kind: "retry-other-model" } };
    case "use-local": return { answer: { kind: "use-local" } };
    case "wait-until": return { answer: facts.waitUntil !== undefined ? { kind: "wait-until", at: facts.waitUntil } : { kind: "stop" } };
    case "add-key": return { answer: { kind: "stop" }, openKeys: true };
    default: return { answer: { kind: "stop" } };
  }
}
