/**
 * IA local "Descargar" (web spec §8.3, §2.6 `POST /models/local/setup`): only a model of freevibe's catalog
 * (never a `:cloud` or `-cloud` one), only to an Ollama on 127.0.0.1:11434 that this user owns (SC-24) and is
 * running, one pull at a time, and only when the download fits the free disk. It opens `confirm/local-setup`
 * on the hub consent desk with the size and the free disk; only "Sí" starts `ollama pull` (local-pull.ts),
 * in the background, so the answer returns at once and the progress arrives as `local-progress` frames.
 * `GET` answers the running pull or the last outcome.
 */
import { totalmem } from "node:os";
import { z } from "zod";
import { isLocalOllamaModel } from "../../agent/gateway/agent-routes.js";
import { yesCancelCard } from "../../agent/service/cards-confirm.js";
import type { CardSpec } from "../../agent/service/card-spec.js";
import { loadCatalog } from "../../catalog/load.js";
import type { LocalModel } from "../../catalog/schema.js";
import { listenerOwner } from "../../lib/loopback-owner.js";
import { fitsInMemory, LOCAL_OTHER_USER, listOllamaModels, recommendLocalModel, sameModel } from "../../providers/ollama.js";
import type { PullState } from "../local-pull.js";
import { PlaneError, requireValid, sendOk, WEB_SMALL_BODY_BYTES } from "../pipeline.js";
import type { AwaitingConsent, WireLocalized } from "../protocol.js";
import type { RouteContext, RouteSpec } from "./types.js";

const PATH = "/app/api/models/local/setup";
const DISK_GB = 1_000_000_000;
/** Room kept free beyond the download itself (Ollama unpacks and verifies as it goes). */
const DISK_MARGIN = 1.1;
const STATUS_TIMEOUT_MS = 1_500;

const COPY = {
  notInCatalog: {
    es: "Ese modelo no está en el catálogo de modelos locales de freevibe.",
    en: "That model is not in freevibe's local model catalog.",
  },
  notRunning: {
    es: "Ollama no está en marcha. Ábrelo o instálalo y pulsa Comprobar.",
    en: "Ollama is not running. Open or install it and press Check again.",
  },
  busy: { es: "Ya hay una descarga en marcha; espera a que termine.", en: "A download is already running; wait for it to finish." },
  noDisk: {
    es: "No hay espacio: la descarga ocupa unos {s} GB y quedan {f} GB libres en el disco.",
    en: "Not enough space: the download takes about {s} GB and the disk has {f} GB free.",
  },
  title: { es: "¿Descargar {m}?", en: "Download {m}?" },
  size: { es: "Descarga de unos {s} GB; quedan {f} GB libres en el disco.", en: "A download of about {s} GB; the disk has {f} GB free." },
  sizeOnly: { es: "Descarga de unos {s} GB.", en: "A download of about {s} GB." },
  freeOnly: { es: "No sé cuánto ocupa; quedan {f} GB libres en el disco.", en: "Its size is unknown; the disk has {f} GB free." },
  source: {
    es: "Ollama lo descarga de su biblioteca y puede tardar varios minutos. Después el modelo funciona en tu ordenador sin enviar nada fuera.",
    en: "Ollama downloads it from its library and it may take several minutes. Then the model runs on your computer and sends nothing out.",
  },
} as const satisfies Record<string, WireLocalized>;

const setupBodySchema = z.object({ model: z.string().min(1).max(200).regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/u) }).strict();
const setupQuerySchema = z.object({}).strict();

/** A catalog model that is not installed yet (IA local's "Descargar un modelo" list). */
export interface LocalDownloadRow {
  readonly id: string;
  readonly name: string;
  readonly downloadGb?: number;
  readonly minMemoryGb: number;
  readonly fits: boolean;
  readonly recommended: boolean;
}

/** The catalog's local models: the live gateway's (it may hold an updated catalog), else the loaded one (no project open, or a catalog without local models). */
export async function localCatalog(context: RouteContext): Promise<readonly LocalModel[]> {
  const live = context.services.hub.liveProjects()[0]?.gateway.runtime().catalog.localModels;
  return live !== undefined && live.length > 0 ? live : (await loadCatalog()).localModels;
}

/** Catalog models not installed yet, never a cloud one; the biggest that fits in memory is recommended. */
export function downloadRows(catalog: readonly LocalModel[], installed: readonly string[], totalMemBytes: number): LocalDownloadRow[] {
  const recommended = recommendLocalModel(catalog, totalMemBytes)?.id;
  return catalog
    .filter((model) => isLocalOllamaModel(model.id) && !installed.some((name) => sameModel(name, model.id)))
    .map((model) => ({
      id: model.id, name: model.name, minMemoryGb: model.minMemoryGb, fits: fitsInMemory(model, totalMemBytes), recommended: model.id === recommended,
      ...(model.downloadGb !== undefined ? { downloadGb: model.downloadGb } : {}),
    }));
}

