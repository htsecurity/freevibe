/**
 * The J0 media floor (J0-decision.md §3, invariant I1): whether an entry is a real image, font or
 * audio/video file. A pure function of the entry alone: its canonical path segments, the first bytes of the
 * copy and the copy's mode. It reads no project file, no hook model and nothing from the merged tree, so no
 * project input can ever put a file in the media group (I2: `media(P) ⊆ media(∅)`).
 *
 * "Media" does not mean the file can't run: dash, `perl -x` and `ruby -x` run any file they are told to,
 * and node and python run polyglots of the ASCII magics. It means project tools open it as media, and it
 * runs only if a line of the user's runs that very file (the group's header says exactly that).
 */

/** Media extensions (§3 item 1), lower case. */
export const MEDIA_EXTENSIONS: ReadonlySet<string> = new Set([
  "png", "jpg", "jpeg", "gif", "webp", "avif", "ico",
  "woff", "woff2", "ttf", "otf",
  "mp3", "wav", "ogg", "m4a", "mp4", "webm", "mov",
]);

/** How many leading bytes the magic check reads. */
export const MEDIA_HEAD_BYTES = 16;

const ascii = (text: string): readonly number[] => [...text].map((char) => char.charCodeAt(0));

const at = (head: Uint8Array, offset: number, expected: readonly number[]): boolean =>
  head.length >= offset + expected.length && expected.every((value, index) => head[offset + index] === value);

/** §3 item 2: any media magic counts for any media extension (a JPEG saved as .png is still an image). */
const MAGICS: readonly ((head: Uint8Array) => boolean)[] = [
  (head) => at(head, 0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  (head) => at(head, 0, [0xff, 0xd8, 0xff]),
  (head) => at(head, 0, ascii("GIF87a")) || at(head, 0, ascii("GIF89a")),
  (head) => at(head, 0, ascii("RIFF")) && (at(head, 8, ascii("WEBP")) || at(head, 8, ascii("WAVE"))),
  (head) => at(head, 4, ascii("ftyp")),
  (head) => at(head, 0, [0x00, 0x00, 0x01, 0x00]),
  (head) => at(head, 0, ascii("wOFF")) || at(head, 0, ascii("wOF2")),
  (head) => at(head, 0, [0x00, 0x01, 0x00, 0x00]) || at(head, 0, ascii("true")),
  (head) => at(head, 0, ascii("OTTO")),
  (head) => at(head, 0, ascii("ID3")) || (head.length >= 2 && head[0] === 0xff && ((head[1] ?? 0) & 0xe0) === 0xe0),
  (head) => at(head, 0, ascii("OggS")),
  (head) => at(head, 0, [0x1a, 0x45, 0xdf, 0xa3]),
];

/** The bytes start with a media magic. */
export const hasMediaMagic = (content: Uint8Array): boolean => {
  const head = content.subarray(0, MEDIA_HEAD_BYTES);
  return MAGICS.some((magic) => magic(head));
};

/** The canonical last extension, lower case ("" when there is none). */
function lastExtension(segments: readonly string[]): string {
  const base = segments[segments.length - 1] ?? "";
  const dot = base.lastIndexOf(".");
  return dot <= 0 ? "" : base.slice(dot + 1).toLowerCase();
}

/**
 * `media(entry)` (§3): a media extension, a media magic, no dot segment and no exec bit. The fifth
 * condition (no raise) is the caller's: a raise always wins over media (I2).
 */
export function isMediaEntry(segments: readonly string[], content: Uint8Array | undefined, mode: number | null): boolean {
  if (content === undefined || mode === null) return false;
  if (!MEDIA_EXTENSIONS.has(lastExtension(segments))) return false;
  if (segments.some((segment) => segment.startsWith("."))) return false;
  if ((mode & 0o111) !== 0) return false;
  return hasMediaMagic(content);
}
