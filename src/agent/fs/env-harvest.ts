/**
 * Harvesting secrets from the project's .env* values for the command set (spec §4.6, T3).
 * A project .env is input the model or a cloned repo controls, so URL userinfo harvesting is one
 * forward pass with capped candidates. (envFileValues still slices the remaining lines for each entry.)
 */

/** Global secrets shorter than this are ignored (same rule as lib/keys.ts redactSecrets). */
export const MIN_GLOBAL_SECRET = 8;
/** .env values shorter than this are not kept (§4.6). */
export const MIN_ENV_SECRET = 12;
/** Extra userinfo candidates kept for a raw password holding `/`, `?` or `#` (see urlUserinfos). */
export const MAX_EXTRA_USERINFOS = 16;
/** An extra userinfo candidate longer than this is not kept (the authority's own one always is). */
export const MAX_USERINFO_LENGTH = 256;

const SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:\/\//;
/** A plain decimal number. Number() alone would also accept 0x…, 0b… and 0o… literals, such as a hex private key. */
const DECIMAL = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
const LETTER = /\p{L}/u;
const NON_LETTER = /[^\p{L}]/u;
const WHITESPACE = /\s/;

function looksSecret(value: string): boolean {
  if (value.length < MIN_ENV_SECRET || WHITESPACE.test(value)) return false;
  if (!LETTER.test(value) || !NON_LETTER.test(value)) return false;
  const lower = value.toLowerCase();
  if (lower === "true" || lower === "false") return false;
  return !DECIMAL.test(value);
}

interface Piece {
  /** Index of the `/`, `?` or `#` that ends the piece, or the text's length. */
  readonly end: number;
  /** Index of the piece's last `@`, or -1. */
  readonly lastAt: number;
  readonly hasColon: boolean;
}

/** One forward scan of the `/`, `?` or `#`-separated piece of `text` that starts at `from`. */
function scanPiece(text: string, from: number): Piece {
  let lastAt = -1;
  let hasColon = false;
  for (let i = from; i < text.length; i += 1) {
    const char = text[i];
    if (char === "/" || char === "?" || char === "#") return { end: i, lastAt, hasColon };
    if (char === "@") lastAt = i;
    else if (char === ":") hasColon = true;
  }
  return { end: text.length, lastAt, hasColon };
}

/**
 * Where the possible userinfos of `rest` (a URL after its scheme) end. The standard one ends at the
 * last `@` of the authority (which ends at the first `/`, `?` or `#`) and is always kept. A raw
 * password may hold `/`, `?`, `#` or `@` (drivers accept it), so when the authority has a `:`, the last
 * `@` of each later piece is a candidate too, up to MAX_EXTRA_USERINFOS candidates of at most
 * MAX_USERINFO_LENGTH characters. Each character is visited once.
 */
function userinfoEnds(rest: string): readonly number[] {
  const authority = scanPiece(rest, 0);
  const ends = authority.lastAt >= 0 ? [authority.lastAt] : [];
  if (!authority.hasColon) return ends;
  const extras: number[] = [];
  for (let start = authority.end + 1; start <= Math.min(rest.length, MAX_USERINFO_LENGTH); ) {
    const piece = scanPiece(rest, start);
    if (piece.lastAt >= 0 && piece.lastAt <= MAX_USERINFO_LENGTH) extras.push(piece.lastAt);
    if (extras.length >= MAX_EXTRA_USERINFOS) break;
    start = piece.end + 1;
  }
  return [...ends, ...extras];
}

/**
 * The possible userinfos of a URL (see userinfoEnds): `postgres://admin:P@ss#w0rd@db` gives `admin:P`
 * and `admin:P@ss#w0rd`. All are kept, so an `@` in the path or query may redact a little too much.
 */
function urlUserinfos(value: string): readonly string[] {
  const scheme = SCHEME.exec(value);
  if (scheme === null) return [];
  const rest = value.slice(scheme[0].length);
  return userinfoEnds(rest).map((at) => rest.slice(0, at));
}

/**
 * One userinfo's secrets: `user:pass@` whole when it reaches the global minimum (8 characters, like
 * every replacement), plus the password alone when it passes the rules. A userinfo with no `:`
 * (`https://TOKEN@host`) is kept when it passes the rules.
 */
function userinfoSecrets(userinfo: string): readonly string[] {
  const colon = userinfo.indexOf(":");
  if (colon < 0) return looksSecret(userinfo) ? [userinfo] : [];
  const literal = `${userinfo}@`;
  const password = userinfo.slice(colon + 1);
  return [...(literal.length >= MIN_GLOBAL_SECRET ? [literal] : []), ...(looksSecret(password) ? [password] : [])];
}

/**
 * What one .env value contributes to the command set: nothing, the value, or for a URL only its
 * userinfo (see urlUserinfos), so `http://localhost:3000` is never kept.
 */
export function keptSecrets(value: string): readonly string[] {
  if (!SCHEME.test(value)) return looksSecret(value) ? [value] : [];
  return urlUserinfos(value).flatMap(userinfoSecrets);
}

const ENV_LINE = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_.-]*)\s*=\s*(.*)$/;

interface RawValue {
  readonly value: string;
  /** Lines consumed after the first one (multi-line quoted values). */
  readonly extraLines: number;
}

function quotedValue(quote: string, rest: string, following: readonly string[]): RawValue {
  const close = rest.indexOf(quote);
  if (close >= 0) return { value: rest.slice(0, close), extraLines: 0 };
  const end = following.findIndex((line) => line.includes(quote));
  // Never closed: judge the first line alone, so the lines after it are still parsed as entries.
  if (end < 0) return { value: rest, extraLines: 0 };
  const closing = (following[end] ?? "").split(quote)[0] ?? "";
  return { value: [rest, ...following.slice(0, end), closing].join("\n"), extraLines: end + 1 };
}

function rawValue(afterEquals: string, following: readonly string[]): RawValue {
  const first = afterEquals.charAt(0);
  if (first === '"' || first === "'" || first === "`") return quotedValue(first, afterEquals.slice(1), following);
  const comment = afterEquals.search(/\s#/);
  return { value: (comment >= 0 ? afterEquals.slice(0, comment) : afterEquals).trim(), extraLines: 0 };
}

/** All values in a .env text (dotenv syntax, lenient). Multi-line values come back with their newlines. */
export function envFileValues(text: string): readonly string[] {
  const lines = text.split(/\r?\n/);
  const values: string[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const match = ENV_LINE.exec((lines[i] ?? "").trim());
    if (match === null) continue;
    const raw = rawValue((match[2] ?? "").trim(), lines.slice(i + 1));
    values.push(raw.value);
    i += raw.extraLines;
  }
  return values;
}

/** The command-set secrets in one .env text. A multi-line value is judged line by line. */
export function harvestEnvSecrets(text: string): readonly string[] {
  return envFileValues(text)
    .flatMap((value) => value.split("\n"))
    .map((line) => line.trim())
    .flatMap(keptSecrets);
}
