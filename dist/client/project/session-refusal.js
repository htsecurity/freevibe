export function sessionRefusalKey(code) {
    switch (code) {
        case "busy": return "sessionBusy";
        case "other-process": return "sessionOtherProcess";
        case "not-found": return "sessionNotFound";
        default: return "sessionRefused";
    }
}
