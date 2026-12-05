import { z } from "zod";
import { ensureDir, readTextIfExists, writeFileAtomic } from "../lib/fsx.js";
import { freevibePaths } from "../lib/paths.js";
import { projectKey } from "../agent/undo.js";
import { join } from "node:path";
const MAX_ENTRIES = 200;
const MAX_LINE = 16_000;
export async function openInputHistory(root) {
    const dir = freevibePaths().inputHistory;
    const file = join(dir, `${projectKey(root)}.json`);
    const stored = await readTextIfExists(file);
    let entries = stored === undefined ? [] : z.array(z.string()).parse(JSON.parse(stored)).slice(-MAX_ENTRIES);
    return {
        entries: () => entries,
        async record(text) {
            if (!text || entries.at(-1) === text)
                return;
            entries = [...entries, text.slice(0, MAX_LINE)].slice(-MAX_ENTRIES);
            await ensureDir(dir, 0o700);
            await writeFileAtomic(file, `${JSON.stringify(entries)}\n`, 0o600);
        },
    };
}
