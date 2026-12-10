import type { Localized } from "../../catalog/schema.js";

/**
 * Web parity as data (web spec §1.2 parity.ts, §4, D8): what the browser does for each of the 45
 * HELP_COMMANDS ids. The kind names the web's answer to the bare command, as the palette shows it:
 * - `action`: a service action runs (it may open a confirmation card first);
 * - `panel`: a page, dialog, menu or popover opens (an argument may still apply a value at once);
 * - `card`: an info card answers in the transcript;
 * - `terminal-only`: no browser equivalent, with the reason.
 * The parity gate (S9) checks that slash-dispatch routes every id; this module stays data.
 */

/** Every HELP_COMMANDS id (src/app/views/help.ts types its ids with this list; a test keeps them equal). */
export const HELP_COMMAND_IDS = [
  "/apis", "/roles", "/plan-uso", "/esfuerzo", "/goal", "/maxcost", "/advisor", "/subtareas", "/modelo", "/local", "/privado",
  "/claves", "/setup", "/pensar", "/herramientas", "/configurar", "/sandbox", "/modo", "/seguridad", "/privacidad", "/loops",
  "/diff", "/deshacer", "/salida", "/permisos", "/init", "/pensamiento", "/estadisticas", "/uso", "/probar", "/nuevo",
  "/reanudar", "/continuar", "/compactar", "/contexto", "/estado", "/ajustes", "/ide", "/gateway", "/doctor", "/actualizar",
  "/tema", "/idioma", "/ayuda", "/salir",
] as const;

export type HelpCommandId = (typeof HELP_COMMAND_IDS)[number];

export type WebParityKind = "action" | "panel" | "card" | "terminal-only";

export interface WebParity {
  readonly web: WebParityKind;
  /** Required for terminal-only; otherwise a note where the web differs (≈ or partial rows). */
  readonly reason?: Localized;
}

const action: WebParity = { web: "action" };
const panel: WebParity = { web: "panel" };
const card: WebParity = { web: "card" };

/** One entry per id; the comments name the §4 row. */
export const WEB_PARITY: Readonly<Record<HelpCommandId, WebParity>> = {
  "/apis": panel, // P35 Proveedores › Conectar
  "/roles": panel, // P30 Ajustes › Modelos › Roles
  "/plan-uso": panel, // P31 Plan de uso dialog
  "/esfuerzo": panel, // P28 composer Effort menu
  "/goal": panel, // P73 cost chip popover
  "/maxcost": panel, // P74 cost chip popover
  "/advisor": panel, // P32 Ajustes › Agente
  "/subtareas": panel, // P33 Ajustes › Agente
  "/modelo": panel, // P24 model picker
  "/local": panel, // P25 Ajustes › IA local
  "/privado": action, // P26 POST /private
  "/claves": panel, // P36 Proveedores rows
  "/setup": panel, // P37 onboarding
  "/pensar": panel, // P27 Ajustes › IA local switch
  "/herramientas": panel, // P39 Herramientas page
  "/configurar": panel, // P40 Herramientas › Configurar, with a preview
  "/sandbox": panel, // P56 Tu ordenador ⇄ Sandbox switch and drawer
  "/modo": panel, // P44 composer Mode menu
  "/seguridad": card, // P67 security lines
  "/privacidad": panel, // P68 Ajustes › Privacidad
  "/loops": card, // P34 loops card
  "/diff": panel, // P21 Cambios panel
  "/deshacer": action, // P22 confirm/undo cards
  "/salida": card, // P23 full output
  "/permisos": panel, // P47 Permisos concedidos
  "/init": action, // P15 AGENTS.md
  "/pensamiento": panel, // P09 thought viewer (Alt+T)
  "/estadisticas": card, // P75 statistics
  "/uso": panel, // P76 Sistema › Uso y cuotas
  "/probar": action, // P38 confirm/provider-test, then live results
  "/nuevo": action, // P16 new conversation
  "/reanudar": panel, // P17 session list in the sidebar
  "/continuar": action, // P18 continue the last one
  "/compactar": action, // P19 compact
  "/contexto": card, // P20 context estimate and window
  "/estado": card, // P77 status card
  "/ajustes": panel, // P79 Ajustes pages
  "/ide": panel, // P41 preview and confirm
  "/gateway": {
    web: "card", // P42 partial: the bare command shows the status
    reason: {
      en: "The web panel runs on the gateway, so there is nothing to start; stopping it is “Shut down freevibe” in System.",
      es: "El panel web funciona sobre el gateway, así que no hay nada que arrancar; pararlo es «Apagar freevibe» en Sistema.",
    },
  },
  "/doctor": panel, // P43 Sistema › Diagnóstico
  "/actualizar": action, // P29 confirm/catalog-update
  "/tema": {
    web: "terminal-only", // v0.4 terminal colours
    reason: {
      en: "/theme changes the colours of the terminal app. The web panel has its own: Settings › General › Theme.",
      es: "/tema cambia los colores de la app de terminal. El panel web tiene el suyo: Ajustes › General › Tema.",
    },
  },
  "/idioma": action, // P80 language switch
  "/ayuda": card, // P81 help
  "/salir": action, // P82 close the project
};
