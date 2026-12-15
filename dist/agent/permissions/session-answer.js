import { grantFromDecision } from "./policy.js";
import { sessionOptionOffered } from "./prompt-rules.js";
export function applySessionAnswer(request, deps) {
    if (!sessionOptionOffered(request))
        return "once";
    if (request.kind === "file") {
        // Raises ask to auto-edit; it never lowers auto or full.
        if (deps.mode() !== "ask")
            return "once";
        deps.raiseToAutoEdit();
        return "mode";
    }
    // A web host approved for the session is recorded where the card is answered (the app's HostGrants).
    if (request.kind === "mcp")
        return "once";
    if (request.kind === "web")
        return "web-host";
    if (request.afterChanges === true) {
        // The dirty card's option 3: project tasks run unasked again for the run (changes.ts).
        deps.changes.acceptRisk();
        return "risk";
    }
    return grantFromDecision(deps.grants, request, { kind: "allow-session" }) ? "grant" : "once";
}
