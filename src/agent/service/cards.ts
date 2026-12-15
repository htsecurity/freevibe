/**
 * Shared CardSpec builders (web spec §1.2 cards.ts, §1.5, D7) for the permission, question, quota and
 * consent cards the TUI shows today. The option values, their order, the default and the cancel value
 * come from the core rules (permissions/prompt-rules.ts), so both clients offer the same answers; a
 * dangerous request never gets a session option. Text the model, a file or the network controls (the
 * command, the why, the path, the diff) is not in the card: it travels in the prompt's `detail`. Pure.
 *
 * Folder and yes/cancel confirm cards are in cards-confirm.ts, re-exported here.
 */
import type { OtherAgentClient } from "../permissions/changes.js";
import { domainToUnicode } from "node:url";
import { isAfterChanges, isDangerous, isIdnHost, offeredPermissionValues, offersSessionGrant, type PermissionChoice } from "../permissions/prompt-rules.js";
import type { AnswerOrigin, LoopError, LoopQuestion, PermissionRequest } from "../types.js";
import { revealInvisible } from "../../lib/sanitize.js";
import { clockTime } from "../../usage/reset-time.js";
import { fill, joinLocalized, same, type CardOption, type CardSpec, type Localized } from "./card-spec.js";
import { ACCEPT_ALL_COPY, AFTER_CHANGES_COPY, COMMON_COPY, FULL_MODE_COPY, MODEL_FAILED_COPY, PAID_COPY, PERMISSION_COPY, QUESTION_COPY, QUOTA_COPY, WEB_COPY } from "./copy.js";
import { formatUsd } from "../orchestrator/pricing.js";
import { yesCancelCard } from "./cards-confirm.js";
import { PERMISSION_KEY_GUARD_MS } from "./prompt-guard.js";

export * from "./cards-confirm.js";

type CommandRequest = Extract<PermissionRequest, { kind: "command" }>;
type FileRequest = Extract<PermissionRequest, { kind: "file" }>;
type WebRequest = Extract<PermissionRequest, { kind: "web" }>;

const tagged = (title: Localized, tag: Localized): Localized => joinLocalized([title, tag], COMMON_COPY.titleSeparator);

/* ───────────────────────── Permission cards ───────────────────────── */

/** How the dirty card names another agent's client (F4): the same word in both languages. */
const OTHER_AGENT_NAMES: Readonly<Record<OtherAgentClient, string>> = { tui: "terminal", headless: "freevibe -p", web: "web" };

export function otherAgentName(client: OtherAgentClient): string {
  return OTHER_AGENT_NAMES[client];
}

export interface PermissionCardOptions {
  /** §5.3: the once-per-session sentence on the first command card. */
  readonly firstCommand?: boolean;
  /** F4: the other agent's client, for the dirty card's extra line (S3 sets it). */
  readonly otherAgentClient?: string;
  /**
   * F17: a file card's session option needs the whole diff first (`requires:"full-diff"`); the broker
   * refuses it from a client that was not served it. The service sets it; the TUI always shows the whole diff.
   */
  readonly fullDiffSession?: boolean;
}

const tellOption = (): CardOption => ({ value: "deny-tell", label: PERMISSION_COPY.denyTell, note: { prompt: PERMISSION_COPY.notePrompt, required: false } });

function permissionLabel(request: PermissionRequest, value: PermissionChoice): Localized {
  const dangerous = isDangerous(request);
  const afterChanges = request.kind === "command" && isAfterChanges(request);
  const onceOnly = request.kind === "command" && (dangerous || afterChanges);
  switch (value) {
    case "deny": return dangerous && request.kind === "command" ? PERMISSION_COPY.noRecommended : COMMON_COPY.no;
    case "allow": return onceOnly || request.kind === "mcp" || request.kind === "web" ? COMMON_COPY.yesOnce : COMMON_COPY.yes;
    case "allow-session":
      if (request.kind === "web") return fill(WEB_COPY.session, { h: request.host });
      return afterChanges ? AFTER_CHANGES_COPY.acceptRisk : request.kind === "file" ? PERMISSION_COPY.fileSession : PERMISSION_COPY.commandSession;
    case "deny-tell": return PERMISSION_COPY.denyTell;
    case "show-diff": return PERMISSION_COPY.showDiff;
  }
}

