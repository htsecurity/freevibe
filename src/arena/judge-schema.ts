/**
 * Reading the AI judge's answer (design "Answer"): the shared extractJsonObject, then a zod schema for
 * these entries' letters. Every text is cleaned as it is parsed (terminal controls and invisible
 * characters out, whitespace to single spaces, secrets redacted, cut to the store's caps), so what
 * passes here is exactly what run.json accepts. A score must be a whole number 0-10 and every letter
 * must appear exactly once; anything else is an issue the one repair request quotes back.
 */
import { z } from "zod";
import { redactWith } from "../agent/fs/secret-set.js";
import type { Localized } from "../catalog/schema.js";
import { extractJsonObject } from "../lib/json-object.js";
import { safeLabel, stripTerminal } from "../lib/sanitize.js";
import type { JudgeLetter } from "./judge-input.js";
import { JUDGE_LINE_CHARS, JUDGE_MAX_PROBLEMS, JUDGE_MAX_STRENGTHS, JUDGE_SUMMARY_CHARS } from "./types.js";

/** Raw answer texts longer than their cap times this are refused rather than cut: the model ignored the shape. */
const RAW_FACTOR = 4;
/** sanitize.ts hasInvisible's class: what run.json refuses in a text. */
const INVISIBLE = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/gu;

/**
 * One line of the judge's text as it is stored: line breaks and tabs become spaces, other invisible
 * characters go, secrets are redacted before the cut, and the result fits `max` UTF-16 units (the
 * store's zod check counts those; safeLabel counts code points).
 */
export function cleanJudgeText(raw: string, secrets: readonly string[], max: number): string {
  const visible = stripTerminal(raw).replace(/[\n\t\r\u2028\u2029]/gu, " ").replace(INVISIBLE, "");
  const redacted = redactWith(visible, secrets);
  let points = max;
  let line: string = safeLabel(redacted, points);
  while (line.length > max && points > 0) {
    points -= line.length - max;
    line = safeLabel(redacted, points);
  }
  return line;
}

const judgeText = (secrets: readonly string[], max: number) =>
  z.string().max(max * RAW_FACTOR).transform((raw) => cleanJudgeText(raw, secrets, max));
const requiredText = (secrets: readonly string[], max: number) => judgeText(secrets, max).refine((text) => text !== "", { message: "must not be empty" });
/** A list of lines: empty lines (after cleaning) are dropped, not refused. */
const lines = (secrets: readonly string[], most: number) =>
  z.array(judgeText(secrets, JUDGE_LINE_CHARS)).transform((items) => items.filter((item) => item !== "")).pipe(z.array(z.string()).max(most));

/** The answer schema for exactly these letters. */
export function judgeAnswerSchema(letters: readonly JudgeLetter[], secrets: readonly string[]) {
  const letter = z.string().refine((value): value is JudgeLetter => (letters as readonly string[]).includes(value), { message: `must be one of ${letters.join(", ")}` });
  const entry = z.object({
    id: letter,
    score: z.int().min(0).max(10),
    verdict: requiredText(secrets, JUDGE_LINE_CHARS),
    strengths: lines(secrets, JUDGE_MAX_STRENGTHS),
    problems: lines(secrets, JUDGE_MAX_PROBLEMS),
  });
  return z.object({
    winner: letter.nullable(),
    summary: requiredText(secrets, JUDGE_SUMMARY_CHARS),
    entries: z.array(entry).max(letters.length * 2),
  }).superRefine((answer, context) => {
    const ids = answer.entries.map((item) => item.id);
    const missing = letters.filter((id) => !ids.includes(id));
    const repeated = ids.filter((id, index) => ids.indexOf(id) !== index);
    if (missing.length > 0 || repeated.length > 0) {
      const parts = [...(missing.length > 0 ? [`missing ${missing.join(", ")}`] : []), ...(repeated.length > 0 ? [`repeated ${[...new Set(repeated)].join(", ")}`] : [])];
      context.addIssue({ code: "custom", path: ["entries"], message: `every entry id must appear exactly once (${parts.join("; ")})`, params: { missing, repeated: [...new Set(repeated)] } });
    }
  });
}

export type JudgeAnswer = z.output<ReturnType<typeof judgeAnswerSchema>>;

/**
 * `issue`: the first problem in English, quoted back to the model in the repair request. `issueText`: the
 * same problem for the user, in their language (zod's own wording stays in the English one).
 */
export type ParsedJudgeAnswer = { readonly ok: true; readonly answer: JudgeAnswer } | { readonly ok: false; readonly issue: string; readonly issueText: Localized };

const NO_JSON: Localized = { en: "no JSON object was found in the answer", es: "no había ningún objeto JSON en la respuesta" };

const listOf = (value: unknown): readonly string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []);

/** The user's words for a schema issue: the entry ids that are missing or repeated, else the field that is wrong. */
function issueText(where: string, issue: z.core.$ZodIssue | undefined): Localized {
  const params = issue?.code === "custom" ? issue.params : undefined;
  if (params !== undefined) {
    const missing = listOf(params.missing);
    const repeated = listOf(params.repeated);
    const en = [...(missing.length > 0 ? [`missing ${missing.join(", ")}`] : []), ...(repeated.length > 0 ? [`repeated ${repeated.join(", ")}`] : [])].join("; ");
    const es = [...(missing.length > 0 ? [`faltan ${missing.join(", ")}`] : []), ...(repeated.length > 0 ? [`repetidas ${repeated.join(", ")}`] : [])].join("; ");
    return { en: `every entry must appear exactly once (${en})`, es: `cada entrada debe aparecer una sola vez (${es})` };
  }
  return { en: `${where}: ${issue?.message ?? "invalid"}`, es: `el campo «${where}» no es válido` };
}

/** The answer, or the first problem in words the repair request can quote (and the user can read). */
export function parseJudgeAnswer(text: string, letters: readonly JudgeLetter[], secrets: readonly string[]): ParsedJudgeAnswer {
  const json = extractJsonObject(text);
  if (json === undefined) return { ok: false, issue: NO_JSON.en, issueText: NO_JSON };
  const parsed = judgeAnswerSchema(letters, secrets).safeParse(json);
  if (parsed.success) return { ok: true, answer: parsed.data };
  const issue = parsed.error.issues[0];
  const where = issue === undefined || issue.path.length === 0 ? "answer" : issue.path.map(String).join(".");
  return { ok: false, issue: `${where}: ${issue?.message ?? "invalid"}`, issueText: issueText(where, issue) };
}
