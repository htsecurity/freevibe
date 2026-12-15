import { imageHeader, SINGLE_BYTES, MAX_IMAGES, COMBINED_BYTES } from "./image-format.js";
import { lang } from "../i18n.js";
const tr = (a, b) => lang() === "es" ? a : b;
export const urlOf = (photo) => "data:" + photo.mime + ";base64," + photo.data;
const incompatible = () => tr("Usa una imagen PNG, JPEG o WebP estática de hasta 18 megapíxeles.", "Choose a static PNG, JPEG or WebP up to 18 megapixels.");
const oversize = () => tr("Cada imagen puede ocupar hasta 4 MiB.", "Each image can be up to 4 MiB.");
function base64(bytes) {
    let binary = "";
    for (let offset = 0; offset < bytes.length; offset += 8192)
        binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
    return btoa(binary);
}
/** No file names, filesystem paths, remote URLs, background clipboard access or persistence. */
export async function readPhoto(file) {
    if (file.size > SINGLE_BYTES)
        return { problem: oversize() };
    try {
        let bytes = new Uint8Array(await file.arrayBuffer());
        let info = imageHeader(bytes);
        const type = file.type.toLowerCase().replace(/^image\/(?:pjpeg|jpg)$/u, "image/jpeg");
        if (!info || type && type !== "application/octet-stream" && type !== info.mime)
            return { problem: incompatible() };
        const decoded = await createImageBitmap(new Blob([bytes], { type: info.mime }));
        try {
            if (decoded.width * decoded.height !== info.width * info.height)
                return { problem: incompatible() };
            // Never pass camera locations, application comments, or EXIF through to an agent.
            if (info.metadata) {
                const canvas = document.createElement("canvas");
                canvas.width = decoded.width;
                canvas.height = decoded.height;
                try {
                    const ctx = canvas.getContext("2d");
                    if (!ctx)
                        return { problem: incompatible() };
                    ctx.drawImage(decoded, 0, 0);
                    const fresh = await new Promise(resolve => canvas.toBlob(resolve, info?.mime === "image/jpeg" ? "image/jpeg" : "image/png", .95));
                    if (!fresh || fresh.size > SINGLE_BYTES)
                        return { problem: oversize() };
                    bytes = new Uint8Array(await fresh.arrayBuffer());
                    info = imageHeader(bytes);
                    if (!info || info.metadata)
                        return { problem: incompatible() };
                }
                finally {
                    canvas.width = 0;
                    canvas.height = 0;
                }
            }
        }
        finally {
            decoded.close();
        }
        const { mime, width, height } = info;
        const digest = base64(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)));
        return { photo: { mime, width, height, digest, size: bytes.byteLength, data: base64(bytes) } };
    }
    catch {
        return { problem: tr("No se pudo leer la imagen. Prueba a guardarla como PNG.", "Could not read the image. Try saving it as a PNG.") };
    }
}
/** Pick a single clipboard representation. Some browsers expose a File in both collections. */
export function transferFiles(data) {
    const list = Array.from(data.files);
    return list.length ? list : Array.from(data.items).flatMap(item => {
        const f = item.kind === "file" ? item.getAsFile() : null;
        return f ? [f] : [];
    });
}
export function insertAtCursor(box, text) {
    if (box.value.length - (box.selectionEnd - box.selectionStart) + text.length > (box.maxLength >= 0 ? box.maxLength : 100_000))
        return false;
    box.setRangeText(text, box.selectionStart, box.selectionEnd, "end");
    box.dispatchEvent(new Event("input", { bubbles: true }));
    box.focus({ preventScroll: true });
    return true;
}
export const memoryLimit = 24 * 1024 * 1024;
export const memoryMessage = () => tr("Quita algún adjunto de esta ventana para hacer sitio.", "Remove an attachment from this window to make room.");
/** Validate and decode in series. Recheck ownership after each asynchronous read. */
export async function collectPhotos(files, images, total, current) {
    const issues = new Set();
    if (files.length > MAX_IMAGES)
        issues.add(tr("Máximo de cuatro imágenes.", "Up to four images."));
    for (const file of files.slice(0, MAX_IMAGES)) {
        if (!current())
            return;
        const got = await readPhoto(file);
        if (!current())
            return;
        if ("problem" in got) {
            issues.add(got.problem);
            continue;
        }
        const photo = got.photo;
        if (images.some(old => old.digest === photo.digest || old.data === photo.data)) {
            issues.add(tr("Esa imagen ya está adjunta.", "That image is already attached."));
            continue;
        }
        if (images.length >= MAX_IMAGES) {
            issues.add(tr("Máximo de cuatro imágenes.", "Up to four images."));
            continue;
        }
        if (images.reduce((n, p) => n + p.size, photo.size) > COMBINED_BYTES) {
            issues.add(tr("Máximo de 8 MiB en imágenes por mensaje.", "Up to 8 MiB of images per message."));
            continue;
        }
        if (total() + photo.size > memoryLimit) {
            issues.add(memoryMessage());
            continue;
        }
        images.push(photo);
    }
    return [...issues].join(" ");
}