function permissionOptions(request: PermissionRequest, options: PermissionCardOptions): CardOption[] {
  const needsDiff = options.fullDiffSession === true && request.kind === "file";
  return offeredPermissionValues(request).map((value): CardOption => {
    if (value === "deny-tell") return tellOption();
    const option: CardOption = { value, label: permissionLabel(request, value) };
    return needsDiff && value === "allow-session" ? { ...option, requires: "full-diff" } : option;
  });
}

function commandTitle(request: CommandRequest): Localized {
  if (isDangerous(request)) return tagged(PERMISSION_COPY.commandTitle, PERMISSION_COPY.dangerousTag);
  if (request.classification.level === "amber") return tagged(PERMISSION_COPY.commandTitle, PERMISSION_COPY.carefulTag);
  return PERMISSION_COPY.commandTitle;
}

/** Our own warnings under the command, in the TUI's order (reasons, hidden characters, project code, no grant, first command). */
function commandBody(request: CommandRequest, options: PermissionCardOptions): Localized[] {
  const { classification } = request;
  return [
    ...classification.reasons,
    ...(isDangerous(request) && classification.level !== "red" ? [PERMISSION_COPY.commandInvisible] : []),
    ...(classification.runsProjectCode ? [PERMISSION_COPY.runsProjectCode] : []),
    ...(offersSessionGrant(request) ? [] : [PERMISSION_COPY.noSessionGrant]),
    ...(options.firstCommand ? [PERMISSION_COPY.firstCommand] : []),
  ];
}

function afterChangesBody(request: CommandRequest, options: PermissionCardOptions): Localized[] {
  if (request.otherAgent !== true) return [AFTER_CHANGES_COPY.body];
  const other = options.otherAgentClient !== undefined ? fill(AFTER_CHANGES_COPY.otherAgent, { client: options.otherAgentClient }) : AFTER_CHANGES_COPY.otherAgentUnnamed;
  return [AFTER_CHANGES_COPY.body, other];
}

function fileTitle(request: FileRequest): Localized {
  const base = request.diff.isNewFile ? PERMISSION_COPY.createFileTitle : PERMISSION_COPY.changeFileTitle;
  return isDangerous(request) ? tagged(base, PERMISSION_COPY.invisibleTag) : base;
}

function fileBody(request: FileRequest): Localized[] {
  return [
    ...(isDangerous(request) ? [PERMISSION_COPY.fileInvisible] : []),
    request.diff.isNewFile ? PERMISSION_COPY.createQuestion : PERMISSION_COPY.changeQuestion,
  ];
}

/** F8: the Unicode form of a punycode host, every invisible character spelled out; undefined for a plain host. */
export function idnUnicodeHost(host: string): string | undefined {
  if (!isIdnHost(host)) return undefined;
  return String(revealInvisible(domainToUnicode(host) || host));
}

function webBody(request: WebRequest): Localized[] {
  const unicode = idnUnicodeHost(request.host);
  return [
    fill(WEB_COPY.site, { h: request.host }),
    ...(unicode !== undefined ? [fill(WEB_COPY.idn, { u: unicode })] : []),
    ...(request.redirectFrom !== undefined ? [fill(WEB_COPY.redirect, { f: request.redirectFrom })] : []),
    WEB_COPY.risk,
    ...(isDangerous(request) ? [PERMISSION_COPY.fileInvisible] : []),
  ];
}

function cardTitle(request: PermissionRequest): Localized {
  switch (request.kind) {
    case "mcp": return request.protocol === "acp" ? {es:"¿Permitir esta acción de " + request.server + "?",en:"Allow this action from " + request.server + "?"} : { es: "¿Enviar estos datos a la herramienta MCP?", en: "Send this data to the MCP tool?" };
    case "file": return fileTitle(request);
    case "web": return isDangerous(request) ? tagged(WEB_COPY.title, PERMISSION_COPY.invisibleTag) : WEB_COPY.title;
    case "command": return isAfterChanges(request) ? AFTER_CHANGES_COPY.title : commandTitle(request);
  }
}

