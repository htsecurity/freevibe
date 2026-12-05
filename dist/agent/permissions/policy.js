/**
 * Permission policy (spec §5.1, §5.2, §15.4; A13.1, A15.3).
 *
 * Host sessions follow the §5.1 modes table: auto-run commands run in every mode, other commands ask
 * (or run from an exact session grant) and are refused in plan mode; amber, red and compound commands
 * always ask. An `&&` chain runs without asking only if every part is auto-run or granted, and no
 * granted part comes after a part that changes the folder.
 *
 * Sandbox sessions follow §15.4 and never use the host auto-run list. The one path that runs a
 * command without a prompt is the `SandboxCommandAutoApproval` built here from injected mint checks:
 * the executor is the minted one, its lease is minted, active and grade `auto`, the sandbox is
 * quiescent and the mode is not plan. It is decided from `context.executor` alone; no mode, setting,
 * flag, file or key reaches it, and it is never consulted for a host executor. A lost lease refuses
 * every command. Anything short of the full conjunction asks.
 */
import { isGenuineMintedCheck } from "../sandbox/minted.js";
/** Tool results for the model (English, like every tool result). */
export const PLAN_MODE_COMMAND_REFUSAL = "Plan mode: commands are not run. Describe the command and what it would do instead.";
export const PLAN_MODE_EDIT_REFUSAL = "Plan mode: describe the change instead";
export const SANDBOX_LOST_REFUSAL = "The sandbox was lost; the command did not run, here or anywhere else.";
const RUN = { kind: "run" };
const ASK = { kind: "ask" };
/**
 * §15.4 grade-auto branch. Throws at creation unless both injected checks are genuine (A15.3). Each
 * check is read once into a const, so a later change to the checks object changes nothing.
 */
export const createSandboxCommandAutoApproval = (checks) => {
    const isExecutor = checks.isMintedExecutor;
    const isLease = checks.isMintedLease;
    if (!isGenuineMintedCheck(isExecutor))
        throw new TypeError("isMintedExecutor is not a genuine minted check; refusing to build auto-approval.");
    if (!isGenuineMintedCheck(isLease))
        throw new TypeError("isMintedLease is not a genuine minted check; refusing to build auto-approval.");
    return (context) => {
        if (context.mode === "plan")
            return false;
        const executor = context.executor;
        if (!isExecutor(executor))
            return false;
        const lease = executor.lease;
        return isLease(lease) && lease.status() === "active" && lease.grade === "auto" && executor.quiescent();
    };
};
const grantedAsWhole = (input) => input.classification.grantable && input.grants.has(input.command);
function hostCommandDecision(input) {
    const { classification, context } = input;
    if (classification.level === "auto" && !classification.compound && !classification.invisible)
        return RUN;
    if (context.mode === "plan")
        return { kind: "refuse", reason: PLAN_MODE_COMMAND_REFUSAL };
    if (classification.level !== "other" || classification.compound || classification.invisible)
        return ASK;
    if (grantedAsWhole(input))
        return RUN;
    return chainRuns(classification.parts ?? [], input.grants) ? RUN : ASK;
}
/**
 * The §5.3 `&&` chain rule: every part auto-run or granted. A granted part (option 2) runs without a
 * prompt only while no earlier part has changed the folder: it was granted for the folder it was asked
 * in, and after a `cd` a granted `git status` could open a planted repository whose config runs a
 * program (recheck HIGH, lead decision). Auto-run parts keep chaining as before. classify.ts judges
 * them in the folder the earlier auto-run `cd` parts lead to; a granted (non-auto) `cd` is not followed,
 * so an auto part after it is still judged from the root (reported, unchanged).
 */
function chainRuns(parts, grants) {
    if (parts.length < 2)
        return false;
    return parts.every((part, i) => part.auto || (grants.has(part.text) && !parts.slice(0, i).some((earlier) => earlier.changesDir)));
}
function sandboxCommandDecision(input, context) {
    const lease = context.executor.lease;
    if (lease.status() !== "active")
        return { kind: "refuse", reason: SANDBOX_LOST_REFUSAL, lost: lease.lostReason() ?? "docker-error" };
    if (context.mode === "plan")
        return { kind: "refuse", reason: PLAN_MODE_COMMAND_REFUSAL };
    if (input.autoApproval?.(context) === true)
        return RUN;
    return grantedAsWhole(input) ? RUN : ASK;
}
/**
 * The same context typed for the sandbox branch. Built field by field around the executor the session
 * already holds (narrowed by its kind), so no type guard or cast claims the executor brand.
 */
function sandboxView(context, executor) {
    return {
        root: context.root,
        signal: context.signal,
        mode: context.mode,
        outBudgetChars: context.outBudgetChars,
        redactor: context.redactor,
        executor,
    };
}
/** Whether `run_command` runs now, asks, or is refused (with a message for the model). */
export function commandDecision(input) {
    const executor = input.context.executor;
    return executor.kind === "sandbox" ? sandboxCommandDecision(input, sandboxView(input.context, executor)) : hostCommandDecision(input);
}
/**
 * File tools (§5.1, §15.4). Reads are always auto (the deny list and confinement live in the tools).
 * Writes: plan refuses; a sandbox session edits its copy without a prompt (quiescence is the S11
 * loop's gate); a host session asks in "Preguntar" and is auto in "Editar sin preguntar".
 */
export function fileDecision(context, kind) {
    if (kind === "read")
        return { kind: "auto" };
    if (context.mode === "plan")
        return { kind: "refuse", reason: PLAN_MODE_EDIT_REFUSAL };
    if (context.executor.kind === "sandbox")
        return { kind: "auto" };
    return context.mode === "auto-edit" ? { kind: "auto" } : { kind: "ask" };
}
/**
 * Records option 2 of a command prompt (§5.2). Adds the exact command only when it was grantable and
 * the answer was allow-session; returns whether it was added. File prompts switch the mode instead
 * (the loop does that), so they never add a grant.
 */
export function grantFromDecision(grants, request, decision) {
    if (request.kind !== "command" || decision.kind !== "allow-session" || !request.classification.grantable)
        return false;
    return grants.add(request.command);
}
