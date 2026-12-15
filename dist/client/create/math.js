export function readMoney(value) {
    const match = /^([0-9]{1,5})(?:[,.]([0-9]{1,2}))?$/u.exec(value.trim());
    if (!match)
        return;
    const amount = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
    return amount > 0 ? amount : undefined;
}
export function bills(cents, people) {
    if (!Number.isSafeInteger(cents) || cents < 1 || cents > 9_999_999 ||
        !Number.isSafeInteger(people) || people < 2 || people > 50)
        return [];
    const low = Math.floor(cents / people);
    return Array.from({ length: people }, (_, i) => low + Number(i < cents % people));
}
/** The wheel starts at twelve o'clock. Add four complete revolutions, then land on a sector's center. */
export function turn(angle, index, count) {
    return 1440 + angle + ((360 - index * (360 / count) - angle % 360 + 360) % 360);
}
