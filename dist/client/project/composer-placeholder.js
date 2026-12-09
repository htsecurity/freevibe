const PHONE_QUERY = "(max-width: 639px)";
export function placeholderKey(running, chatOnly = false) {
    const phone = window.matchMedia(PHONE_QUERY).matches;
    // Chat-only offers no @archivo and no / commands (S5-R4-04).
    if (chatOnly && !running)
        return "projChatOnlyPh";
    if (running)
        return phone ? "projQueuedPhShort" : "projQueuedPh";
    return phone ? "projPhShort" : "projPh";
}
/** Calls `changed` when the screen crosses the phone width (a rotation, a resized window). */
export function onPhoneChange(changed) {
    window.matchMedia(PHONE_QUERY).addEventListener("change", changed);
}