function cardBody(request: PermissionRequest, options: PermissionCardOptions): Localized[] {
  switch (request.kind) {
    case "mcp": return request.protocol === "acp" ? [
      { es:"Revisa los datos antes de dar permiso una vez. La acción la ejecuta el cliente oficial con su propia configuración.", en:"Check the inputs before allowing this once. The official client will perform the action using its own settings." },
    ] : [
      { es: "El servidor puede actuar con sus propios permisos. La respuesta se incluirá en el chat y se enviará al modelo.", en: "The server can act with its own permissions. The result will be included in the chat and sent to the model." },
    ];
    case "file": return fileBody(request);
    case "web": return webBody(request);
    case "command": return isAfterChanges(request) ? afterChangesBody(request, options) : commandBody(request, options);
  }
}

function cardTone(request: PermissionRequest): CardSpec["tone"] {
  if (isDangerous(request)) return "danger";
  if (request.kind === "mcp") return "careful";
  if (request.kind === "command" && (isAfterChanges(request) || request.classification.level === "amber")) return "careful";
  return "normal";
}

/**
 * `permission/command`, `permission/file` and `permission/web`, the dirty card included (D16). The web
 * card's address itself travels in the prompt's detail, like the command and the diff.
 */
export function permissionCard(request: PermissionRequest, options: PermissionCardOptions = {}): CardSpec {
  const cardOptions = permissionOptions(request, options);
  return {
    title: cardTitle(request),
    body: cardBody(request, options),
    tone: cardTone(request),
    options: cardOptions,
    defaultValue: cardOptions[0]?.value ?? "deny",
    cancelValue: "deny",
    keyGuardMs: PERMISSION_KEY_GUARD_MS,
  };
}

/* ───────────────────────── Questions ───────────────────────── */

/** `provider › served model`, or the requested model marked "(requested)" (the TUI's originLabel words). */
export function originText(origin: AnswerOrigin): Localized {
  if (origin.served !== undefined) return same(`${origin.provider} › ${origin.served}`);
  return fill({ en: "{p} › {m} {r}", es: "{p} › {m} {r}" }, { p: origin.provider, m: origin.model, r: PERMISSION_COPY.requestedModel });
}

/** HTTP statuses that mean "busy right now" rather than "broken". */
const BUSY_STATUSES: ReadonlySet<number> = new Set([503, 529]);

/** The model-failed card's body: what happened, in plain words. */
export function modelFailedReason(error: LoopError): Localized {
  switch (error.kind) {
    case "no_providers": return MODEL_FAILED_COPY.busy;
    case "http": return BUSY_STATUSES.has(error.status) ? MODEL_FAILED_COPY.busy : MODEL_FAILED_COPY.failed;
    case "stall": return MODEL_FAILED_COPY.slow;
    case "empty": return MODEL_FAILED_COPY.empty;
    default: return MODEL_FAILED_COPY.failed;
  }
}

/** A local ref's own name as the cards show it (`ollama/qwen3:8b` → `qwen3:8b`). */
export function localModelName(ref: string): string {
  const slash = ref.indexOf("/");
  return slash > 0 ? ref.slice(slash + 1) : ref;
}

/** `question/model-failed` (one model for everything): retry with it, another model, the local model, stop. */
function modelFailedCard(question: Extract<LoopQuestion, { kind: "model-failed" }>): CardSpec {
  const local = question.localModel;
  return {
    title: fill(MODEL_FAILED_COPY.title, { m: question.model }),
    body: [modelFailedReason(question.error)],
    tone: "normal",
    options: [
      { value: "retry", label: fill(MODEL_FAILED_COPY.retry, { m: question.model }) },
      { value: "pick-model", label: MODEL_FAILED_COPY.pickModel },
      ...(local !== undefined ? [{ value: "use-local", label: fill(MODEL_FAILED_COPY.useLocal, { local: localModelName(local) }) }] : []),
      { value: "stop", label: MODEL_FAILED_COPY.stop },
    ],
    defaultValue: "retry",
    cancelValue: "stop",
    keyGuardMs: 0,
  };
}

