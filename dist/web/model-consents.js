import { randomBytes } from "node:crypto";
/**
 * "Conectar OpenRouter y activar" (web spec §8.4 step 5): the confirm of a market model whose key is missing
 * mints a consentId here. It is single use, lives 10 minutes and is bound to {pid, ref}: S8's key route
 * consumes it with a saved key and then switches exactly that project to exactly that model. A wrong try
 * uses it up too, so a guessed or replayed id never switches anything. One store per hub (the daemon).
 */
export const MODEL_CONSENT_TTL_MS = 10 * 60_000;
const ID_BYTES = 16;
export function createModelConsentStore(options = {}) {
    const clock = options.clock ?? Date.now;
    const held = new Map();
    const sweep = () => {
        const now = clock();
        for (const [id, item] of held)
            if (item.expiresAt < now)
                held.delete(id);
    };
    const consume = (consentId) => {
        const found = held.get(consentId);
        held.delete(consentId);
        if (!found || found.expiresAt < clock())
            return undefined;
        return { pid: found.pid, ref: found.ref };
    };
    return {
        create(pid, ref) {
            sweep();
            const id = randomBytes(ID_BYTES).toString("base64url");
            held.set(id, { pid, ref, expiresAt: clock() + MODEL_CONSENT_TTL_MS });
            return id;
        },
        consume,
        consumeFor(consentId, pid, ref) {
            const binding = consume(consentId);
            return binding !== undefined && binding.pid === pid && binding.ref === ref;
        },
    };
}
