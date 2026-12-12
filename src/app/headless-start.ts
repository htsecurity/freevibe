/**
 * What `freevibe -p` says before a run starts and while it waits, kept out of main.ts:
 *  - the folder gate (a3 findings a6#0, a5#9, a1#9): a folder never opened is still refused, but the
 *    message names the two ways forward, and `--trust` is the explicit one for scripts;
 *  - `--model` (a3#1): a name the gateway cannot resolve stops the run before any request, with the
 *    closest known names;
 *  - the waiting line (a6#1): after a few silent seconds, stderr names the model being waited for.
 */
import { FOLDER_COPY } from "../agent/service/copy.js";
import type { AgentEvent } from "../agent/types.js";
import type { Localized } from "../catalog/schema.js";
import { knownAliases, resolveModel, type TargetContext } from "../gateway/targets.js";
import { joinSafe, ui, uiFormat, type SafeText } from "../lib/safe-text.js";
import { safeLabel } from "../lib/sanitize.js";
import { shortModel } from "./views/format.js";
import { editDistance } from "../lib/edit-distance.js";

const MAX_NAME = 80;

/* ───────────────────────── The folder gate ───────────────────────── */

const UNTRUSTED: Localized = {
  en: 'This folder is not trusted yet. Run "freevibe" here once and choose "{yes}", or add --trust to this command to trust it now.',
  es: 'Esta carpeta aún no es de confianza. Ejecuta "freevibe" aquí una vez y elige «{yes}», o añade --trust a este comando para confiar en ella ahora.',
};

const TRUSTED_NOW: Localized = {
  en: "Trusted this folder from now on (--trust): {folder}. freevibe reads files here; edits and commands still need their own options (--allow-edits, --allow-command, --allow-tests or --sandbox).",
  es: "Esta carpeta queda como de confianza (--trust): {folder}. freevibe lee archivos aquí; para editar o ejecutar comandos siguen haciendo falta sus opciones (--allow-edits, --allow-command, --allow-tests o --sandbox).",
};

export const TRUST_NEEDS_PROMPT: Localized = { en: "--trust requires -p.", es: "--trust requiere -p." };

/** Why -p stopped in a folder never confirmed, and the two ways forward. */
export function untrustedFolderMessage(): SafeText {
  return uiFormat(UNTRUSTED, { yes: ui(FOLDER_COPY.trustYes) });
}

/** The keyless provider a first run would use, as the trust card describes it. */
export interface KeylessFacts {
  readonly name: string;
  readonly mayTrain: boolean;
}

/**
 * The stderr lines of a run that trusted its folder with --trust: what was saved, and the privacy fact
 * the trust card shows (the flag also records that the user was told).
 */
export function trustedNowLines(folder: string, keyless: KeylessFacts | undefined): readonly SafeText[] {
  const saved = uiFormat(TRUSTED_NOW, { folder: safeLabel(folder, 200) });
  return keyless?.mayTrain === true ? [saved, uiFormat(FOLDER_COPY.keylessMayTrain, { p: safeLabel(keyless.name, 40) })] : [saved];
}

/* ───────────────────────── --model ───────────────────────── */

const MAX_SUGGESTIONS = 3;
const UNKNOWN_MODEL: Localized = {
  en: "No model called «{m}». Model names look like <provider>/<model>. See them all with: freevibe models",
  es: "No hay ningún modelo llamado «{m}». Los nombres tienen la forma <proveedor>/<modelo>. Míralos todos con: freevibe models",
};
const UNKNOWN_MODEL_SUGGEST: Localized = {
  en: "No model called «{m}». Did you mean {s}? See them all with: freevibe models",
  es: "No hay ningún modelo llamado «{m}». ¿Quisiste decir {s}? Míralos todos con: freevibe models",
};

/** The names closest to `typed`: a known name that contains it or is within a third of its length in edits, compared in full and without the provider. */
export function closestModelNames(typed: string, known: readonly string[]): readonly string[] {
  const wanted = typed.trim().toLowerCase();
  if (wanted.length < 3) return [];
  const limit = Math.max(2, Math.floor(wanted.length / 3));
  const scored = [...new Set(known)].map((name) => {
    const full = name.toLowerCase();
    const bare = full.slice(full.indexOf("/") + 1);
    const leaf = full.slice(full.lastIndexOf("/") + 1);
    const distance = Math.min(...[full, bare, leaf].map((candidate) => editDistance(wanted, candidate)));
    return { name, distance: full.includes(wanted) ? Math.min(distance, 1) : distance };
  });
  return scored
    .filter(({ distance }) => distance <= limit)
    .sort((a, b) => a.distance - b.distance || a.name.localeCompare(b.name))
    .slice(0, MAX_SUGGESTIONS)
    .map(({ name }) => name);
}

/**
 * The error for a --model the gateway cannot resolve (not an alias, not `<provider>/<model>` of a known
 * provider): the session would send it anyway and fail with no reason. Undefined when the name resolves,
 * or fails for another reason the run itself reports; a model id of a known provider is never checked
 * against the live list, which can be a catalog fallback, so a name that would have run is not refused.
 */
