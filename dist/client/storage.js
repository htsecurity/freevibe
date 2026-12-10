/**
 * The only module that touches localStorage (and this tab's sessionStorage). Storage can be blocked or full; every access is guarded and
 * the page keeps working for this visit. Values read back are untrusted input (SC-23): callers validate.
 */
export function storageGet(key) {
    try {
        return window.localStorage.getItem(key);
    }
    catch {
        return null;
    }
}
export function storageSet(key, value) {
    try {
        window.localStorage.setItem(key, value);
        return true;
    }
    catch {
        return false;
    }
}
export function storageRemove(key) {
    try {
        window.localStorage.removeItem(key);
    }
    catch {
        // Blocked storage holds nothing to remove.
    }
}
/** This tab's sessionStorage (survives a reload, never shared between tabs); guarded like localStorage. */
export function sessionGet(key) {
    try {
        return window.sessionStorage.getItem(key);
    }
    catch {
        return null;
    }
}
export function sessionSet(key, value) {
    try {
        window.sessionStorage.setItem(key, value);
        return true;
    }
    catch {
        return false;
    }
}
export function sessionRemove(key) {
    try {
        window.sessionStorage.removeItem(key);
    }
    catch {
        // Blocked storage holds nothing to remove.
    }
}
