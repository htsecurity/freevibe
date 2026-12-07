import { joinSafe, ui, uiFormat } from "../../lib/safe-text.js";
import { hasInvisible, revealInvisible } from "../../lib/sanitize.js";
import { spaces } from "../../tui/theme.js";
import { textWidth } from "../../tui/width.js";
import { padCells, truncateCells, wrapExact } from "../../tui/wrap.js";
import { boxInner, count, dotted, label, localized, MAX_MODEL, modelName, prose, proseLabel, SPACE, unreachable } from "./format.js";
/** §5.2: pending type-ahead is discarded and keys are ignored this long. */
export const PERMISSION_KEY_GUARD_MS = 250;
/** A diff line hides something when it holds an invisible character other than a tab (code indentation). */
function lineHides(line) {
    return hasInvisible(line.text.replaceAll("\t", ""));
}
/** Red box and no session grant (§7.4). Fails closed: the view re-checks every shown string. */
export function isDangerous(request) {
    switch (request.kind) {
        case "command":
            return (request.classification.level === "red" ||
                request.classification.invisible ||
                hasInvisible(request.command) ||
                hasInvisible(request.cwd) ||
                (request.why !== undefined && hasInvisible(request.why)));
        case "file":
            return hasInvisible(request.diff.path) || request.diff.lines.some(lineHides);
        case "web":
            return hasInvisible(request.url) || hasInvisible(request.host) || (request.redirectFrom !== undefined && hasInvisible(request.redirectFrom));
        default:
            return unreachable(request);
    }
}
/** Option 2 ("no volver a preguntar") is offered only when every rule allows it (§5.2). */
export function offersSessionGrant(request) {
    if (isDangerous(request))
        return false;
    if (request.kind === "file" || request.kind === "web")
        return true;
    const { classification } = request;
    return classification.grantable && !classification.compound && (classification.level === "other" || classification.level === "auto");
}
const quoted = (text) => uiFormat({ en: "“{t}”", es: "«{t}»" }, { t: text });
/**
 * `lo pide: kilo › Beam Contributor`: the provider and the model's display name (modelName, as the status
 * line shows it: the live catalog's name, else a tidy id), `(pedido)` while no model has answered yet.
 */
