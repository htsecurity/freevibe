/** Describe what the user is approving, without announcing an entire diff.
 * Keep raw arguments out of the announcement if the same fields are already visible.
 */
export function describeApproval(card, host, body, values, hint, base) {
    const subjects = Array.from(host.querySelectorAll(values ? ".pcard-file, .pcard-host" : ".pcard-file, .pcard-cmd, .pcard-host"));
    const parts = [...subjects, ...body, ...(values ? [values] : []), hint];
    const ids = parts.map((part, index) => {
        part.id = base + "-d" + index;
        return part.id;
    });
    card.setAttribute("aria-describedby", ids.join(" "));
}
