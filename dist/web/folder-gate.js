import { chatOnlyCard, homeFolderCard, refusedFolderCard, trustFolderCard } from "../agent/service/cards-confirm.js";
import { inspectFolder } from "../app/trust.js";
import { revealInvisible } from "../lib/sanitize.js";
import { readyProviders } from "../providers/readiness.js";
import { displayFolder } from "./fs-browse.js";
/** The trust card's facts as the TUI builds them (main.ts): the keyless provider, its hourly limit, training. */
export function trustFactsFrom(runtime) {
    const keyless = readyProviders(runtime).find(({ kind, keyOptional }) => kind === "cloud" && keyOptional);
    if (keyless === undefined)
        return {};
    const hour = keyless.quotas.find(({ unit, window }) => unit === "requests" && window === "hour");
    return {
        keyless: {
            name: keyless.name,
            ...(hour?.limit !== undefined ? { hourlyLimit: hour.limit } : {}),
            sharedNetwork: hour?.scope === "ip",
            mayTrain: keyless.privacy.trainsOnFreeTier !== "no",
        },
    };
}
/**
 * The card's folder as the TUI's first-run card shows it (S5-R2-01): `~/…`, with invisible characters
 * spelled here because the hub stream strips bidi controls from every string.
 */
const folderDetail = (root) => ({ folder: revealInvisible(displayFolder(root)) });
async function ask(deps, kind, card, root) {
    const chain = deps.chain !== undefined ? { chain: deps.chain } : {};
    const facts = { ...(root !== undefined ? folderDetail(root) : {}), ...chain };
    const detail = Object.keys(facts).length > 0 ? { detail: facts } : {};
    const { prompt, result } = deps.broker.open({ kind, scope: { kind: "hub" }, lifetime: "ui", card, ...detail });
    deps.onPrompt(prompt.id);
    const resolution = await result;
    deps.onPrompt(undefined);
    if (resolution.by !== "client")
        return { value: card.cancelValue };
    return { value: resolution.value, ...(resolution.field !== undefined ? { field: resolution.field } : {}) };
}
/** "Crear una carpeta para el proyecto": `createProjectFolder` (only `~/proyectos/<name>`), then inspected again. */
async function created(deps, choice) {
    if (choice.field === undefined)
        return undefined;
    try {
        const root = await deps.createFolder(choice.field);
        return await (deps.inspect ?? inspectFolder)(root);
    }
    catch {
        return undefined;
    }
}
async function chatOnly(deps, from) {
    const choice = await ask(deps, "consent/trust-folder", chatOnlyCard("web"));
    return choice.value === "trust" ? { kind: "chat-only", from } : { kind: "cancelled" };
}
/** Step 2: the refused and home cards; the folder to go on with, or how the chain ended. */
async function placeFolder(deps, check) {
    if (check.kind === "normal")
        return check;
    if (check.kind === "home") {
        const choice = await ask(deps, "consent/home-folder", homeFolderCard(), check.root);
        if (choice.value === "stay")
            return check;
        if (choice.value !== "create")
            return { kind: "cancelled" };
        return (await created(deps, choice)) ?? { kind: "refused" };
    }
    const choice = await ask(deps, "consent/refused-folder", refusedFolderCard(check.reason), check.root);
    if (choice.value === "stay")
        return chatOnly(deps, check.root);
    if (choice.value !== "create")
        return { kind: "cancelled" };
    const next = await created(deps, choice);
    return next === undefined || next.kind === "refused" ? { kind: "refused" } : next;
}
const isOutcome = (value) => !("root" in value);
/** Runs the gate for `path` (already a realpath); `wantChatOnly` is the "Solo chat" button (§5.5). */
export async function runFolderGate(path, wantChatOnly, deps) {
    if (wantChatOnly)
        return chatOnly(deps, path);
    const placed = await placeFolder(deps, await (deps.inspect ?? inspectFolder)(path));
    if (isOutcome(placed))
        return placed;
    const root = placed.root;
    const state = await deps.readState();
    if (state.privacyAck && state.trustedFolders[root] === true)
        return { kind: "project", root };
    const choice = await ask(deps, "consent/trust-folder", trustFolderCard(await deps.trustFacts(), "web"), root);
    if (choice.value !== "trust")
        return { kind: "cancelled" };
    await deps.trust(root);
    return { kind: "project", root };
}