function askedBy(origin, ctx, facts) {
    const { theme } = ctx;
    const name = modelName(origin.served ?? origin.model, facts, MAX_MODEL);
    const model = origin.served !== undefined ? name : joinSafe([name, SPACE(), theme.style.textMuted(ui({ en: "(requested)", es: "(pedido)" }))]);
    return uiFormat({ en: "asked by: {o}", es: "lo pide: {o}" }, { o: joinSafe([label(origin.provider), SPACE(), theme.glyph.prompt, SPACE(), model]) });
}
function hintFor(request, options) {
    const keys = uiFormat({ en: "1-{n} or ↑↓ Enter · Esc = No", es: "1-{n} o ↑↓ Enter · Esc = No" }, { n: options });
    return request.kind === "file" ? joinSafe([keys, ui({ en: " · d = see the whole change", es: " · d = ver el cambio completo" })]) : keys;
}
function prompt(request, title, body, options) {
    return {
        title,
        body,
        options,
        initialIndex: 0,
        cancelValue: "deny",
        tone: isDangerous(request) ? "danger" : "normal",
        keyGuardMs: PERMISSION_KEY_GUARD_MS,
        hint: hintFor(request, options.length),
        ...(request.kind === "file" ? { extraKeys: { d: "show-diff" } } : {}),
    };
}
/* ───────────────────────── Commands ───────────────────────── */
function commandTitle(request, ctx) {
    const base = ui({ en: "Run command", es: "Ejecutar comando" });
    const g = ctx.theme.glyph;
    if (isDangerous(request))
        return joinSafe([base, ui({ en: " · ", es: " · " }), g.fail, ui({ en: " DANGEROUS", es: " PELIGROSO" })]);
    if (request.classification.level === "amber")
        return joinSafe([base, ui({ en: " · ", es: " · " }), g.warn, ui({ en: " CAREFUL", es: " CUIDADO" })]);
    return base;
}
/** Where it runs. The folder is exact; when the line is too long, the folder gets its own row so our words are not split. */
function whereLines(request, ctx) {
    const minutes = Math.max(1, Math.round(request.timeoutSeconds / 60));
    const cwd = revealInvisible(request.cwd);
    const shell = label(request.shell, 20);
    const whole = uiFormat({ en: "in {cwd} · {shell} · {m} min max", es: "en {cwd} · {shell} · máximo {m} min" }, { cwd, shell, m: minutes });
    if (textWidth(whole) <= boxInner(ctx))
        return [whole];
    return [
        uiFormat({ en: "in {cwd}", es: "en {cwd}" }, { cwd }),
        ...prose(uiFormat({ en: "{shell} · {m} min max", es: "{shell} · máximo {m} min" }, { shell, m: minutes }), ctx),
    ];
}
function warningLines(request, ctx) {
    const { theme } = ctx;
    const { classification } = request;
    const red = classification.level === "red";
    const mark = red ? theme.glyph.fail : theme.glyph.warn;
    const paint = red ? theme.style.danger : theme.style.warning;
    const reasons = classification.reasons.map((reason) => paint(joinSafe([mark, SPACE(), localized(reason)])));
    const hidden = isDangerous(request) && !red
        ? [theme.style.danger(joinSafe([theme.glyph.fail, SPACE(), ui({ en: "It has invisible, control or line-break characters, shown as ⟨U+…⟩.", es: "Tiene caracteres invisibles, de control o saltos de línea, mostrados como ⟨U+…⟩." })]))]
        : [];
    const project = classification.runsProjectCode ? [ui({ en: "Runs project code, which the model can change.", es: "Ejecuta código del proyecto, que el modelo puede cambiar." })] : [];
    const noGrant = offersSessionGrant(request) ? [] : [ui({ en: "This command can't be allowed for the whole session.", es: "Esta orden no se puede permitir para toda la sesión." })];
    return [...reasons, ...hidden, ...project, ...noGrant].flatMap((text) => prose(text, ctx));
}
const FIRST_COMMAND = {
    en: "An approved command runs with your permissions and can read or change anything you can. freevibe does not sandbox commands.",
    es: "Un comando aprobado se ejecuta con tus permisos y puede leer o cambiar cualquier cosa a la que tú tengas acceso. freevibe no aísla los comandos.",
};
function tellOption(ctx) {
    return { label: proseLabel(ui({ en: "No, and tell it what to do differently", es: "No, y explicarle qué hacer distinto" }), ctx), value: "deny-tell" };
}
function commandOptions(request, layout, ctx) {
    const tell = tellOption(ctx);
    if (isDangerous(request)) {
        return [
            { label: ui({ en: "No (recommended)", es: "No (recomendado)" }), value: "deny" },
            { label: ui({ en: "Yes, this time only", es: "Sí, solo esta vez" }), value: "allow" },
            tell,
        ];
    }
    const yes = { label: ui({ en: "Yes", es: "Sí" }), value: "allow" };
    if (!offersSessionGrant(request))
        return [yes, tell];
    const session = layout === "full"
        ? sessionLabel(request, ctx)
        : proseLabel(ui({ en: "Yes, and don't ask again for this exact command this session", es: "Sí, y no volver a preguntar por este comando exacto en esta sesión" }), ctx);
    return [yes, { label: session, value: "allow-session" }, tell];
}
/** The grant quotes the exact command; when it doesn't fit one row, our words wrap at word breaks and the command keeps its own rows. */
function sessionLabel(request, ctx) {
    const command = quoted(revealInvisible(request.command));
    const whole = uiFormat({ en: "Yes, and don't ask again for {c} this session", es: "Sí, y no volver a preguntar por {c} en esta sesión" }, { c: command });
    if (textWidth(whole) <= boxInner(ctx) - 5)
        return whole;
    const lead = proseLabel(ui({ en: "Yes, and don't ask again this session for:", es: "Sí, y no volver a preguntar en esta sesión por:" }), ctx);
    return joinSafe([lead, command], ui({ en: "\n", es: "\n" }));
}
function whyLine(why) {
    return uiFormat({ en: "The model says: “{w}”", es: "El modelo dice: «{w}»" }, { w: revealInvisible(why) });
}
/** The dirty card (Auto on the host, after the AI wrote something): No first, then once, then the session. */
export const isAfterChanges = (request) => request.afterChanges === true && !isDangerous(request);
const AFTER_CHANGES_TITLE = { en: "Run the code the AI just wrote?", es: "¿Ejecutar el código que acaba de escribir la IA?" };
const AFTER_CHANGES_BODY = {
    en: "This test or build runs the code the AI wrote in this session, on this computer, with your account's access. Review the changes first, or use /sandbox to run it isolated.",
    es: "Este test o build ejecuta el código que la IA ha escrito en esta sesión, en este ordenador y con el acceso de tu cuenta. Revisa antes los cambios, o usa /sandbox para ejecutarlo aislado.",
};
function afterChangesOptions(ctx) {
    return [
        { label: ui({ en: "No", es: "No" }), value: "deny" },
        { label: ui({ en: "Yes, this time only", es: "Sí, solo esta vez" }), value: "allow" },
        { label: proseLabel(ui({ en: "Yes for this session, I understand the risk", es: "Sí durante esta sesión, entiendo el riesgo" }), ctx), value: "allow-session" },
    ];
}
function commandPrompt(request, ctx, options) {
    const layout = options.layout ?? "full";
    const head = layout === "full"
        ? [ctx.theme.style.bold(revealInvisible(request.command)), ...whereLines(request, ctx), ...(request.why !== undefined ? [whyLine(request.why)] : [])]
        : [...prose(ctx.theme.style.warning(ui({ en: "long command: review it above", es: "comando largo: revísalo arriba" })), ctx), ...whereLines(request, ctx)];
    const requested = prose(ctx.theme.style.textMuted(askedBy(request.requestedBy, ctx, options.requesterFacts)), ctx);
    if (isAfterChanges(request)) {
        const warning = prose(ctx.theme.style.warning(joinSafe([ctx.theme.glyph.warn, SPACE(), ui(AFTER_CHANGES_BODY)])), ctx);
        return prompt(request, ui(AFTER_CHANGES_TITLE), [...head, ...requested, ...warning], afterChangesOptions(ctx));
    }
    const first = options.firstCommand ? prose(ctx.theme.style.textMuted(ui(FIRST_COMMAND)), ctx) : [];
    return prompt(request, commandTitle(request, ctx), [...head, ...requested, ...warningLines(request, ctx), ...first], commandOptions(request, layout, ctx));
}
/* ───────────────────────── Web addresses (web_fetch) ───────────────────────── */
const WEB_TITLE = { en: "Open this web address?", es: "¿Abrir esta dirección web?" };
const WEB_RISK = {
    en: "The address itself can carry data from the project out of this computer, to whoever runs that site. Allow it only if you trust it.",
    es: "La propia dirección puede llevar datos del proyecto fuera de tu ordenador, a quien gestione esa web. Permítelo solo si confías en ella.",
};
function webOptions(request, ctx) {
    const no = { label: ui({ en: "No", es: "No" }), value: "deny" };
    const once = { label: ui({ en: "Yes, this time only", es: "Sí, solo esta vez" }), value: "allow" };
    if (!offersSessionGrant(request))
        return [no, once];
    const host = revealInvisible(request.host);
    const session = proseLabel(uiFormat({ en: "Yes for {h} this session", es: "Sí para {h} durante esta sesión" }, { h: host }), ctx);
    return [no, once, { label: session, value: "allow-session" }];
}
function redirectLine(from) {
    return uiFormat({ en: "A page sent it here: {f}", es: "Una página la ha redirigido aquí: {f}" }, { f: revealInvisible(from) });
}
/** No first and on Esc (cancel-first); the whole URL as it will be fetched, never cut. */
function webPrompt(request, ctx, options) {
    const { theme } = ctx;
    const address = (options.layout ?? "full") === "full"
        ? [theme.style.bold(revealInvisible(request.url))]
        : prose(theme.style.warning(ui({ en: "long address: review it above", es: "dirección larga: revísala arriba" })), ctx);
    const host = uiFormat({ en: "site: {h}", es: "web: {h}" }, { h: revealInvisible(request.host) });
    const from = request.redirectFrom !== undefined ? prose(redirectLine(request.redirectFrom), ctx) : [];
    const requested = prose(theme.style.textMuted(askedBy(request.requestedBy, ctx, options.requesterFacts)), ctx);
    const risk = prose(theme.style.warning(joinSafe([theme.glyph.warn, SPACE(), ui(WEB_RISK)])), ctx);
    const hidden = isDangerous(request)
        ? prose(theme.style.danger(joinSafe([theme.glyph.fail, SPACE(), ui({ en: "It has invisible or control characters, shown as ⟨U+…⟩.", es: "Tiene caracteres invisibles o de control, mostrados como ⟨U+…⟩." })])), ctx)
        : [];
    return prompt(request, ui(WEB_TITLE), [...address, host, ...from, ...requested, ...risk, ...hidden], webOptions(request, ctx));
}
/**
 * `12   text`, `13 − text`, `13 + text`: faint right-aligned number, coloured sign, text through
 * revealInvisible in the terminal's own colour. Added and removed rows carry the diff background
 * up to `fill.width` when colour is on and the row fits (a longer prompt row wraps as it is).
 */
