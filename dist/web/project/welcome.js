import { previousSession, recentSession } from "../../agent/service/handoff.js";
import { shownFacts } from "../../agent/service/model-search.js";
import { gitBranch } from "../../app/git-branch.js";
import { hasKey, readyProviders } from "../../providers/readiness.js";
import { VERSION } from "../../version.js";
export const NO_FOLDER_FACTS = { git: false, subfolder: false, instructions: [] };
export async function welcomeFolderFacts(input) {
    const gitRoot = input.session.instructions.gitRoot;
    const branch = await gitBranch(gitRoot).catch(() => undefined);
    const last = input.resumed ? undefined : recentSession(previousSession(await input.store.list(input.root), input.currentId), input.now);
    return {
        git: gitRoot !== undefined,
        ...(branch !== undefined ? { branch } : {}),
        subfolder: gitRoot !== undefined && gitRoot !== input.root,
        instructions: input.session.instructions.included.map((file) => file.rel),
        ...(last !== undefined ? { lastSession: { ageMs: last.ageMs, firstPrompt: input.redact(last.firstPrompt) } } : {}),
    };
}
function readyOf(gateway) {
    const runtime = gateway.runtime();
    return readyProviders(runtime)
        .filter((provider) => provider.kind === "cloud")
        .map((provider) => ({ name: provider.name, keyless: provider.keyOptional && !hasKey(provider, runtime) }));
}
export function welcomeWire(facts, live) {
    const localModel = live.gateway.runtime().config.localModel;
    const contextTokens = live.gateway.localWindow();
    // A free model's name without the provider's «(free)»: the card adds «gratis» (welcome-view.ts).
    const modelFacts = live.snapshot?.facts !== undefined ? shownFacts(live.snapshot.facts) : undefined;
    return {
        version: VERSION,
        folder: live.folder,
        ...facts,
        mode: live.session.mode(),
        model: live.session.model(),
        ...(modelFacts?.name !== undefined ? { modelName: modelFacts.name } : {}),
        ...(modelFacts !== undefined ? { free: modelFacts.isFree } : {}),
        ready: readyOf(live.gateway),
        ...(localModel !== undefined ? { local: { model: localModel, ...(contextTokens !== undefined ? { contextTokens } : {}) } } : {}),
        roles: live.roles,
        isolated: live.snapshot?.sandbox !== undefined,
        ...(live.snapshot?.sandbox !== undefined ? { sandbox: live.snapshot.sandbox } : {}),
        ...(live.state.effort !== undefined ? { effort: live.state.effort } : {}),
        ...(live.state.budgetUsd !== undefined ? { budgetUsd: live.state.budgetUsd } : {}),
        ...(live.noModel ? { noModel: true } : {}),
        ...(live.teamKept ? { teamKept: true } : {}),
    };
}
