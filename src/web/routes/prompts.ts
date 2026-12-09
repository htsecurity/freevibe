/**
 * `POST /app/api/prompts/:id/answer` (web spec §2.6, §2.8): the first valid answer from an app session
 * wins; the broker decides (409 already-answered, 422 not-offered / invalid-note / invalid-field /
 * invalid-answer, 425 too-early, 404). A project's prompt goes to its service; any other to the hub
 * broker (folder cards, consents), whose answer returns after the bound action ran.
 *
 * F17: a file card's `allow-session` needs the whole diff served to this app session first. A diff that
 * fit the wire (≤ PROMPT_DIFF_MAX_ROWS rows) was served whole by the stream; a cut one needs
 * `GET /prompts/:id/diff`, which serves it (redacted) and records that.
 */
import { redactValue } from "../../agent/service/event-redact.js";
import { PromptAnswerSchema, type AnswerResult, type ClientRef, type PendingPrompt, type PromptAnswer } from "../../agent/service/prompt-broker.js";
import { sha256 } from "../auth.js";
import { PlaneError, requireValid, sendOk, WEB_SMALL_BODY_BYTES } from "../pipeline.js";
import type { PromptAnswered } from "../protocol.js";
import { PROMPT_ANSWER_PATH, PROMPT_DIFF_PATH } from "../schemas.js";
import { diffFitsWire, promptDiff } from "../wire.js";
import { webClient } from "./project-access.js";
import type { RouteContext, RouteSpec } from "./types.js";

const COPY = {
  "not-found": { es: "Esa pregunta ya no existe.", en: "That question no longer exists." },
  "already-answered": { es: "Esa pregunta ya tiene respuesta.", en: "That question was already answered." },
  "not-offered": { es: "Esa opción no estaba en la pregunta.", en: "That option was not offered." },
  "invalid-note": { es: "La nota no vale para esa opción.", en: "The note does not fit that option." },
  "invalid-field": { es: "El campo no vale para esa opción.", en: "The field does not fit that option." },
  "invalid-answer": { es: "La respuesta no es válida.", en: "The answer is not valid." },
  "too-early": { es: "Demasiado pronto: lee la pregunta antes de responder.", en: "Too early: read the question before answering." },
} as const;

function refusal(result: Exclude<AnswerResult, { readonly ok: true }>): PlaneError {
  return new PlaneError(result.status, result.code, COPY[result.code]);
}

/** SC-18: a command answer is tied to its command by hash; the command text never reaches the audit. */
function commandFields(prompt: PendingPrompt): { readonly commandSha256?: string } {
  const request = prompt.detail?.request;
  return request?.kind === "command" ? { commandSha256: sha256(request.command) } : {};
}

/** A project's prompt: its service answers; the audit keeps kind, value and a command's hash (never notes or fields). */
async function answerProjectPrompt(context: RouteContext, id: string, value: PromptAnswer, by: ClientRef): Promise<AnswerResult | undefined> {
  const found = context.services.hub.findPrompt(id);
  if (found === undefined) return undefined;
  const service = found.project.session.service;
  if (diffFitsWire(found.prompt)) service.markFullDiff(id, by);
  const result = service.answer(id, value, by);
  if (result.ok) await context.services.audit.write("prompt.answer", { kind: found.prompt.kind, value: value.value, ...commandFields(found.prompt) });
  return result;
}

async function answerHubPrompt(context: RouteContext, id: string, value: PromptAnswer, by: ClientRef): Promise<AnswerResult> {
  const kind = context.services.consent.broker.pending().find((prompt) => prompt.id === id)?.kind;
  const result = await context.services.consent.answer(id, value, by);
  if (result.ok && kind !== undefined) await context.services.audit.write("prompt.answer", { kind, value: value.value });
  return result;
}

/** A prompt no broker has open: a project's broker that remembers answering it says 409 (first answer won). */
function answeredElsewhere(context: RouteContext, id: string, value: PromptAnswer, by: ClientRef): Exclude<AnswerResult, { readonly ok: true }> | undefined {
  for (const project of context.services.hub.liveProjects()) {
    const result = project.session.service.answer(id, value, by);
    if (!result.ok && result.status !== 404) return result;
  }
  return undefined;
}

async function answer(context: RouteContext): Promise<void> {
  const value = requireValid(PromptAnswerSchema, context.body);
  const [id = ""] = context.params;
  const by = webClient(context);
  const result = (await answerProjectPrompt(context, id, value, by)) ?? (await answerHubPrompt(context, id, value, by));
  if (!result.ok) throw refusal(result.status === 404 ? answeredElsewhere(context, id, value, by) ?? result : result);
  sendOk<PromptAnswered>(context.res, { closed: true });
}

async function fullDiff(context: RouteContext): Promise<void> {
  const [id = ""] = context.params;
  const found = context.services.hub.findPrompt(id);
  const diff = found === undefined ? undefined : promptDiff(found.prompt);
  if (found === undefined || diff === undefined) throw new PlaneError(404, "not-found", COPY["not-found"]);
  const redacted = redactValue(diff, { redact: (text: string) => context.services.redact(found.project.session.redact(text)) });
  found.project.session.service.markFullDiff(id, webClient(context));
  sendOk(context.res, redacted);
}

export const PROMPT_ROUTES: readonly RouteSpec[] = [
  { method: "POST", path: PROMPT_ANSWER_PATH, access: "session", bodyLimit: WEB_SMALL_BODY_BYTES, handle: answer },
  { method: "GET", path: PROMPT_DIFF_PATH, access: "session", handle: fullDiff },
];
