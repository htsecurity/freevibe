const FROM_STATUS = new Set(["modelName", "free", "effort", "sandbox", "budgetUsd", "noModel"]);
/** `welcome` with the session's live facts from `status`, when a status frame has arrived. */
export function liveWelcome(welcome, status) {
    if (status === undefined)
        return welcome;
    const rest = Object.fromEntries(Object.entries(welcome).filter(([key]) => !FROM_STATUS.has(key)));
    const sameModel = status.model === welcome.model;
    const name = status.facts?.name ?? (sameModel ? welcome.modelName : undefined);
    const free = status.facts?.isFree ?? (sameModel ? welcome.free : undefined);
    return {
        ...rest,
        model: status.model,
        mode: status.mode,
        ...(name !== undefined ? { modelName: name } : {}),
        ...(free !== undefined ? { free } : {}),
        ...(status.effort !== undefined ? { effort: status.effort } : {}),
        ...(status.sandbox !== undefined ? { sandbox: status.sandbox } : {}),
        ...(status.budgetUsd !== undefined ? { budgetUsd: status.budgetUsd } : {}),
        ...(status.noModel === true ? { noModel: true } : {}),
    };
}
