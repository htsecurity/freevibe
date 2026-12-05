export function flagString(flags, name) {
    const value = flags[name];
    return typeof value === "string" ? value : undefined;
}
export function flagBool(flags, name) {
    const value = flags[name];
    return value === true || value === "true" || value === "1";
}