/** `question/repeating`, `question/markup-leak`, `question/spend-checkpoint` and `question/model-failed`. */
export function questionCard(question: Exclude<LoopQuestion, { kind: "quota" }>): CardSpec {
  const unguarded = { tone: "normal", cancelValue: "stop", keyGuardMs: 0 } as const;
  switch (question.kind) {
    case "repeating":
      return {
        ...unguarded,
        title: fill(QUESTION_COPY.repeatingTitle, { n: question.times }),
        body: [fill(QUESTION_COPY.repeatingBody, { t: question.tool })],
        options: [
          { value: "continue", label: QUESTION_COPY.continue },
          { value: "stop", label: COMMON_COPY.stop },
          { value: "tell", label: QUESTION_COPY.tell, note: { prompt: PERMISSION_COPY.notePrompt, required: false } },
        ],
        defaultValue: "continue",
      };
    case "markup-leak": {
      // One model: no route to retry on, so the user picks another model (/modelo) instead.
      const other = question.single === true
        ? { value: "pick-model", label: MODEL_FAILED_COPY.pickModel }
        : { value: "retry-other-model", label: QUESTION_COPY.retryOtherModel };
      return {
        ...unguarded,
        title: QUESTION_COPY.markupLeakTitle,
        body: [fill(QUESTION_COPY.markupLeakBody, { o: originText(question.origin) })],
        options: [other, { value: "stop", label: COMMON_COPY.stop }],
        defaultValue: other.value,
      };
    }
    case "spend-checkpoint":
      return {
        ...unguarded,
        title: fill(QUESTION_COPY.spendTitle, { s: formatUsd(question.spentUsd) }),
        body: [fill(QUESTION_COPY.spendEvery, { e: formatUsd(question.everyUsd) }), QUESTION_COPY.spendCap],
        options: [
          { value: "stop", label: COMMON_COPY.stop },
          { value: "continue", label: QUESTION_COPY.continue },
        ],
        defaultValue: "stop",
      };
    case "model-failed":
      return modelFailedCard(question);
  }
}

/** What the quota card says (the provider rows travel in the prompt's detail). */
export interface QuotaCardFacts {
  /** The route or model the turn was using. */
  readonly model: string;
  readonly waitUntil: { readonly at: number; readonly basis: "provider" | "freevibe" };
  /** Option 3 only with a tools-capable local model. */
  readonly localModel?: string;
  /** Providers with no key yet; the first two are named. */
  readonly addKeySuggestions: readonly string[];
  /** One model for everything: «Elegir otro modelo…» too, and `localModel` is a concrete ref. */
  readonly single?: boolean;
}

/** The use-local option's words: the team's local route (Ollama · name), or the single model's concrete local ref. */
export function quotaLocalLabel(facts: Pick<QuotaCardFacts, "single">, localModel: string): Localized {
  return facts.single === true ? fill(MODEL_FAILED_COPY.useLocal, { local: localModelName(localModel) }) : fill(QUOTA_COPY.useLocal, { m: localModel });
}

function quotaOptions(facts: QuotaCardFacts, time: string): CardOption[] {
  const names = facts.addKeySuggestions.slice(0, 2);
  const add = names.length > 0 ? fill(QUOTA_COPY.addKeyNamed, { n: joinLocalized(names.map(same), QUOTA_COPY.or) }) : QUOTA_COPY.addKey;
  return [
    { value: "wait-until", label: fill(QUOTA_COPY.waitOption, { t: time }) },
    { value: "add-key", label: add },
    ...(facts.localModel !== undefined ? [{ value: "use-local", label: quotaLocalLabel(facts, facts.localModel) }] : []),
    ...(facts.single === true ? [{ value: "pick-model", label: MODEL_FAILED_COPY.pickModel }] : []),
    { value: "stop", label: QUOTA_COPY.stopHere },
  ];
}

