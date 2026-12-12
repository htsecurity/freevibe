/**
 * GET /app/api/meta (web spec §2.2): what the client needs at boot. `commands` is generated from the
 * TUI's HELP_COMMANDS, PALETTE_PRIORITY and WEB_PARITY, so the web palette follows the same rules; the
 * mode cycle is Shift+Tab's (`CYCLE_MODES`: the three basic modes, never Auto, Full or Accept all); the prompt guard comes from prompt-guard.ts (F3).
 */
import { WEB_PARITY } from "../../agent/service/parity.js";
import { PERMISSION_KEY_GUARD_MS, TYPING_KEY_GUARD_MS, TYPING_PAUSE_MS } from "../../agent/service/prompt-guard.js";
import { CYCLE_MODES } from "../../app/modes.js";
import { PALETTE_PRIORITY } from "../../app/slash.js";
import { HELP_COMMANDS, HELP_GROUP_TITLES, HELP_GROUPS, isBasicCommand, KEY_GROUPS, MODE_DETAILS } from "../../app/views/help.js";
import { sendOk } from "../pipeline.js";
import type { CommandMeta, MetaResponse, ShortcutMeta } from "../protocol.js";
import type { RouteContext, RouteSpec } from "./types.js";

/** D18 shortcuts as the browser offers them. */
export const WEB_SHORTCUTS: readonly ShortcutMeta[] = [
  { keys: "Shift+Tab", action: { es: "Cambiar entre Preguntar, Editar sin preguntar y Solo planear", en: "Cycle Ask, Edit without asking and Plan only" } },
  { keys: "Esc", action: { es: "Parar la tarea o cancelar la tarjeta", en: "Stop the task or cancel the card" } },
  { keys: "Alt+T", action: { es: "Ver el último razonamiento", en: "Show the last reasoning" } },
  { keys: "Ctrl+P / ↑", action: { es: "Recuperar mensajes anteriores", en: "Recall earlier messages" } },
  { keys: "/", action: { es: "Comandos", en: "Commands" } },
  { keys: "@", action: { es: "Adjuntar un archivo", en: "Attach a file" } },
];

export function commandMeta(): readonly CommandMeta[] {
  return HELP_COMMANDS.map((entry) => {
    const parity = WEB_PARITY[entry.id];
    const rank = PALETTE_PRIORITY.indexOf(entry.id);
    return {
      id: entry.id,
      names: { es: [...entry.names.es], en: [...entry.names.en] },
      group: entry.group,
      risky: entry.risky === true,
      basic: isBasicCommand(entry.id),
      summary: entry.summary,
      paletteRank: rank < 0 ? null : rank,
      web: parity.web,
      ...(parity.reason !== undefined ? { webReason: parity.reason } : {}),
    };
  });
}

/** S8 Ayuda: the TUI's short /ayuda groups (the basic commands) and the group titles of /ayuda todo. */
export function helpMeta(): NonNullable<MetaResponse["help"]> {
  return {
    key: KEY_GROUPS.map((group) => ({ title: group.title, ids: [...group.ids] })),
    groups: HELP_GROUPS.map((id) => ({ id, title: HELP_GROUP_TITLES[id] })),
  };
}

async function meta({ res, appOrigin, services }: RouteContext): Promise<void> {
  sendOk<MetaResponse>(res, {
    version: services.version,
    platform: process.platform,
    lang: services.lang(),
    appOrigin,
    features: await services.features(),
    ...(services.admin !== undefined ? { admin: true as const } : {}),
    help: helpMeta(),
    commands: commandMeta(),
    modeCycle: [...CYCLE_MODES],
    modeDetails: MODE_DETAILS,
    shortcuts: WEB_SHORTCUTS,
    promptGuard: { keyGuardMs: PERMISSION_KEY_GUARD_MS, typingPauseMs: TYPING_PAUSE_MS, typingKeyGuardMs: TYPING_KEY_GUARD_MS },
  });
}

export const META_ROUTES: readonly RouteSpec[] = [{ method: "GET", path: "/app/api/meta", access: "session", handle: meta }];
