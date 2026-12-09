const REDIRECTS = new Set([">", "<"]);
/** Operators that continue a redirection right after `>`/`<` (`>&1`, `>|file`, `<<<`). */
const REDIRECT_TAILS = new Set([">", "<", "&", "|"]);
const FD_NUMBER = /^\d+$/u;
/**
 * The words of each simple command, without redirections. Linear in the token count: the arrays are
 * local to this call and returned read-only.
 */
export function commandsWithoutRedirects(tokens) {
    const commands = [];
    let current = [];
    let target = false;
    let afterRedirect = false;
    const close = () => {
        if (current.length > 0)
            commands.push(current.map((word) => word.value));
        current = [];
    };
    for (const token of tokens) {
        if (token.kind === "word") {
            if (!target)
                current.push(token);
            target = false;
            afterRedirect = false;
        }
        else if (afterRedirect && REDIRECT_TAILS.has(token.op)) {
            continue;
        }
        else if (REDIRECTS.has(token.op)) {
            const last = current[current.length - 1];
            if (last !== undefined && last.end === token.start && FD_NUMBER.test(last.value))
                current.pop();
            target = true;
            afterRedirect = true;
        }
        else {
            close();
            target = false;
            afterRedirect = false;
        }
    }
    close();
    return commands;
}
