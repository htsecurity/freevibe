import { isDeepStrictEqual } from "node:util";
import type { Localized } from "../../catalog/schema.js";

export type JsonObject = Readonly<Record<string, unknown>>;

/** `bom`: the file started with a UTF-8 byte order mark (common on Windows); it is written back. */
export type ParsedJson =
  | { ok: true; value: JsonObject; indent: string; bom: boolean }
  | { ok: false; problem: Localized };

const BOM = "\uFEFF";

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Comments or trailing commas: valid JSONC that we refuse to rewrite (it would lose them). */
function looksLikeJsonc(text: string): boolean {
  return /(^|[^:"'])\/\/|\/\*[\s\S]*?\*\/|,\s*[}\]]/.test(text);
}

function detectIndent(text: string): string {
  const match = /\n([ \t]+)\S/.exec(text);
  return match?.[1] ?? "  ";
}

/** Parses a config file strictly. An empty or missing file is an empty object. */
export function parseJsonObject(source: string | undefined, path: string): ParsedJson {
  const bom = source?.startsWith(BOM) ?? false;
  const text = bom ? source?.slice(BOM.length) : source;
  if (text === undefined || text.trim().length === 0) return { ok: true, value: {}, indent: "  ", bom };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return looksLikeJsonc(text)
      ? {
          ok: false,
          problem: {
            en: `${path} has comments or trailing commas (JSONC). freevibe will not rewrite it, so nothing is lost: paste the snippet below into it yourself.`,
            es: `${path} tiene comentarios o comas finales (JSONC). freevibe no lo reescribe para no perder nada: pega tú el fragmento de abajo.`,
          },
        }
      : {
          ok: false,
          problem: {
            en: `${path} is not valid JSON. Fix it first, or paste the snippet below by hand.`,
            es: `${path} no es un JSON válido. Corrígelo primero o pega a mano el fragmento de abajo.`,
          },
        };
  }
  if (!isRecord(raw)) {
    return {
      ok: false,
      problem: { en: `${path} does not contain a JSON object.`, es: `${path} no contiene un objeto JSON.` },
    };
  }
  return { ok: true, value: raw, indent: detectIndent(text), bom };
}

export function stringifyJson(value: unknown, indent = "  "): string {
  return `${JSON.stringify(value, null, indent)}\n`;
}

/** Returns `record[key]` as an object, or an empty one. */
export function childObject(record: JsonObject, key: string): JsonObject {
  const value = record[key];
  return isRecord(value) ? value : {};
}

/** True when the key is missing, null or an empty string. */
export function isUnset(record: JsonObject, key: string): boolean {
  const value = record[key];
  return value === undefined || value === null || value === "";
}

/**
 * The new file text: unchanged (byte for byte) when the merged value equals what was there,
 * so a second run never reformats the user's file.
 */
export function renderJson(before: string | undefined, parsed: { value: JsonObject; indent: string; bom?: boolean }, merged: JsonObject): string {
  if (before !== undefined && isDeepStrictEqual(parsed.value, merged)) return before;
  return `${parsed.bom === true ? BOM : ""}${stringifyJson(merged, parsed.indent)}`;
}

/** Replaces (or appends) the array item whose `key` equals `id`. */
export function upsertBy<T extends JsonObject>(items: readonly unknown[], key: string, id: unknown, item: T): unknown[] {
  const index = items.findIndex((entry) => isRecord(entry) && entry[key] === id);
  if (index < 0) return [...items, item];
  return items.map((entry, position) => (position === index ? item : entry));
}

export function arrayAt(record: JsonObject, key: string): readonly unknown[] {
  const value = record[key];
  return Array.isArray(value) ? value : [];
}
