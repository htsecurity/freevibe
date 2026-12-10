import type { SessionHandoff } from "../../agent/session-store.js";
import { joinSafe, ui, uiFormat, type SafeText } from "../../lib/safe-text.js";
import { spaces } from "../../tui/theme.js";
import { textWidth } from "../../tui/width.js";
import { truncateCells, wrapText } from "../../tui/wrap.js";
import { ago, INDENT, label, SEP, SPACE, type ViewContext } from "./format.js";

/**
 * Session continuity views: the welcome's "last session" line and the handoff block a resume prints
 * (objective, files, last failure, how the last turn ended). Pure functions of their data.
 */

/** Files named in the block before it says "+N". */
const SHOWN_FILES = 4;
/** Cells the welcome's quoted prompt needs to be worth showing. */
const MIN_PROMPT_CELLS = 10;

export interface LastSession {
  readonly ageMs: number;
  readonly firstPrompt: string;
}

/** ` Última sesión hace 55 min: «Haz un video…» · /continuar`, cut to the width at the prompt. */
export function lastSessionLines(last: LastSession, ctx: ViewContext): SafeText[] {
  const { style } = ctx.theme;
  const age = ago(last.ageMs);
  const head = style.textMuted(uiFormat({ en: "Last session {age}: ", es: "Última sesión {age}: " }, { age }));
  const bare = style.textMuted(uiFormat({ en: "Last session {age}", es: "Última sesión {age}" }, { age }));
  const tail = joinSafe([style.textMuted(SEP()), style.accent(ui({ en: "/continue", es: "/continuar" }))]);
  const room = ctx.width - 1 - textWidth(head) - textWidth(tail);
  // Narrow terminals drop the prompt before they lose /continuar.
  const parts = last.firstPrompt && room >= MIN_PROMPT_CELLS
    ? [head, ui({ en: "“", es: "«" }), truncateCells(label(last.firstPrompt, 160), room - 2, ctx.theme), ui({ en: "”", es: "»" })]
    : [bare];
  return [truncateCells(joinSafe([SPACE(), ...parts, tail]), ctx.width, ctx.theme)];
}

function endedText(ended: string): SafeText {
  switch (ended) {
    case "done": return ui({ en: "finished", es: "completado" });
    case "user": return ui({ en: "you stopped it", es: "lo paraste tú" });
    case "error": return ui({ en: "stopped by an error", es: "paró por un error" });
    case "step-cap": return ui({ en: "paused at the step limit", es: "paró en el límite de pasos" });
    case "quota": return ui({ en: "no free AI was left", es: "no quedaba IA gratis" });
    case "requests": return ui({ en: "request limit reached", es: "llegó al límite de peticiones" });
    case "deadline": return ui({ en: "time limit reached", es: "llegó a la hora límite" });
    case "stuck": return ui({ en: "it was not making progress", es: "no avanzaba" });
    case "sandbox-lost": return ui({ en: "the sandbox stopped responding", es: "la sandbox dejó de responder" });
    case "budget": return ui({ en: "cost cap reached (/maxcost)", es: "llegó al tope de gasto (/presupuesto)" });
    default: return label(ended, 32);
  }
}

function filesText(files: readonly string[]): SafeText {
  const shown = files.slice(-SHOWN_FILES).reverse().map((file) => label(file, 60));
  const more = files.length - shown.length;
  const list = joinSafe(shown, ui({ en: ", ", es: ", " }));
  return more > 0 ? joinSafe([list, uiFormat({ en: " +{n}", es: " +{n}" }, { n: more })]) : list;
}

/** `name  value` rows with the value wrapped under itself. */
function row(name: SafeText, value: SafeText, nameWidth: number, ctx: ViewContext): SafeText[] {
  const head = joinSafe([INDENT(), ctx.theme.style.textMuted(name), spaces(Math.max(0, nameWidth - textWidth(name)) + 1)]);
  const rows = wrapText(value, Math.max(1, ctx.width - textWidth(head)));
  return rows.map((text, index) => joinSafe([index === 0 ? head : spaces(textWidth(head)), text]));
}

/**
 * The handoff block after a resume:
 *  ⎿ Retomas: «Haz un video…»
 *    Archivos     src/video.ts, src/app.ts
 *    Último fallo npm test → Error: expected 1 to be 2
 *    Final        paró en el límite de pasos
 */
export function handoffLines(handoff: SessionHandoff, ctx: ViewContext): SafeText[] {
  const { style, glyph } = ctx.theme;
  const head = joinSafe([SPACE(), style.textFaint(glyph.result), SPACE()]);
  const title = handoff.objective
    ? joinSafe([style.bold(ui({ en: "Resuming: ", es: "Retomas: " })), ui({ en: "“", es: "«" }), label(handoff.objective, 160), ui({ en: "”", es: "»" })])
    : style.bold(ui({ en: "Resuming the last session", es: "Retomas la última sesión" }));
  const titleRows = wrapText(title, Math.max(1, ctx.width - textWidth(head)))
    .map((text, index) => joinSafe([index === 0 ? head : spaces(textWidth(head)), text]));
  const names = {
    files: ui({ en: "Files", es: "Archivos" }),
    failing: ui({ en: "Last failure", es: "Último fallo" }),
    ended: ui({ en: "Ended", es: "Final" }),
  };
  const nameWidth = Math.max(...Object.values(names).map((name) => textWidth(name)));
  const failing = handoff.failing
    ? joinSafe([
        style.code(label(handoff.failing.command, 160)),
        ...(handoff.failing.error ? [SPACE(), style.textFaint(glyph.arrow), SPACE(), style.warning(label(handoff.failing.error, 160))] : []),
      ])
    : undefined;
  const ok = handoff.ended === "done";
  return [
    ...titleRows,
    ...(handoff.files.length > 0 ? row(names.files, filesText(handoff.files), nameWidth, ctx) : []),
    ...(failing ? row(names.failing, failing, nameWidth, ctx) : []),
    ...row(names.ended, ok ? style.success(endedText(handoff.ended)) : style.warning(endedText(handoff.ended)), nameWidth, ctx),
  ];
}