function diffRow(line, numberWidth, ctx, fill) {
    const { style } = ctx.theme;
    const number = style.textFaint(joinSafe([spaces(Math.max(0, numberWidth - String(line.line).length)), uiFormat({ en: "{n}", es: "{n}" }, { n: line.line })]));
    const text = revealInvisible(line.text);
    const sign = line.kind === "add" ? style.success(ui({ en: "+", es: "+" })) : line.kind === "remove" ? style.danger(ui({ en: "−", es: "−" })) : SPACE();
    const whole = joinSafe([number, SPACE(), sign, SPACE(), text]);
    const row = fill.truncate ? truncateCells(whole, fill.width, ctx.theme) : whole;
    switch (line.kind) {
        case "context":
            return row;
        case "add":
        case "remove": {
            const background = line.kind === "add" ? style.diffAddBg : style.diffDelBg;
            const padded = ctx.theme.options.color && textWidth(row) <= fill.width ? padCells(row, fill.width) : row;
            return background(padded);
        }
        default:
            return unreachable(line.kind);
    }
}
/** Diff rows with a dim `…` where a hunk ends and the next begins. */
export function diffRows(diff, ctx, fill = { width: ctx.width }) {
    const numberWidth = Math.max(1, ...diff.lines.map((line) => String(line.line).length));
    const gap = ctx.theme.style.textMuted(ctx.theme.glyph.ellipsis);
    return diff.lines.flatMap((line, index) => {
        const before = diff.lines[index - 1];
        const jump = before !== undefined && line.kind !== "remove" && before.kind !== "remove" && line.line > before.line + 1;
        const row = diffRow(line, numberWidth, ctx, fill);
        return jump ? [gap, row] : [row];
    });
}
function changeCounts(diff, ctx) {
    return joinSafe([ctx.theme.style.success(uiFormat({ en: "+{n}", es: "+{n}" }, { n: count(diff.added) })), SPACE(), ctx.theme.style.danger(uiFormat({ en: "−{n}", es: "−{n}" }, { n: count(diff.removed) }))]);
}
function fileOptions(request, ctx) {
    const yes = { label: ui({ en: "Yes", es: "Sí" }), value: "allow" };
    const tell = tellOption(ctx);
    if (!offersSessionGrant(request))
        return [yes, tell];
    return [yes, { label: proseLabel(ui({ en: "Yes, and don't ask again about file changes this session", es: "Sí, y no volver a preguntar por cambios de archivos en esta sesión" }), ctx), value: "allow-session" }, tell];
}
function filePrompt(request, ctx, options) {
    const { diff } = request;
    const { theme } = ctx;
    const danger = isDangerous(request);
    const base = diff.isNewFile ? ui({ en: "Create file", es: "Crear archivo" }) : ui({ en: "Change file", es: "Cambiar archivo" });
    const title = danger ? joinSafe([base, ui({ en: " · ", es: " · " }), theme.glyph.fail, ui({ en: " INVISIBLE CHARACTERS", es: " CARACTERES INVISIBLES" })]) : base;
    const head = dotted([theme.style.bold(revealInvisible(diff.path)), changeCounts(diff, ctx), theme.style.textMuted(askedBy(request.requestedBy, ctx, options.requesterFacts))]);
    const body = (options.layout ?? "full") === "full" ? diffRows(diff, ctx, { width: boxInner(ctx) }) : prose(theme.style.warning(ui({ en: "long change: review it above", es: "cambio largo: revísalo arriba" })), ctx);
    const warning = danger
        ? prose(theme.style.danger(joinSafe([theme.glyph.fail, SPACE(), ui({ en: "It has invisible or control characters, shown as ⟨U+…⟩.", es: "Tiene caracteres invisibles o de control, mostrados como ⟨U+…⟩." })])), ctx)
        : [];
    const question = diff.isNewFile ? ui({ en: "Create this file?", es: "¿Crear este archivo?" }) : ui({ en: "Apply this change?", es: "¿Aplicar este cambio?" });
    return prompt(request, title, [head, ...body, ...warning, question], fileOptions(request, ctx));
}
/* ───────────────────────── Public API ───────────────────────── */
export function permissionPrompt(request, ctx, options = {}) {
    switch (request.kind) {
        case "command":
            return commandPrompt(request, ctx, options);
        case "file":
            return filePrompt(request, ctx, options);
        case "web":
            return webPrompt(request, ctx, options);
        default:
            return unreachable(request);
    }
}
/** The whole diff for the scrollback (`d`, and before a compact file prompt). Rows wrap losslessly. */
export function fullDiffLines(diff, ctx) {
    const gap = ctx.theme.style.textFaint(ctx.theme.glyph.gap);
    const head = dotted([ctx.theme.style.bold(revealInvisible(diff.path)), changeCounts(diff, ctx)]);
    return [head, ...diffRows(diff, ctx)].flatMap((row) => wrapExact(row, ctx.width, gap));
}
/** What S15 commits before a compact prompt: the whole command and why, the whole URL, or the whole diff (A16.4). */
export function permissionScrollback(request, ctx) {
    if (request.kind === "file")
        return fullDiffLines(request.diff, ctx);
    const gap = ctx.theme.style.textFaint(ctx.theme.glyph.gap);
    if (request.kind === "web") {
        const title = ctx.theme.style.bold(ui({ en: "Web address to approve (in full):", es: "Dirección web que se pide abrir (completa):" }));
        const lines = [title, revealInvisible(request.url), ...(request.redirectFrom !== undefined ? [redirectLine(request.redirectFrom)] : [])];
        return lines.flatMap((line) => wrapExact(line, ctx.width, gap));
    }
    const title = ctx.theme.style.bold(ui({ en: "Command to approve (in full):", es: "Comando que se pide aprobar (completo):" }));
    const lines = [title, revealInvisible(request.command), ...(request.why !== undefined ? [whyLine(request.why)] : [])];
    return lines.flatMap((line) => wrapExact(line, ctx.width, gap));
}
/**
 * A16.4: the full prompt when `fits` says the live region can draw it whole, otherwise the
 * scrollback lines plus the compact prompt. S15 passes `fits` built from `region.fits(renderSelect(...))`.
 */
export function placePermissionPrompt(request, ctx, fits, options = {}) {
    const full = permissionPrompt(request, ctx, { ...options, layout: "full" });
    if (fits(full))
        return { prompt: full, scrollback: [] };
    return { prompt: permissionPrompt(request, ctx, { ...options, layout: "compact" }), scrollback: permissionScrollback(request, ctx) };
}