export function unknownModelMessage(flag: string, context: TargetContext, liveRefs: readonly string[]): SafeText | undefined {
  const resolution = resolveModel(flag, context);
  if (resolution.ok || resolution.code !== "model_not_found") return undefined;
  const m = safeLabel(flag, MAX_NAME);
  const suggestions = closestModelNames(flag, [...knownAliases(context), ...liveRefs]);
  if (suggestions.length === 0) return uiFormat(UNKNOWN_MODEL, { m });
  return uiFormat(UNKNOWN_MODEL_SUGGEST, { m, s: safeLabel(suggestions.join(", "), MAX_NAME * MAX_SUGGESTIONS) });
}

/* ───────────────────────── The waiting line ───────────────────────── */

/** Silence after a request starts before stderr says which model is being waited for. */
export const WAITING_LINE_DELAY_MS = 3_000;

const WAITING: Localized = { en: "Waiting for {m}… (Ctrl+C to stop)", es: "Esperando a {m}… (Ctrl+C para parar)" };
const NOW_ASKING: Localized = { en: "Now asking {to} (before: {from})", es: "Ahora se pregunta a {to} (antes: {from})" };

/** Events that say nothing about the answer having started. */
const STILL_WAITING: ReadonlySet<AgentEvent["type"]> = new Set(["step-start", "upstream", "served-model", "notice", "sandbox"]);

export interface WaitingLine {
  /** Every event of the run, in order. */
  readonly observe: (event: AgentEvent) => void;
  /** No line is written after this. */
  readonly stop: () => void;
}

/**
 * For a -p run a person watches (never with --json, whose stream already has every attempt): one line when
 * a request has been silent for `delayMs`, and one whenever the next request goes to another model than
 * the one before. A run that answers quickly on one model prints nothing, so its output is unchanged.
 */
export function createWaitingLine(options: { readonly write: (line: string) => void; readonly delayMs?: number }): WaitingLine {
  const delayMs = options.delayMs ?? WAITING_LINE_DELAY_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let asked: { ref: string; label: SafeText; provider: string; id: string } | undefined;
  let stopped = false;
  const clear = (): void => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };
  return {
    observe(event) {
      if (stopped || STILL_WAITING.has(event.type)) return;
      clear();
      if (event.type !== "attempt") return;
      const ref = `${event.provider}/${event.model}`;
      const model = shortModel(ref, MAX_NAME);
      if (asked !== undefined && asked.ref !== ref) {
        const sameName = asked.label === model;
        const distinguish = (provider: string, id: string): SafeText => {
          const parts = id.replace(/:free$/iu, "").split("/").slice(-2);
          const name = parts.map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join(" / ");
          return safeLabel(asked?.provider === event.provider ? name : name + " · " + provider, MAX_NAME);
        };
        options.write(uiFormat(NOW_ASKING, {
          to: sameName ? distinguish(event.provider, event.model) : model,
          from: sameName ? distinguish(asked.provider, asked.id) : asked.label,
        }));
      }
      asked = { ref, label: model, provider: event.provider, id: event.model };
      timer = setTimeout(() => { options.write(uiFormat(WAITING, { m: model })); }, delayMs);
      timer.unref();
    },
    stop() {
      stopped = true;
      clear();
    },
  };
}

/* ───────────────────────── Refused actions ───────────────────────── */

const MAX_REFUSED_SHOWN = 3;
const MAX_REFUSED_LABEL = 120;
const NOT_ALLOWED: Localized = {
  en: 'Not allowed in this run: {what}. Nobody declined it: -p only does what its options permit. Allow a command with --allow-command "the exact command", file edits with --allow-edits, tests and builds with --allow-tests, other websites with --allow-web, or use --sandbox.',
  es: 'No permitido en esta ejecución: {what}. Nadie lo rechazó: -p solo hace lo que permiten sus opciones. Permite un comando con --allow-command "el comando exacto", la edición de archivos con --allow-edits, los tests y builds con --allow-tests, otras webs con --allow-web, o usa --sandbox.',
};
const SOME_ACTION: Localized = { en: "an action the AI tried", es: "una acción que intentó la IA" };
const AND_MORE: Localized = { en: "and {n} more", es: "y {n} más" };

/**
 * The stderr line of a run that exits 3 (a5#12): what was refused and which option allows it, also under
 * --json, where it was the only silent exit. `actions` is the model's text, already redacted by the
 * caller; each is cut to one safe line here.
 */
export function notAllowedLine(actions: readonly string[]): SafeText {
  if (actions.length === 0) return uiFormat(NOT_ALLOWED, { what: ui(SOME_ACTION) });
  const shown = actions.slice(0, MAX_REFUSED_SHOWN).map((action) => safeLabel(action, MAX_REFUSED_LABEL));
  const rest = actions.length - shown.length;
  const what = joinSafe(rest > 0 ? [...shown, uiFormat(AND_MORE, { n: rest })] : shown, ui({ en: ", ", es: ", " }));
  return uiFormat(NOT_ALLOWED, { what });
}