/** "5.6" in en, "5,6" in es. */
function gb(value: number, lang: "es" | "en"): string {
  return (Math.round(value * 10) / 10).toLocaleString(lang === "es" ? "es-ES" : "en", { maximumFractionDigits: 1 });
}

function filled(template: WireLocalized, values: { readonly s?: number; readonly f?: number; readonly m?: string }): WireLocalized {
  const one = (lang: "es" | "en"): string => template[lang]
    .replace("{s}", values.s !== undefined ? gb(values.s, lang) : "")
    .replace("{f}", values.f !== undefined ? gb(values.f, lang) : "")
    .replace("{m}", values.m ?? "");
  return { es: one("es"), en: one("en") };
}

/** `confirm/local-setup` for one download: what it is, its size and the free disk. Cancel is preselected. */
export function localDownloadCard(model: LocalModel, freeBytes: number | undefined): CardSpec {
  const values = { m: `${model.name} (${model.id})`, ...(model.downloadGb !== undefined ? { s: model.downloadGb } : {}), ...(freeBytes !== undefined ? { f: freeBytes / DISK_GB } : {}) };
  const sizeLine = model.downloadGb !== undefined ? (freeBytes !== undefined ? COPY.size : COPY.sizeOnly) : (freeBytes !== undefined ? COPY.freeOnly : undefined);
  return yesCancelCard(filled(COPY.title, values), [...(sizeLine !== undefined ? [filled(sizeLine, values)] : []), COPY.source]);
}

/** SC-24 first, then Ollama itself: refused unless this user's Ollama is running. */
async function requireOwnOllama(context: RouteContext): Promise<void> {
  const deps = context.services.localModels;
  const verdict = await (deps.owner ?? listenerOwner)("127.0.0.1", 11_434);
  if (verdict === "other") throw new PlaneError(409, "refused", LOCAL_OTHER_USER);
  const status = await listOllamaModels({ timeoutMs: STATUS_TIMEOUT_MS, owner: async () => verdict, ...(deps.fetchImpl !== undefined ? { fetchImpl: deps.fetchImpl } : {}) });
  if (!status.running) throw new PlaneError(409, "refused", COPY.notRunning);
}

async function ask(context: RouteContext): Promise<void> {
  const { model } = requireValid(setupBodySchema, context.body);
  const { services } = context;
  const entry = (await localCatalog(context)).find((item) => sameModel(item.id, model));
  if (entry === undefined || !isLocalOllamaModel(entry.id)) throw new PlaneError(409, "refused", COPY.notInCatalog);
  await requireOwnOllama(context);
  if (services.localPulls.current()?.state === "running") throw new PlaneError(409, "busy", COPY.busy);
  const free = await services.localDisk();
  if (entry.downloadGb !== undefined && free !== undefined && entry.downloadGb * DISK_GB * DISK_MARGIN > free) {
    throw new PlaneError(409, "refused", filled(COPY.noDisk, { s: entry.downloadGb, f: free / DISK_GB }));
  }
  const prompt = services.consent.ask(
    { kind: "confirm/local-setup", card: localDownloadCard(entry, free), binding: { action: "local-setup", target: entry.id }, confirmValue: "yes" },
    async () => {
      // Two cards answered "Sí" one after the other: the second finds the first pull running and starts nothing.
      if (services.localPulls.start(entry.id)) await services.audit.write("local.pull", { model: entry.id });
    },
  );
  sendOk<AwaitingConsent>(context.res, {
    status: "awaiting-consent",
    promptId: prompt.id,
    prompt: { id: prompt.id, kind: prompt.kind, card: prompt.card, ...(prompt.expiresAt !== undefined ? { expiresAt: prompt.expiresAt } : {}) },
  });
}

async function last(context: RouteContext): Promise<void> {
  requireValid(setupQuerySchema, Object.fromEntries(context.url.searchParams));
  const pull = context.services.localPulls.current();
  sendOk<{ readonly pull?: PullState }>(context.res, pull !== undefined ? { pull } : {});
}

/** For `GET /models/local`: the downloadable catalog models (only when Ollama runs here) and the pull. */
export async function downloadsFor(context: RouteContext, running: boolean, installed: readonly string[]): Promise<{ readonly downloads: readonly LocalDownloadRow[]; readonly pull?: PullState }> {
  const pull = context.services.localPulls.current();
  const downloads = running ? downloadRows(await localCatalog(context), installed, totalmem()) : [];
  return { downloads, ...(pull !== undefined ? { pull } : {}) };
}

export const LOCAL_SETUP_ROUTES: readonly RouteSpec[] = [
  { method: "GET", path: PATH, access: "session", handle: last },
  { method: "POST", path: PATH, access: "session", bodyLimit: WEB_SMALL_BODY_BYTES, handle: ask },
];
