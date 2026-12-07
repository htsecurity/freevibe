/** Whether a stat carries a file id the identity check can trust. */
export const hasFileId = (info) => info.ino !== 0n;
export function sameFileIdentity(a, b) {
    return hasFileId(a) && a.dev === b.dev && a.ino === b.ino;
}
