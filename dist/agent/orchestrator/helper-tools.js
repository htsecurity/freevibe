import { subtaskChildRunner } from "../subtask-child.js";
import { createAskAdvisorTool } from "../tools/advisor.js";
import { createRunSubtaskTool } from "../tools/subtask.js";
export function helperTools(deps) {
    const advisor = deps.autoAdvisor
        ? [createAskAdvisorTool({
                transport: deps.transport,
                resolveModel: deps.helpers.advisor,
                billing: deps.billing,
                // A free session with no cap never asks a paid advisor: a free one of the loop's list, or none.
                sessionModel: deps.sessionModel,
                alternatives: () => deps.loopAdvisors(deps.sessionModel()),
                onConsult: (info) => deps.emit({ type: "advisor", model: info.model, reason: info.reason, advice: info.advice }),
                onRequestDone: (event) => deps.onHelperRequest?.(event, "advisor"),
            })]
        : [];
    const subtasks = deps.autoSubtasks
        ? [createRunSubtaskTool({
                resolveModel: deps.helpers.subtask,
                billing: deps.billing,
                sessionModel: deps.sessionModel,
                emit: deps.emit,
                runChild: subtaskChildRunner({
                    ...deps.child,
                    onEvent: (event) => {
                        if (event.type === "request-done")
                            deps.onHelperRequest?.(event, "subtask");
                    },
                }),
            })]
        : [];
    return [...advisor, ...subtasks];
}
