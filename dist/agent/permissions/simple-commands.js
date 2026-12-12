import { awaitsCommandName } from "./wrappers.js";
const FD_NUMBER = /^\d+$/u;
const NETWORK_DEVICE = /^\/dev\/(tcp|udp)\//u;
const NETWORK_PREFIXES = ["/dev/tcp/", "/dev/udp/"];
/** Where bash starts rewriting a target: a `$`, a backquote, a brace list or a glob, anywhere in it. */
const COMPUTED = /[$`{*?[]/u;
/**
 * Whether a redirect target may name /dev/tcp or /dev/udp once bash has expanded it: it does as
 * written, or the text before the first part bash computes (`/dev/$X/h/80`, `$d`, `/dev/tcp$(…)`)
 * could still grow into one. bash matches the expanded string, so `logs/$X` never can.
 */
function mayBeNetworkDevice(value, computedTail) {
    if (NETWORK_DEVICE.test(value))
        return true;
    const cut = value.search(COMPUTED);
    if (cut < 0 && !computedTail)
        return false;
    const prefix = cut < 0 ? value : value.slice(0, cut);
    return NETWORK_PREFIXES.some((device) => device.startsWith(prefix));
}
const isSubstitution = (token) => token?.kind === "op" && (token.op === "$(" || token.op === "`");
/** What bash computes in a redirect word: a parameter, a substitution or a brace list. */
const COMPUTED_WORD = /[$`{}]/u;
function flush(builder, next) {
    const { words, stdin, rewritten, networkRedirect, computedRedirect, computedName, outputs } = builder;
    if (words.length > 0 || networkRedirect || computedRedirect || computedName || outputs.length > 0) {
        builder.done.push({ words, stdin, rewritten, networkRedirect, computedRedirect, outputs, ...(computedName ? { computedName } : {}) });
    }
    builder.words = [];
    builder.outputs = [];
    builder.stdin = next;
    builder.rewritten = false;
    builder.networkRedirect = false;
    builder.computedRedirect = false;
    builder.computedName = false;
}
/**
 * Whether bash rewrites a word before the command sees it: a `$` outside single quotes (`$X`, `$'…'`,
 * `"$P"`), an unquoted brace list (`{--pre,}`), or an unquoted glob at the start (`*`, `--pr[e]`), which
 * can expand to a file named like a flag.
 */
export function isRewritten(raw) {
    let quote = "";
    let braces = false;
    const flagLike = raw.startsWith("-");
    let onlyDashesBefore = true;
    for (let i = 0; i < raw.length; i += 1) {
        const char = raw.charAt(i);
        const leading = onlyDashesBefore;
        onlyDashesBefore &&= char === "-";
        if (quote === "'") {
            if (char === "'")
                quote = "";
        }
        else if (char === "\\") {
            i += 1;
        }
        else if (char === "$") {
            return true;
        }
        else if (quote === '"') {
            if (char === '"')
                quote = "";
        }
        else if (char === "'" || char === '"') {
            quote = char;
        }
        else if (char === "{") {
            braces = true;
        }
        else if (braces && (char === "," || (char === "." && raw.charAt(i + 1) === "."))) {
            return true;
        }
        else if ("*?[".includes(char) && (leading || flagLike)) {
            return true;
        }
    }
    return false;
}
/** What a `<` at `start` is: `<`, `<<` (heredoc) or `<<<` (here-string), read from the source text. */
function inputKind(command, start) {
    if (command.charAt(start + 1) !== "<")
        return "file";
    return command.charAt(start + 2) === "<" ? "herestring" : "heredoc";
}
/**
 * Index after a redirection's target (skips `&`, `>` and `<` glued to it: `>&2`, `&>>`, `<<<`, `<>`, and
 * the `|` of noclobber `>|`); marks a possible network device, a computed word, and records a file
 * written. A heredoc delimiter or here-string text (`isPath` false) is no path.
 */
function skipTarget(tokens, from, builder, isPath, isOutput, command) {
    let i = from;
    const noclobber = tokens[from];
    if (isOutput && noclobber?.kind === "op" && noclobber.op === "|" && command.charAt(noclobber.start - 1) === ">")
        i += 1;
    while (i < tokens.length) {
        const token = tokens[i];
        if (token?.kind !== "op" || (token.op !== "&" && token.op !== ">" && token.op !== "<"))
            break;
        i += 1;
    }
    const target = tokens[i];
    if (isSubstitution(target))
        builder.computedRedirect = true;
    if (isPath && isSubstitution(target))
        builder.networkRedirect = true;
    if (target?.kind !== "word")
        return i;
    if (COMPUTED_WORD.test(target.value))
        builder.computedRedirect = true;
    const next = tokens[i + 1];
    const computedTail = isSubstitution(next) && next?.start === target.end;
    if (isPath && mayBeNetworkDevice(target.value, computedTail))
        builder.networkRedirect = true;
    if (isOutput)
        builder.outputs.push(target.value);
    return i + 1;
}
/** A word that is the fd number of the redirection right after it (`2>`, `0<`). */
function isFdNumber(tokens, i) {
    const word = tokens[i];
    const next = tokens[i + 1];
    return word?.kind === "word" && next?.kind === "op" && (next.op === ">" || next.op === "<") && word.end === next.start && FD_NUMBER.test(word.value);
}
/** The simple commands of `tokenized` (the tokens of `command`), redirections attached to their command. */
export function simpleCommands(command, tokenized) {
    const { tokens } = tokenized;
    const builder = { done: [], words: [], stdin: "none", rewritten: false, networkRedirect: false, computedRedirect: false, computedName: false, outputs: [] };
    const opened = [];
    let insideBackquote = false;
    let i = 0;
    while (i < tokens.length) {
        const token = tokens[i];
        if (token === undefined)
            break;
        if (token.kind === "word") {
            if (!isFdNumber(tokens, i)) {
                if (builder.words.length > 0 && isRewritten(token.raw))
                    builder.rewritten = true;
                builder.words.push(token.value);
            }
            i += 1;
        }
        else if (token.op === ">") {
            i = skipTarget(tokens, i + 1, builder, true, true, command);
        }
        else if (token.op === "<") {
            const kind = inputKind(command, token.start);
            if (builder.stdin !== "pipe" || kind !== "file")
                builder.stdin = kind;
            const readWrite = command.charAt(token.start + 1) === ">";
            i = skipTarget(tokens, i + 1, builder, kind === "file", readWrite, command);
        }
        else {
            const opensSubstitution = token.op === "$(" || (token.op === "`" && !insideBackquote);
            const closesBackquote = token.op === "`" && insideBackquote;
            if (token.op === "`")
                insideBackquote = !insideBackquote;
            if (opensSubstitution && builder.words.length > 0)
                builder.rewritten = true;
            // A `$(` glued to the word before it (`x=$(…)`, `v$(…)`) is part of that word, not a new one.
            const previous = tokens[i - 1];
            const glued = previous?.kind === "word" && previous.end === token.start;
            const namePosition = !glued && awaitsCommandName(builder.words);
            if (opensSubstitution || token.op === "(" || token.op === "<(" || token.op === ">(")
                opened.push({ op: token.op, computedName: opensSubstitution && namePosition });
            const closed = token.op === ")" || closesBackquote ? opened.pop() : undefined;
            flush(builder, token.op === "|" ? "pipe" : "none");
            if (closed?.computedName === true)
                builder.computedName = true;
            i += 1;
        }
    }
    flush(builder, "none");
    return builder.done;
}
/** `$(` or a backquote inside double quotes: a command the tokenizer kept inside a word, never read. */
export function hasQuotedSubstitution(tokenized) {
    const counted = (ops) => ops.filter((op) => op === "$(" || op === "`").length;
    const fromTokens = tokenized.tokens.flatMap((token) => (token.kind === "op" ? [token.op] : []));
    return counted(tokenized.operators) > counted(fromTokens);
}
