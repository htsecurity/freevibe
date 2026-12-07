import { joinSafe, ui } from "../lib/safe-text.js";
import { safeSlice, spaces } from "./theme.js";
import { textWidth } from "./width.js";
import { splitLines, wrapExact, wrapText } from "./wrap.js";
/**
 * Markdown-lite for model text (spec §7.5): bold headings, bullets, `**bold**`, `inline code` in
 * the code colour, fenced code behind a faint gutter (committed when the fence closes; no
 * highlighting), and links as `text (url)`, never OSC 8. Input is SafeText that already passed
 * stripTerminal; the output is built from safe slices of it plus our own styles and constants.
 * A line that carries escape sequences (already styled) is returned unchanged.
 */
const BULLET = ui({ en: "- ", es: "- " });
const OPEN_PAREN = ui({ en: " (", es: " (" });
const CLOSE_PAREN = ui({ en: ")", es: ")" });
const HEADING = /^#{1,6}[ \t]+/;
const BULLET_LINE = /^([ \t]*)[-*+][ \t]+/;
const FENCE = /^[ \t]*```/;
/**
 * The next index at or after `from` whose character passes `test` (the line's length if none),
 * remembered: callers ask with `from` never decreasing, so each character is tested at most once
 * and a line of 100,000 `[` or `` ` `` stays linear (a regex rescans the rest of the line from
 * every unmatched opener).
 */
function nextFinder(line, test) {
    let found = -1;
    return (from) => {
        if (found >= from)
            return found;
        found = Math.max(from, 0);
        while (found < line.length && !test(line[found] ?? ""))
            found += 1;
        return found;
    };
}
const span = (kind, start, end, inner, innerEnd, url = -1) => ({ kind, start, end, inner, innerEnd, url });
/** The span starting at `at`, matching /`([^`]+)`|\*\*([^*]+)\*\*|\[([^\]\n]+)\]\(([^)\s]+)\)/ there. */
function spanAt(line, at, find) {
    const char = line[at];
    if (char === "`") {
        const end = find.tick(at + 1);
        return end > at + 1 && end < line.length ? span("code", at, end + 1, at + 1, end) : undefined;
    }
    if (char === "*" && line[at + 1] === "*") {
        const end = find.star(at + 2);
        return end > at + 2 && line[end + 1] === "*" ? span("bold", at, end + 2, at + 2, end) : undefined;
    }
    if (char !== "[")
        return undefined;
    const textEnd = find.close(at + 1);
    if (textEnd <= at + 1 || line[textEnd + 1] !== "(" || find.newline(at + 1) < textEnd)
        return undefined;
    const url = textEnd + 2;
    const end = find.urlStop(url);
    return end > url && line[end] === ")" ? span("link", at, end + 1, at + 1, textEnd, url) : undefined;
}
/** The inline spans of a line, left to right, in linear time. */
function inlineSpans(line) {
    const find = {
        tick: nextFinder(line, (c) => c === "`"),
        star: nextFinder(line, (c) => c === "*"),
        close: nextFinder(line, (c) => c === "]"),
        newline: nextFinder(line, (c) => c === "\n"),
        urlStop: nextFinder(line, (c) => c === ")" || /\s/.test(c)),
    };
    const spans = [];
    let at = 0;
    while (at < line.length) {
        const found = spanAt(line, at, find);
        if (found)
            spans.push(found);
        at = found ? found.end : at + 1;
    }
    return spans;
}
/** One inline span rendered from slices of the line. */
function inlinePiece(line, piece, theme) {
    const inner = safeSlice(line, piece.inner, piece.innerEnd);
    if (piece.kind === "code")
        return theme.style.code(inner);
    if (piece.kind === "bold")
        return theme.style.bold(inner);
    return joinSafe([inner, OPEN_PAREN, safeSlice(line, piece.url, piece.end - 1), CLOSE_PAREN]);
}
function renderInline(line, theme) {
    const parts = [];
    let last = 0;
    for (const piece of inlineSpans(line)) {
        parts.push(safeSlice(line, last, piece.start), inlinePiece(line, piece, theme));
        last = piece.end;
    }
    parts.push(safeSlice(line, last));
    return joinSafe(parts);
}
/** One line outside a code fence. */
export function renderMarkdownLine(line, theme) {
    if (line.includes("\u001b"))
        return line;
    const heading = HEADING.exec(line);
    if (heading)
        return theme.style.bold(renderInline(safeSlice(line, heading[0].length), theme));
    const bullet = BULLET_LINE.exec(line);
    if (bullet) {
        const indent = spaces((bullet[1] ?? "").replaceAll("\t", "  ").length);
        return joinSafe([indent, BULLET, renderInline(safeSlice(line, bullet[0].length), theme)]);
    }
    return renderInline(line, theme);
}
/** A code line behind the faint gutter, unstyled. */
function codeLine(line, theme) {
    return joinSafe([theme.style.textFaint(theme.glyph.vertical), spaces(1), line]);
}
/** Cells the code gutter takes (`│ `). */
const GUTTER = 2;
/**
 * One prose line rendered and wrapped at word breaks to `width` cells. A bullet keeps a hanging
 * indent, so its continuation rows start under the text, not under the dash.
 */
function proseRows(line, theme, width) {
    const bullet = line.includes("\u001b") ? null : BULLET_LINE.exec(line);
    if (!bullet)
        return wrapText(renderMarkdownLine(line, theme), width);
    const prefix = joinSafe([spaces((bullet[1] ?? "").replaceAll("\t", "  ").length), BULLET]);
    const hang = spaces(textWidth(prefix));
    const body = wrapText(renderInline(safeSlice(line, bullet[0].length), theme), Math.max(1, width - textWidth(prefix)));
    return body.map((row, index) => joinSafe([index === 0 ? prefix : hang, row]));
}
/**
 * `width` (optional, read at every line so a resize applies) is the cells a row may take: prose is
 * wrapped at word breaks to it, and code losslessly to it minus the gutter. Without it rows are
 * returned unwrapped, as before.
 */
export function createMarkdownStream(theme, width) {
    const codeRows = (line) => {
        const columns = width?.();
        const rows = columns === undefined ? [line] : wrapExact(line, Math.max(1, columns - GUTTER), theme.glyph.gap);
        return rows.map((row) => codeLine(row, theme));
    };
    let fence;
    return {
        push(line) {
            if (fence !== undefined) {
                if (!FENCE.test(line)) {
                    fence = [...fence, line];
                    return [];
                }
                const done = fence.flatMap(codeRows);
                fence = undefined;
                return done;
            }
            if (FENCE.test(line)) {
                fence = [];
                return [];
            }
            const columns = width?.();
            return columns === undefined ? [renderMarkdownLine(line, theme)] : proseRows(line, theme, Math.max(1, columns));
        },
        pending: () => (fence ?? []).flatMap(codeRows),
        end() {
            const rest = (fence ?? []).flatMap(codeRows);
            fence = undefined;
            return rest;
        },
    };
}
/** Whole text at once (replayed sessions, a finished answer). */
export function renderMarkdown(text, theme, width) {
    const stream = createMarkdownStream(theme, width);
    return [...splitLines(text).flatMap((line) => stream.push(line)), ...stream.end()];
}
