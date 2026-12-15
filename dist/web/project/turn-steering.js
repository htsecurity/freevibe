import { randomUUID } from "node:crypto";
import { stripTerminal } from "../../lib/sanitize.js";
const matches = (a, b) => !!a && !!b
    && a.who === "grok" && a.who === b.who && a.grant === b.grant && a.model === b.model && a.level === b.level;
const same = (a, b) => a.kind === "web" && b.kind === "web" && a.id !== "" && a.id === b.id;
const plain = (text) => !!text.trim() && text.length <= 8000 && !/^[!/]/u.test(text.trimStart())
    && !/(?:^|\s)@\S/u.test(text) && stripTerminal(text) === text;
/** This object lives for just one run. A second click cannot spawn another
 * run. A different chat, agent, account grant, or pending permission can't
 * acquire its sender. The original queue item never comes from the browser. */
export function turnSteering(p) {
    const turn = randomUUID();
    const selection = p.plan.selection;
    const messages = [];
    let send;
    let flight;
    const receipts = new Map();
    const candidate = (id) => {
        const row = p.queued(id);
        return row && same(row.by, p.owner) && matches(selection, row.plan.selection) && !row.plan.images?.length
            && plain(row.text) ? row : undefined;
    };
    function offer(next) {
        send = next;
        const visible = next && selection?.who === "grok" && receipts.size < 32;
        p.offer(visible ? { id: turn, model: selection.model, level: selection.level } : undefined);
    }
    async function submit(by, input) {
        if (input.turn !== turn || !same(p.owner, by) || !matches(selection, input.acp)
            || (input.itemId === undefined) === (input.text === undefined))
            return "stale";
        const { itemId } = input;
        const key = JSON.stringify([input.sessionId, input.text, itemId]);
        const old = receipts.get(input.clientMsgId);
        if (old)
            return key === old.key ? old.result : "stale";
        if (!send || flight || receipts.size >= 32 || !p.available(input.sessionId))
            return "stale";
        const queued = itemId ? candidate(itemId) : undefined;
        const value = queued?.text ?? input.text;
        const queuedBy = queued?.by;
        const queuedPlan = queued?.plan;
        if (!value || !plain(value))
            return "stale";
        // Install the idempotency record before the asynchronous checks. Even two
        // calls arriving in the same tick share the exact same invocation.
        const handler = send;
        const attempt = async () => {
            if (!await p.plan.enabled().catch(() => false) || (queued && !await queued.plan.enabled().catch(() => false))
                || send !== handler || !p.available(input.sessionId))
                return "refused";
            const text = p.clean(value);
            if (!plain(text))
                return "refused";
            if (queued && itemId) {
                const current = candidate(itemId);
                if (!current || current.by !== queuedBy || current.plan !== queuedPlan || current.text !== value)
                    return "refused";
            }
            // Nothing awaits between claiming this exact item and writing to the
            // already-running peer. Auto-drain and Edit cannot also consume it.
            if (itemId && !p.remove(itemId))
                return "refused";
            let delivery;
            try {
                delivery = await handler(text);
            }
            catch {
                delivery = "unknown";
            }
            if (delivery === "sent" || delivery === "received") {
                const after = p.latestStep();
                messages.push({ text, during: delivery, after });
                p.accepted(text, input.clientMsgId, delivery, after);
            }
            else if (queued)
                p.held(value, delivery);
            return delivery;
        };
        flight = attempt().finally(() => { flight = undefined; });
        receipts.set(input.clientMsgId, { key, result: flight });
        if (receipts.size === 32)
            p.offer(undefined);
        return flight;
    }
    return {
        offer, submit,
        eligible: (id) => !!send && !!candidate(id),
        // Close first. Pending RPCs are settled by peer.close or the short RPC
        // deadline before committing the turn and draining ordinary messages.
        async finish() {
            if (send)
                offer(undefined);
            await flight;
            return messages.splice(0);
        },
    };
}
