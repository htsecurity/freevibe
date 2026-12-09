const SPACE = /\s/;
const WORD = /\w/;
const NONE = -1;
const isSpace = (char) => char !== undefined && SPACE.test(char);
const isSolid = (char) => char !== undefined && !SPACE.test(char);
const isWord = (char) => char !== undefined && WORD.test(char);
function seeker(text, hit) {
    let askedFrom = 0;
    let found;
    return (from) => {
        if (found !== undefined && from >= askedFrom && (found === NONE || from <= found))
            return found;
        let index = from;
        while (index < text.length && !hit(index))
            index += 1;
        askedFrom = from;
        found = index < text.length ? index : NONE;
        return found;
    };
}
function seekers(text) {
    const char = (value) => seeker(text, (index) => text[index] === value);
    return {
        newline: char("\n"),
        tick: char("`"),
        star: char("*"),
        underscore: char("_"),
        bracket: char("]"),
        boldClose: seeker(text, (index) => text[index] === "*" && text[index + 1] === "*" && isSolid(text[index - 1])),
        hrefStop: seeker(text, (index) => text[index] === "(" || text[index] === ")" || isSpace(text[index])),
    };
}
/** True when no newline comes after `start` and before `close` (`start` itself is never one). */
const sameLine = (seek, start, close) => {
    const newline = seek.newline(start);
    return newline === NONE || newline > close;
};
function codeAt(text, seek, start) {
    const close = seek.tick(start + 1);
    if (close === NONE || close === start + 1 || !sameLine(seek, start, close))
        return undefined;
    return { kind: "code", start, end: close + 1, inner: text.slice(start + 1, close) };
}
function boldAt(text, seek, start) {
    if (text[start + 1] !== "*" || !isSolid(text[start + 2]))
        return undefined;
    const close = seek.boldClose(start + 3);
    if (close === NONE || !sameLine(seek, start, close))
        return undefined;
    return { kind: "strong", start, end: close + 2, inner: text.slice(start + 2, close) };
}
/** `*x*` or `_x_`, not inside a word: the closer is the next delimiter, which must end the run. */
function emphasisAt(text, seek, start, delimiter) {
    const before = text[start - 1];
    const first = text[start + 1];
    if (isWord(before) || before === delimiter || !isSolid(first) || first === delimiter)
        return undefined;
    const close = (delimiter === "*" ? seek.star : seek.underscore)(start + 1);
    if (close === NONE || !sameLine(seek, start, close) || isSpace(text[close - 1]))
        return undefined;
    const after = text[close + 1];
    if (isWord(after) || after === delimiter)
        return undefined;
    return { kind: "em", start, end: close + 1, inner: text.slice(start + 1, close) };
}
function linkAt(text, seek, start) {
    const close = seek.bracket(start + 1);
    if (close === NONE || close === start + 1 || !sameLine(seek, start, close) || text[close + 1] !== "(")
        return undefined;
    const stop = seek.hrefStop(close + 2);
    if (stop === NONE || stop === close + 2 || text[stop] !== ")")
        return undefined;
    return { kind: "link", start, end: stop + 1, label: text.slice(start + 1, close), href: text.slice(close + 2, stop) };
}
function matchAt(text, seek, start) {
    switch (text[start]) {
        case "`":
            return codeAt(text, seek, start);
        case "*":
            return boldAt(text, seek, start) ?? emphasisAt(text, seek, start, "*");
        case "_":
            return emphasisAt(text, seek, start, "_");
        case "[":
            return linkAt(text, seek, start);
        default:
            return undefined;
    }
}
/** Every inline match in `text`, left to right; the scan goes on after each match's end. */
export function inlineMatches(text) {
    const seek = seekers(text);
    const matches = [];
    let index = 0;
    while (index < text.length) {
        const match = matchAt(text, seek, index);
        if (match === undefined)
            index += 1;
        else {
            matches.push(match);
            index = match.end;
        }
    }
    return matches;
}
