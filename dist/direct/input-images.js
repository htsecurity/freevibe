import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isInsideRoot } from "../agent/fs/confine.js";
import { imageHeader, SINGLE_BYTES, COMBINED_BYTES, MAX_IMAGES } from "./image-format.js";
export const IMAGE_BODY_LIMIT = 12 * 1024 * 1024;
export const MAX_BASE64 = 4 * Math.ceil(SINGLE_BYTES / 3);
export function validImages(images) {
    if (!images.length || images.length > MAX_IMAGES)
        return false;
    const seen = new Set();
    let total = 0;
    for (const image of images) {
        if (!image.data || image.data.length % 4 || image.data.length > MAX_BASE64 || seen.has(image.data))
            return false;
        seen.add(image.data);
        const bytes = Buffer.from(image.data, "base64");
        total += bytes.length;
        if (total > COMBINED_BYTES || bytes.length > SINGLE_BYTES || bytes.toString("base64") !== image.data)
            return false;
        const info = imageHeader(bytes);
        if (!info || info.mime !== image.mime || info.metadata)
            return false;
    }
    return true;
}
/** Validate a whole image list before converting an OpenAI-shaped user
 * message. No external, user-supplied URL is fetched by this adapter. */
export function inlinePhotos(parts) {
    const images = [];
    for (const part of parts) {
        if (!part || typeof part !== "object" || !("type" in part) || part.type !== "image_url")
            continue;
        const image = "image_url" in part ? part.image_url : undefined;
        const url = image && typeof image === "object" && "url" in image ? image.url : undefined;
        const prefix = typeof url === "string" ? /^data:(image\/(?:png|jpeg|webp));base64,/u.exec(url) : undefined;
        if (!prefix || typeof url !== "string" || images.length >= MAX_IMAGES)
            throw new Error("Unsupported image data");
        images.push({ data: url.slice(prefix[0].length), mime: prefix[1] });
    }
    if (images.length && !validImages(images))
        throw new Error("Unsupported image data");
    return images;
}
/** Never interpolate user names, locations, or base64 into argv. */
export function claudeMessage(text, images) {
    const content = [...images.map(({ data, mime }) => ({ type: "image", source: { type: "base64", media_type: mime, data } })), { type: "text", text }];
    return JSON.stringify({ type: "user", message: { role: "user", content }, parent_tool_use_id: null }) + "\n";
}
/** Codex exec requires a file per image. Keep even native sessions' input outside
 * the working tree. Cleanup covers rejection, cancellation, timeout and normal exit. */
export async function withCodexImages(project, images, signal, run) {
    const base = await realpath(tmpdir());
    if (signal.aborted || base.includes(",") || project && isInsideRoot(project, base))
        throw new Error("Cannot stage images privately");
    const dir = await mkdtemp(join(base, "fv-input-"));
    try {
        const flags = [];
        for (const [index, image] of images.entries()) {
            signal.throwIfAborted();
            const file = join(dir, "capture-" + (index + 1) + "." + image.mime.slice(6));
            await writeFile(file, Buffer.from(image.data, "base64"), { flag: "wx", mode: 0o600, signal });
            flags.push("--image", file);
        }
        signal.throwIfAborted();
        return await run(flags);
    }
    finally {
        await rm(dir, { recursive: true, force: true });
    }
}
