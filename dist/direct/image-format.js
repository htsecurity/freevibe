/** Browser and engine use the same narrow, inert formats. No path, URL, SVG or original name on the wire. */
export const MAX_IMAGES = 4;
export const SINGLE_BYTES = 4 * 1024 * 1024;
export const COMBINED_BYTES = 8 * 1024 * 1024;
export const MAX_BLOCKS = 4;
export const MAX_BLOCK_CHARS = 80_000;
const size = (n) => n >= 1 && n <= 8000;
function header(mime, width, height, metadata = false) {
    if (size(width) && size(height) && width * height <= 18_000_000)
        return { mime, width, height, metadata };
    return;
}
const table = Uint32Array.from({ length: 256 }, (_, i) => {
    let c = i;
    for (let k = 0; k < 8; k++)
        c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
});
function checksum(bytes, start, stop) {
    let c = 0xffffffff;
    for (let i = start; i < stop; i++)
        c = (table[(c ^ (bytes[i] ?? 0)) & 255] ?? 0) ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
}
export function imageHeader(bytes) {
    const n = bytes.byteLength;
    if (n < 24 || n > SINGLE_BYTES)
        return;
    const view = new DataView(bytes.buffer, bytes.byteOffset, n);
    const u32 = (offset) => view.getUint32(offset);
    const tag = (i) => String.fromCharCode(...bytes.subarray(i, i + 4));
    let metadata = false, width = 0, height = 0;
    if (u32(0) === 0x89504e47 && u32(4) === 0x0d0a1a0a) {
        if (n < 57 || u32(8) !== 13 || tag(12) !== "IHDR")
            return;
        width = u32(16);
        height = u32(20);
        if (bytes[26] !== 0 || bytes[27] !== 0 || (bytes[28] ?? 2) > 1)
            return;
        let payload = 0;
        for (let i = 8; i + 12 <= n;) {
            const len = u32(i), type = tag(i + 4), end = i + 8 + len;
            if (end + 4 > n || checksum(bytes, i + 4, end) !== u32(end) || type === "acTL" || type === "fcTL" || type === "fdAT" || i !== 8 && type === "IHDR")
                return;
            if (type === "IDAT")
                payload += len;
            else if (type === "IEND")
                return payload >= 6 && len === 0 && end + 4 === n ? header("image/png", width, height, metadata) : undefined;
            else if (!["IHDR", "PLTE", "tRNS", "gAMA", "cHRM", "sRGB", "pHYs", "sBIT", "bKGD"].includes(type))
                metadata = true;
            i = end + 4;
        }
        return;
    }
    if (view.getUint16(0) === 0xffd8 && view.getUint16(n - 2) === 0xffd9) {
        for (let i = 2; i + 4 <= n;) {
            if (bytes[i] !== 255)
                return;
            if (bytes[i + 1] === 255) {
                i++;
                continue;
            }
            const marker = bytes[i + 1] ?? 0, len = view.getUint16(i + 2);
            if (len < 2 || i + len + 2 > n - 2)
                return;
            // Reject comments, camera and application metadata from the wire. A pasted
            // photo with such metadata is flattened in the renderer before sending.
            if (marker === 254 || marker >= 225 && marker <= 239 && marker !== 226)
                metadata = true;
            if (marker === 226 && tag(i + 4) !== "ICC_")
                metadata = true;
            if ([192, 193, 194].includes(marker)) {
                if (len < 8 || width || height)
                    return;
                height = view.getUint16(i + 5);
                width = view.getUint16(i + 7);
            }
            if (marker === 218)
                return len >= 6 && i + len + 2 < n - 2 ? header("image/jpeg", width, height, metadata) : undefined;
            i += len + 2;
        }
        return;
    }
    if (tag(0) === "RIFF" && tag(8) === "WEBP" && view.getUint32(4, true) === n - 8) {
        let frame = false;
        for (let i = 12; i < n;) {
            if (i + 8 > n)
                return;
            const len = view.getUint32(i + 4, true), type = tag(i);
            if (i + 8 + len + (len % 2) > n || !len)
                return;
            if (type === "VP8X") {
                if (i !== 12 || len !== 10 || ((bytes[20] ?? 0) & 2))
                    return;
                width = (view.getUint32(24, true) & 0xffffff) + 1;
                height = (view.getUint32(26, true) >>> 8) + 1;
            }
            else if (type === "ANIM" || type === "ANMF")
                return;
            else if (type === "VP8 " || type === "VP8L") {
                if (frame || len < 6)
                    return;
                let x, y;
                if (type === "VP8 ") {
                    if (len < 11 || bytes[i + 11] !== 157 || bytes[i + 12] !== 1 || bytes[i + 13] !== 42)
                        return;
                    x = view.getUint16(i + 14, true) & 0x3fff;
                    y = view.getUint16(i + 16, true) & 0x3fff;
                }
                else {
                    if (bytes[i + 8] !== 47)
                        return;
                    const packed = view.getUint32(i + 9, true);
                    x = (packed & 0x3fff) + 1;
                    y = ((packed >>> 14) & 0x3fff) + 1;
                }
                if (width && (width !== x || height !== y))
                    return;
                width = x;
                height = y;
                frame = true;
            }
            else if (type !== "ALPH")
                metadata = true;
            i += 8 + len + (len % 2);
        }
        if (frame)
            return header("image/webp", width, height, metadata);
    }
    return;
}