/** `question/quota` (§7.6): wait, add a free key, the local model, or stop. */
export function quotaCard(facts: QuotaCardFacts, timeZone: string): CardSpec {
  const time = clockTime(facts.waitUntil.at, timeZone);
  return {
    title: fill(QUOTA_COPY.title, { m: fill(PERMISSION_COPY.quoted, { t: facts.model }) }),
    body: [
      fill(facts.waitUntil.basis === "provider" ? QUOTA_COPY.waitProvider : QUOTA_COPY.waitFreevibe, { t: time }),
      QUOTA_COPY.saved,
      QUOTA_COPY.ownCounts,
    ],
    tone: "normal",
    options: quotaOptions(facts, time),
    defaultValue: "wait-until",
    cancelValue: "stop",
    keyGuardMs: 0,
  };
}

/* ───────────────────────── Consents ───────────────────────── */

/** `consent/full-mode`: Full on the host (the sandbox and chat-only need none). */
export function fullModeCard(): CardSpec {
  return yesCancelCard(FULL_MODE_COPY.title, FULL_MODE_COPY.body, "careful");
}

/** `consent/accept-all`: Accept all on the host (spec 2026-12-11); the sandbox refuses it, chat-only needs none. */
export function acceptAllCard(): CardSpec {
  return yesCancelCard(ACCEPT_ALL_COPY.title, ACCEPT_ALL_COPY.body, "danger");
}

export interface PaidModelFacts {
  readonly model: string;
  /** Prices already formatted ("$0.30"). */
  readonly inputPrice: string;
  readonly outputPrice: string;
  readonly provider: string;
  /** OpenRouter must be connected first ("Conectar OpenRouter y activar"). */
  readonly needsConnect: boolean;
  readonly pricingUrl?: string;
}

const pricingLinks = (url: string | undefined): Pick<CardSpec, "links"> =>
  url !== undefined && url.startsWith("https://") ? { links: [{ label: PAID_COPY.pricingPage, url }] } : {};

type ActivateDefault = "activate" | "cancel";

function activateCard(title: Localized, body: readonly Localized[], activate: Localized, url: string | undefined, defaultValue: ActivateDefault = "cancel"): CardSpec {
  return {
    title,
    body,
    tone: "careful",
    options: [{ value: "activate", label: activate }, { value: "cancel", label: COMMON_COPY.cancel }],
    // §8.4: Cancelar is the default (and the cancel value) of a paid consent: a stray Enter never spends. Only
    // "Conectar OpenRouter y activar" (step 5) is preselected: it opens Conectar; nothing switches before a key.
    defaultValue,
    cancelValue: "cancel",
    keyGuardMs: 0,
    ...pricingLinks(url),
  };
}

/** `consent/paid-model` (§8.4). */
export function paidModelCard(facts: PaidModelFacts): CardSpec {
  const body = [
    fill(PAID_COPY.price, { in: facts.inputPrice, out: facts.outputPrice, p: facts.provider }),
    ...(facts.needsConnect ? [PAID_COPY.needsConnect] : []),
  ];
  const activate = facts.needsConnect ? PAID_COPY.connectAndActivate : PAID_COPY.activate;
  return activateCard(fill(PAID_COPY.title, { m: facts.model }), body, activate, facts.pricingUrl, facts.needsConnect ? "activate" : "cancel");
}

export interface UnknownPriceFacts {
  readonly modelId: string;
  readonly provider: string;
  readonly pricingUrl?: string;
}

/** `consent/unknown-price`: a typed model the live list does not show, on a provider that may charge. */
export function unknownPriceCard(facts: UnknownPriceFacts): CardSpec {
  return activateCard(fill(PAID_COPY.unknownTitle, { m: facts.modelId }), [fill(PAID_COPY.unknownBody, { p: facts.provider })], PAID_COPY.activateAnyway, facts.pricingUrl);
}
