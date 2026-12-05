import { isDeepStrictEqual } from "node:util";
import { Document, isMap, isNode, isScalar, parseDocument } from "yaml";
import type { Localized } from "../../catalog/schema.js";

export type ParsedYaml = { ok: true; doc: Document } | { ok: false; problem: Localized };

/** Parses with comments kept. A missing or empty file becomes an empty document. */
export function parseYaml(text: string | undefined, path: string): ParsedYaml {
  if (text === undefined || text.trim().length === 0) return { ok: true, doc: new Document({}) };
  const doc = parseDocument(text);
  if (doc.errors.length > 0) {
    return {
      ok: false,
      problem: {
        en: `${path} is not valid YAML (${doc.errors[0]?.message.split("\n")[0] ?? "parse error"}). Fix it first, or paste the snippet below by hand.`,
        es: `${path} no es un YAML válido (${doc.errors[0]?.message.split("\n")[0] ?? "error de lectura"}). Corrígelo primero o pega a mano el fragmento de abajo.`,
      },
    };
  }
  if (doc.contents !== null && !isMap(doc.contents)) {
    return { ok: false, problem: { en: `${path} is not a YAML mapping.`, es: `${path} no es un mapa YAML.` } };
  }
  return { ok: true, doc };
}

/** Plain JS value at `path` (undefined when missing). */
export function yamlValue(doc: Document, path: readonly (string | number)[]): unknown {
  const node: unknown = doc.getIn(path);
  return isNode(node) ? node.toJSON() : node;
}

export function yamlIsUnset(doc: Document, path: readonly (string | number)[]): boolean {
  const value = yamlValue(doc, path);
  return value === undefined || value === null || value === "";
}

/**
 * Sets `path` to `value` only when it differs (the document is this run's private working copy).
 * Returns whether anything changed.
 */
export function yamlSet(doc: Document, path: readonly (string | number)[], value: unknown): boolean {
  if (isDeepStrictEqual(yamlValue(doc, path), value)) return false;
  // An empty parent (`providers:` with nothing under it) becomes a mapping; setIn cannot descend into null.
  for (let depth = 1; depth < path.length; depth += 1) {
    const prefix = path.slice(0, depth);
    if (doc.hasIn(prefix) && yamlValue(doc, prefix) === null) doc.setIn(prefix, doc.createNode({}));
  }
  // A scalar replaced by a scalar keeps its node, so the user's trailing comment (`key: x  # mine`) stays.
  const existing: unknown = doc.getIn(path, true);
  if (isScalar(existing) && isPlainScalar(value)) {
    existing.value = value;
    return true;
  }
  doc.setIn(path, doc.createNode(value));
  return true;
}

function isPlainScalar(value: unknown): value is string | number | boolean {
  return typeof value === "string" || typeof value === "number" || typeof value === "boolean";
}

function isPlainMap(value: unknown): boolean {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The first key on the way to `path` that holds something other than a mapping (a list, a string...),
 * so `path` cannot be set without replacing the user's value. Undefined when the way is clear.
 * With `leaf: "sequence"` the value at `path` itself must also be a list (or missing/empty).
 */
export function yamlBlockedAt(doc: Document, path: readonly (string | number)[], leaf: "any" | "sequence" = "any"): string | undefined {
  for (let depth = 1; depth < path.length; depth += 1) {
    const value = yamlValue(doc, path.slice(0, depth));
    if (value === undefined || value === null) return undefined;
    if (!isPlainMap(value)) return path.slice(0, depth).join(".");
  }
  if (leaf === "sequence") {
    const value = yamlValue(doc, path);
    if (value !== undefined && value !== null && !Array.isArray(value)) return path.join(".");
  }
  return undefined;
}

/** Print-only reason when a key holds a different kind of value than the tool's format expects. */
export function yamlShapeProblem(file: string, key: string): Localized {
  return {
    en: `In ${file}, "${key}" holds a different kind of value than expected, so freevibe will not change it (that could lose your settings). Add the snippet below by hand.`,
    es: `En ${file}, "${key}" tiene un tipo de valor distinto del esperado, así que freevibe no lo cambia (podrías perder tu configuración). Añade a mano el fragmento de abajo.`,
  };
}

/** Index of the item in the sequence at `path` whose `key` equals `id`, or -1. */
export function yamlIndexBy(doc: Document, path: readonly (string | number)[], key: string, id: string): number {
  const list = yamlValue(doc, path);
  if (!Array.isArray(list)) return -1;
  return list.findIndex((item: unknown) => typeof item === "object" && item !== null && (item as Record<string, unknown>)[key] === id);
}

/** Adds or replaces the item with the same `key` value in the sequence at `path`. Check yamlBlockedAt(…, "sequence") first. */
export function yamlUpsert(doc: Document, path: readonly (string | number)[], key: string, item: Readonly<Record<string, unknown>>): boolean {
  const id = item[key];
  if (typeof id !== "string") return false;
  const list = yamlValue(doc, path);
  const index = yamlIndexBy(doc, path, key, id);
  if (index >= 0) return yamlSet(doc, [...path, index], item);
  if (list !== undefined && list !== null && !Array.isArray(list)) throw new Error(`${path.join(".")} is not a list`);
  if (!Array.isArray(list)) return yamlSet(doc, path, [item]);
  doc.addIn(path, doc.createNode(item));
  return true;
}

/** `{ a: 1 }` or `{a: 1}`: follows the first flow mapping or list in the user's file (the library default is padded). */
function usesFlowPadding(text: string): boolean {
  const match = /(?:^|:[ \t]|-[ \t])[{[]([^}\]\n])/m.exec(text);
  return match?.[1] === undefined || match[1] === " " || match[1] === "\t";
}

/** `key:\n- item` (lists not indented under their key) or the library default `key:\n  - item`. */
function indentsSequences(text: string): boolean {
  const match = /^([ \t]*)[^\s#-][^\n]*:[ \t]*\n\1(-[ \t]|[ \t]+-[ \t])/m.exec(text);
  return match?.[2] === undefined || !match[2].startsWith("-");
}

/**
 * The new file text. Unchanged documents come back byte for byte. Otherwise the user's own lines keep their
 * layout as far as the library allows: no folding of long strings, and their flow-collection and list style.
 */
export function renderYaml(before: string | undefined, doc: Document, changed: boolean): string {
  if (!changed && before !== undefined) return before;
  const source = before ?? "";
  return doc.toString({ lineWidth: 0, flowCollectionPadding: usesFlowPadding(source), indentSeq: indentsSequences(source) });
}
