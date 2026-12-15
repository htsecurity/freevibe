import { sessionGet, sessionSet } from "../storage.js";
const key = "freevibe.usageHidden";
let hidden = sessionGet(key) === "1";
const observers = new Set();
export const usageHidden = () => hidden;
export function setUsageHidden(value) {
    hidden = value;
    sessionSet(key, value ? "1" : "0");
    for (const notify of observers)
        notify();
}
export function onUsagePrivacy(listener) { observers.add(listener); }
