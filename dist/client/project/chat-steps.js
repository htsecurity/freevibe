const tail = (nodes) => nodes.reduce((id, n) => Math.max(id, n.id), 0);
export const latestStep = (work) => tail(work?.nodes ?? []);
function anchor(items) {
    for (let i = items.length - 1; i >= 0; i--) {
        const row = items[i];
        if (row?.kind === "user" && !row.during)
            return row.id;
    }
}
/** No history of raw events, tool arguments, auth or account data. Keep the
 * last few live turns' public step snapshots. On relaunch the service also
 * supplies its last durable board, if there is one. */
export function traceWork(model, board, note) {
    const next = board === model.work ? model : { ...model, work: board };
    if (board.owner === "freevibe")
        return next;
    const key = anchor(model.items);
    if (!key)
        return next;
    const runs = model.traces ?? [];
    const previous = runs.at(-1);
    const same = previous?.key === key && previous.at === board.at;
    const nodes = board.nodes.filter(n => n.source !== "freevibe").sort((a, b) => a.id - b.id);
    if (!nodes.length && !note && !same)
        return next;
    const notes = same ? previous.notes : [];
    const trace = { key, at: board.at, nodes, omitted: board.omitted ?? 0,
        notes: note ? [...notes, { ...note, after: tail(nodes) }].slice(-24) : notes };
    return { ...next, traces: [...(same ? runs.slice(0, -1) : runs).slice(-11), trace] };
}
function turn(run, body) {
    const answer = body.find((v) => v.kind === "assistant");
    const text = answer?.text ?? "";
    const messages = body.filter((v) => v.kind === "user" && !!v.during);
    const native = run.nodes.some(n => n.source === "acp");
    const output = [];
    let group = [], omitted = run.omitted;
    const prefix = "run-" + run.key + "-";
    const flush = () => {
        const first = group[0];
        if (!first)
            return;
        output.push({ kind: "steps", id: prefix + first.id, nodes: group, omitted });
        group = [];
        omitted = 0;
    };
    const notes = [...run.notes], updates = [...messages];
    function inserts(before) {
        while (notes[0] && notes[0].after < before) {
            const note = notes[0];
            notes.shift();
            if (text.trim() !== note.text.trim()) {
                flush();
                output.push({ kind: "comment", id: note.id, text: note.text });
            }
        }
        while (updates[0] && (updates[0].after ?? 0) < before) {
            flush();
            output.push(updates[0]);
            updates.shift();
        }
    }
    let cursor = 0;
    for (const node of run.nodes) {
        const end = node.afterText ?? 0;
        // The safe delta can arrive just after the tool signal. Never split a
        // word, a streaming sentence or a UTF-16 pair at a stale offset.
        if (native && end > cursor && end <= text.length &&
            (end === text.length || text[end] === "\n" || text[end - 1] === "\n")) {
            flush();
            const chunk = text.slice(cursor, end).trim();
            if (chunk)
                output.push({ kind: "comment", id: prefix + "text-" + cursor, text: chunk });
            cursor = end;
        }
        inserts(node.id);
        group.push(node);
    }
    flush();
    inserts(Infinity);
    const tailText = cursor ? text.slice(cursor).replace(/^\n{1,2}/u, "") : text;
    const rest = [];
    for (const item of body) {
        if (item.kind === "user" && item.during)
            continue;
        if (item === answer && cursor > 0) {
            if (tailText.trim())
                rest.push({ ...answer, text: tailText });
        }
        else
            rest.push(item);
    }
    // Notices and permission information still precede the action they govern.
    const at = rest.findIndex(item => item.kind === "assistant" || item.kind === "tool" || item.kind === "summary" || item.kind === "error");
    const first = at < 0 ? rest.length : at;
    return [...rest.slice(0, first), ...output, ...rest.slice(first)];
}
/** A presentation projection only. The original conversation, citation source
 * and the exact user input to the agent are independent of this preference. */
export function chatSteps(model) {
    if (!model.traces?.length)
        return model.items;
    const out = [];
    const log = new Map(model.traces.map(run => [run.key, run]));
    let current;
    let batch = [];
    for (const item of model.items) {
        if (item.kind === "user" && !item.during) {
            if (current)
                out.push(...turn(current, batch));
            batch = [];
            current = log.get(item.id);
            out.push(item);
        }
        else if (current)
            batch.push(item);
        else
            out.push(item);
    }
    if (current)
        out.push(...turn(current, batch));
    return out;
}
