import { joinSafe, ui, uiFormat, type SafeText } from "../../lib/safe-text.js";
import { textWidth } from "../../tui/width.js";
import { heading, indented, label, labelled, SPACE, type ViewContext } from "./format.js";

/**
 * `/seguridad`: output, not a prompt, so it flows as indented text (no box). Facts sit in two
 * columns whose label width is computed from the labels, so every value starts in the same column
 * in both languages. Host mode is one warning line, not a red box: it is the normal state.
 */

export type SecurityModel =
  | { readonly kind: "host" }
  | { readonly kind: "sandbox"; readonly tier: string; readonly grade: string; readonly network: "none" | "bridge" };

interface Fact {
  readonly name: SafeText;
  readonly value: SafeText;
}

function hostFacts(ctx: ViewContext): Fact[] {
  return [
    {
      name: ui({ en: "Commands", es: "Comandos" }),
      value: ui({
        en: "run on your computer; installs, git clone/push, curl and web tools can send data out.",
        es: "se ejecutan en tu ordenador; instalaciones, git clone/push, curl y herramientas web pueden enviar datos fuera.",
      }),
    },
    {
      name: ui({ en: "Secrets", es: "Secretos" }),
      value: ui({
        en: ".env, keys and .git are protected from the agent's file tools, but a command you approve is not sandboxed.",
        es: ".env, claves y .git están protegidos de las herramientas de archivo, pero un comando aprobado no está aislado.",
      }),
    },
    { name: ui({ en: "Fix", es: "Solución" }), value: ctx.theme.style.accent(ui({ en: "type /sandbox to work in an isolated VM copy", es: "escribe /sandbox para trabajar en una copia aislada en VM" })) },
  ];
}

function sandboxFacts(model: Extract<SecurityModel, { kind: "sandbox" }>, ctx: ViewContext): Fact[] {
  const { style } = ctx.theme;
  return [
    { name: ui({ en: "Isolation", es: "Aislamiento" }), value: style.success(uiFormat({ en: "{t} · grade {g}", es: "{t} · grado {g}" }, { t: label(model.tier, 28), g: label(model.grade, 12) })) },
    {
      name: ui({ en: "Network", es: "Red" }),
      value: model.network === "bridge"
        ? style.warning(ui({ en: "online · DNS + HTTPS 443 only (installs can leave)", es: "online · solo DNS + HTTPS 443 (las instalaciones pueden salir)" }))
        : style.success(ui({ en: "offline · no egress", es: "offline · sin salida a internet" })),
    },
    { name: ui({ en: "Copy", es: "Copia" }), value: ui({ en: "the project copy excludes .env, .git, node_modules, symlinks and hard links", es: "la copia del proyecto excluye .env, .git, node_modules, symlinks y hard links" }) },
    { name: ui({ en: "Limits", es: "Límites" }), value: ui({ en: "non-root, no capabilities, read-only rootfs, 2 CPU / 2 GB / 256 pids, no Docker socket", es: "sin root, sin capabilities, rootfs de solo lectura, 2 CPU / 2 GB / 256 pids, sin socket de Docker" }) },
    { name: ui({ en: "Changes", es: "Cambios" }), value: ui({ en: "stay in the copy until you review and apply them", es: "se quedan en la copia hasta que los revises y apliques" }) },
  ];
}

/** `! Host mode: …` — the one warning of host mode. */
function hostWarning(ctx: ViewContext): SafeText[] {
  const { style, glyph } = ctx.theme;
  const text = ui({ en: "Host mode: no isolation, commands run on your computer", es: "Modo host: sin aislamiento, los comandos se ejecutan en tu ordenador" });
  return indented(style.warning(joinSafe([glyph.warn, SPACE(), text])), ctx);
}

/** Where to read what each provider does with the code (/privacidad), in both modes. */
function dataFact(ctx: ViewContext): Fact {
  return {
    name: ui({ en: "Data", es: "Datos" }),
    value: ctx.theme.style.accent(ui({
      en: "type /privacy to see what each provider does with your code and how to opt out",
      es: "escribe /privacidad para ver qué hace cada proveedor con tu código y cómo evitarlo",
    })),
  };
}

export function securityPanelLines(model: SecurityModel, ctx: ViewContext): SafeText[] {
  const facts = [...(model.kind === "host" ? hostFacts(ctx) : sandboxFacts(model, ctx)), dataFact(ctx)];
  // One space of `labelled` plus one here: two cells between the longest label and its value.
  const nameWidth = Math.max(...facts.map((fact) => textWidth(fact.name))) + 1;
  const rows = facts.flatMap((fact) => labelled(ctx.theme.style.textMuted(fact.name), fact.value, nameWidth, ctx));
  return [
    ...heading(ui({ en: "Security & isolation", es: "Seguridad y aislamiento" }), ctx),
    ...(model.kind === "host" ? hostWarning(ctx) : []),
    ...rows,
  ];
}
