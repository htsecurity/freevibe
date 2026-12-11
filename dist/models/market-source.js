import { join } from "node:path";
import { ensureDir, readTextIfExists, writeFileAtomic } from "../lib/fsx.js";
import { buildMarketIndex, parseMarketList, parseProgrammingRanking } from "./market.js";
/**
 * Where the market data comes from. The OpenRouter model list is public (no key, no cost), so it
 * enriches every provider, not only OpenRouter: Groq's `openai/gpt-oss-120b` or Gemini's
 * `gemini-4-hydrogen` get their release date, benchmarks and list price from it by id.
 */
export const MARKET_MODELS_URL = "https://openrouter.ai/api/v1/models";
export const MARKET_PROGRAMMING_URL = "https://openrouter.ai/api/v1/models?category=programming";
const FETCH_TIMEOUT_MS = 8_000;
/** Fresh enough for a planning decision; the list changes a few times a day at most. */
export const MARKET_TTL_MS = 6 * 60 * 60_000;
const CACHE_FILE = "market.json";
const MAX_BODY_BYTES = 12 * 1024 * 1024;
let memory;
export function clearMarketCache() {
    memory = undefined;
}
async function getJson(url, fetchImpl) {
    const response = await fetchImpl(url, {
        method: "GET",
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!response.ok)
        throw new Error(`HTTP ${response.status}`);
    const text = await response.text();
    if (text.length > MAX_BODY_BYTES)
        throw new Error("market list too large");
    return JSON.parse(text);
}
async function readDisk(cacheDir) {
    if (!cacheDir)
        return undefined;
    try {
        const text = await readTextIfExists(join(cacheDir, CACHE_FILE));
        if (!text)
            return undefined;
        const parsed = JSON.parse(text);
        return typeof parsed.fetchedAt === "number" ? { fetchedAt: parsed.fetchedAt, models: parsed.models, programming: parsed.programming } : undefined;
    }
    catch {
        return undefined;
    }
}
async function writeDisk(cacheDir, value) {
    if (!cacheDir)
        return;
    try {
        await ensureDir(cacheDir, 0o700);
        await writeFileAtomic(join(cacheDir, CACHE_FILE), JSON.stringify(value), 0o600);
    }
    catch {
        // A read-only home only costs a refetch next time.
    }
}
function indexOf(value, source) {
    const models = parseMarketList(value.models, parseProgrammingRanking(value.programming));
    return models.length > 0 ? buildMarketIndex(models, value.fetchedAt, source, value.models) : undefined;
}
/**
 * Returns the market index: memory (TTL) → network → disk copy (any age, better than nothing).
 * Never throws; undefined only when there is no network and no copy.
 */
export async function loadMarket(options = {}) {
    const now = options.now ?? Date.now();
    if (!options.forceRefresh && !options.listBody && memory && now - memory.at < MARKET_TTL_MS)
        return memory.index;
    const fetchImpl = options.fetchImpl ?? fetch;
    const disk = await readDisk(options.cacheDir);
    if (!options.forceRefresh && !options.listBody && disk && now - disk.fetchedAt < MARKET_TTL_MS) {
        const cached = indexOf(disk, "cache");
        if (cached) {
            memory = { index: cached, at: disk.fetchedAt };
            return cached;
        }
    }
    const [models, programming] = await Promise.all([
        options.listBody !== undefined ? Promise.resolve(options.listBody) : getJson(MARKET_MODELS_URL, fetchImpl).catch(() => undefined),
        getJson(MARKET_PROGRAMMING_URL, fetchImpl).catch(() => disk?.programming),
    ]);
    if (models !== undefined) {
        const fresh = { fetchedAt: now, models, programming };
        const index = indexOf(fresh, options.listBody !== undefined ? "keyed-list" : "live");
        if (index) {
            memory = { index, at: now };
            await writeDisk(options.cacheDir, fresh);
            return index;
        }
    }
    const stale = disk ? indexOf(disk, "cache") : undefined;
    if (stale)
        memory = { index: stale, at: now };
    return stale;
}
