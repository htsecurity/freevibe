/**
 * Shared words for cards and notices (web spec §1.2 copy.ts, §5.8). Static `Localized` templates: values
 * are filled with `fill()` by the card builders (cards.ts) for the web, and by the TUI views with their own
 * sanitizers (`uiFormat` + `safeLabel`/`revealInvisible`), so text from a model, a file or the network never
 * reaches the terminal through `ui()`. The TUI prints these same words. Pure.
 *
 * Sandbox failure texts live in copy-sandbox.ts, folder and yes/cancel confirm texts in copy-confirm.ts,
 * notice texts and `noticeText(notice)` in copy-notices.ts; all are re-exported here.
 */
import { fill } from "./card-spec.js";
export * from "./copy-confirm.js";
export * from "./copy-notices.js";
export * from "./copy-sandbox.js";
/* ───────────────────────── Shared option words ───────────────────────── */
export const COMMON_COPY = {
    yes: { en: "Yes", es: "Sí" },
    no: { en: "No", es: "No" },
    cancel: { en: "Cancel", es: "Cancelar" },
    quit: { en: "Quit", es: "Salir" },
    stop: { en: "Stop", es: "Parar" },
    yesOnce: { en: "Yes, this time only", es: "Sí, solo esta vez" },
    /** The separator between a title and its tag ("Ejecutar comando · PELIGROSO"). */
    titleSeparator: { en: " · ", es: " · " },
};
/* ───────────────────────── Permission cards (§5.2, §7.4) ───────────────────────── */
export const PERMISSION_COPY = {
    commandTitle: { en: "Run command", es: "Ejecutar comando" },
    dangerousTag: { en: "DANGEROUS", es: "PELIGROSO" },
    carefulTag: { en: "CAREFUL", es: "CUIDADO" },
    createFileTitle: { en: "Create file", es: "Crear archivo" },
    changeFileTitle: { en: "Change file", es: "Cambiar archivo" },
    invisibleTag: { en: "INVISIBLE CHARACTERS", es: "CARACTERES INVISIBLES" },
    commandInvisible: { en: "It has invisible, control or line-break characters, shown as ⟨U+…⟩.", es: "Tiene caracteres invisibles, de control o saltos de línea, mostrados como ⟨U+…⟩." },
    fileInvisible: { en: "It has invisible or control characters, shown as ⟨U+…⟩.", es: "Tiene caracteres invisibles o de control, mostrados como ⟨U+…⟩." },
    runsProjectCode: { en: "Runs project code, which the model can change.", es: "Ejecuta código del proyecto, que el modelo puede cambiar." },
    noSessionGrant: { en: "This command can't be allowed for the whole session.", es: "Esta orden no se puede permitir para toda la sesión." },
    firstCommand: {
        en: "An approved command runs with your permissions and can read or change anything you can. freevibe does not sandbox commands.",
        es: "Un comando aprobado se ejecuta con tus permisos y puede leer o cambiar cualquier cosa a la que tú tengas acceso. freevibe no aísla los comandos.",
    },
    createQuestion: { en: "Create this file?", es: "¿Crear este archivo?" },
    changeQuestion: { en: "Apply this change?", es: "¿Aplicar este cambio?" },
    noRecommended: { en: "No (recommended)", es: "No (recomendado)" },
    denyTell: { en: "No, and tell it what to do differently", es: "No, y explicarle qué hacer distinto" },
    notePrompt: { en: "What should the AI do instead?", es: "¿Qué debería hacer la IA en su lugar?" },
    /** The web and the TUI's compact card name the exact command in words (it is shown right above). */
    commandSession: { en: "Yes, and don't ask again for this exact command this session", es: "Sí, y no volver a preguntar por este comando exacto en esta sesión" },
    /** The TUI's full card quotes the command: `{c}` is the quoted command. */
    commandSessionQuoted: { en: "Yes, and don't ask again for {c} this session", es: "Sí, y no volver a preguntar por {c} en esta sesión" },
    commandSessionLead: { en: "Yes, and don't ask again this session for:", es: "Sí, y no volver a preguntar en esta sesión por:" },
    fileSession: { en: "Yes, and don't ask again about file changes this session", es: "Sí, y no volver a preguntar por cambios de archivos en esta sesión" },
    showDiff: { en: "See the whole change", es: "Ver el cambio completo" },
    quoted: { en: "“{t}”", es: "«{t}»" },
    why: { en: "The model says: “{w}”", es: "El modelo dice: «{w}»" },
    askedBy: { en: "asked by: {o}", es: "lo pide: {o}" },
    requestedModel: { en: "(requested)", es: "(pedido)" },
};
/** web_fetch to a host outside the docs allowlist and the session's approved hosts (integrate slice D). */
export const WEB_COPY = {
    title: { en: "Open this web address?", es: "¿Abrir esta dirección web?" },
    risk: {
        en: "The address itself can carry data from the project out of this computer, to whoever runs that site. Allow it only if you trust it.",
        es: "La propia dirección puede llevar datos del proyecto fuera de tu ordenador, a quien gestione esa web. Permítelo solo si confías en ella.",
    },
    site: { en: "site: {h}", es: "web: {h}" },
    redirect: { en: "A page sent it here: {f}", es: "Una página la ha redirigido aquí: {f}" },
    /** `{h}` is the host only: allow-session approves that host, never the whole address. */
    session: { en: "Yes for {h} this session", es: "Sí para {h} durante esta sesión" },
    longAddress: { en: "long address: review it above", es: "dirección larga: revísala arriba" },
    /** F8 `card.fetchHost.idn`: `{u}` is the Unicode form of the punycode host. */
    idn: {
        en: "This address uses letters from other alphabets ({u}); it may imitate another site. It can only be allowed once.",
        es: "Esta dirección usa letras de otros alfabetos ({u}); puede imitar a otra web. Solo se puede permitir una vez.",
    },
    scrollbackTitle: { en: "Web address to approve (in full):", es: "Dirección web que se pide abrir (completa):" },
};
/** The dirty card (§0.2-1, D16): Auto on the host after the AI wrote something. */
export const AFTER_CHANGES_COPY = {
    title: { en: "Run the code the AI just wrote?", es: "¿Ejecutar el código que acaba de escribir la IA?" },
    body: {
        en: "This test or build runs the code the AI wrote in this session, on this computer, with your account's access. Review the changes first, or use /sandbox to run it isolated.",
        es: "Este test o build ejecuta el código que la IA ha escrito en esta sesión, en este ordenador y con el acceso de tu cuenta. Revisa antes los cambios, o usa /sandbox para ejecutarlo aislado.",
    },
    acceptRisk: { en: "Yes for this session, I understand the risk", es: "Sí durante esta sesión, entiendo el riesgo" },
    /** F4: another agent works on a related root (S3 fills `{client}`). */
    otherAgent: {
        en: "Another freevibe agent ({client}) is working in this folder right now: what you run may include code it just wrote.",
        es: "Otro agente de freevibe ({client}) está trabajando ahora en esta carpeta: lo que ejecutes puede incluir código que acaba de escribir.",
    },
    /** F4, when the other agent's client is not known yet. */
    otherAgentUnnamed: {
        en: "Another freevibe agent is working in this folder right now: what you run may include code it just wrote.",
        es: "Otro agente de freevibe está trabajando ahora en esta carpeta: lo que ejecutes puede incluir código que acaba de escribir.",
    },
};
/* ───────────────────────── Loop questions (§6.4) and the quota card (§7.6) ───────────────────────── */
export const QUESTION_COPY = {
    repeatingTitle: { en: "The model keeps repeating itself ({n} times)", es: "El modelo repite lo mismo ({n} veces)" },
    repeatingBody: { en: "Same call: {t}", es: "Misma llamada: {t}" },
    continue: { en: "Continue", es: "Seguir" },
    tell: { en: "Tell it something", es: "Decirle algo" },
    markupLeakTitle: { en: "The model wrote tool calls as text", es: "El modelo escribió llamadas a herramientas como texto" },
    markupLeakBody: { en: "{o}: they were not run.", es: "{o}: no se han ejecutado." },
    retryOtherModel: { en: "Retry with another model", es: "Reintentar con otro modelo" },
    spendTitle: { en: "This session has spent ~{s}", es: "Esta sesión lleva ~{s} gastados" },
    spendEvery: { en: "freevibe pauses every {e} spent so you decide whether to go on.", es: "freevibe se para cada {e} gastados para que decidas si sigue." },
    spendCap: { en: "Set a cap with /maxcost to stop asking.", es: "Pon un tope con /presupuesto para que no vuelva a preguntar." },
};
export const QUOTA_COPY = {
    title: { en: "Free AI available right now ran out for {m}", es: "Se acabó la IA gratis disponible ahora mismo para {m}" },
    waitProvider: { en: "Free use comes back at {t} (the provider said so).", es: "La IA gratis vuelve a las {t} (lo dice el proveedor)." },
    waitFreevibe: { en: "freevibe retries at {t} (the provider doesn't publish when it resets).", es: "freevibe reintenta a las {t} (el proveedor no publica cuándo se reinicia)." },
    saved: { en: "Your task is saved: nothing is lost.", es: "Tu tarea está guardada: no se pierde nada." },
    ownCounts: { en: "* counts only what goes through freevibe.", es: "* solo cuenta lo que pasa por freevibe." },
    waitOption: { en: "Wait until {t} and continue on its own", es: "Esperar hasta las {t} y seguir solo" },
    addKeyNamed: { en: "Add another free AI now ({n}, about 2 min)", es: "Añadir otra IA gratis ahora ({n}, unos 2 min)" },
    addKey: { en: "Add another free AI now (about 2 min)", es: "Añadir otra IA gratis ahora (unos 2 min)" },
    or: { en: " or ", es: " o " },
    useLocal: { en: "Continue with your local model (Ollama · {m})", es: "Seguir con tu modelo local (Ollama · {m})" },
    stopHere: { en: "Stop here", es: "Parar aquí" },
};
/**
 * One model for everything (spec 2026-12-11): its card when it fails after its retries (`question/model-failed`),
 * the single-model quota and markup-leak cards' "another model", the line a kept local pick prints, and
 * the `-p` line. `{m}` the model's ref, `{local}` the local model's own name.
 */
export const MODEL_FAILED_COPY = {
    title: { en: "{m} is not answering", es: "{m} no responde" },
    busy: { en: "It is busy right now.", es: "Ahora mismo está ocupado." },
    failed: { en: "It failed to answer.", es: "Falló al contestar." },
    slow: { en: "It took too long to answer.", es: "Tardó demasiado en contestar." },
    empty: { en: "It answered with nothing.", es: "Contestó vacío." },
    retry: { en: "Retry with {m}", es: "Reintentar con {m}" },
    pickModel: { en: "Pick another model…", es: "Elegir otro modelo…" },
    useLocal: { en: "Use {local} (on your computer)", es: "Usar {local} (en tu ordenador)" },
    stop: QUOTA_COPY.stopHere,
    kept: { en: "It stays as this project's model; switch back with /model", es: "Se queda como modelo de este proyecto; vuelve con /modelo" },
    headless: {
        en: "{m} is not answering. Try another with --model <provider/model> or pick one with /model in the app.",
        es: "{m} no responde. Prueba otro con --model <proveedor/modelo> o elige uno con /modelo en la app.",
    },
};
/** `-p` with one model for everything, when it failed: the model and how to change it (stderr and --json). */
export function headlessModelFailedMessage(model) {
    return fill(MODEL_FAILED_COPY.headless, { m: model });
}
/* ───────────────────────── Modes (§0.2-1) ───────────────────────── */
/** The Auto line of the mode picker and /ayuda (views/help.ts re-exports it). */
export const AUTO_MODE_DETAIL = {
    en: "Edit files and run the project's tests and builds (npm test, pytest, make…); outside the sandbox, once the AI has written something they ask first; every other command asks",
    es: "Edita archivos y ejecuta los tests y builds del proyecto (npm test, pytest, make…); fuera del sandbox, si la IA ha escrito algo, preguntan antes; el resto de comandos pregunta",
};
/** The one line shown every time Auto is turned on outside the sandbox (`notice {kind:"auto-host"}`). */
export const AUTO_HOST_NOTICE = {
    en: "Auto outside the sandbox: tests and builds run unasked only while the AI has written nothing since you last let them run; otherwise they ask, because they would run its code on this computer with your account. To run them isolated: /sandbox.",
    es: "Auto fuera del sandbox: los tests y builds se ejecutan sin preguntar solo si la IA no ha escrito nada desde la última vez que los dejaste ejecutar; si no, preguntan, porque ejecutarían su código en este ordenador con tu cuenta. Para ejecutarlos aislados: /sandbox.",
};
/**
 * A gateway restart that failed (S3-R3-02; a saved key, /local, /ajustes, the §1.7 fan-out): `{r}` the
 * redacted reason. The session stays open on the gateway it had; the status frame sent with it shows it.
 */
export const RESTART_FAILED_COPY = {
    en: "Could not restart the gateway: {r}. Try again or restart freevibe.",
    es: "No se pudo reiniciar el gateway: {r}. Vuelve a intentarlo o reinicia freevibe.",
};
/** `notice {kind:"grants-cleared"}` (P44): Manual cleared the session's command grants. */
export const GRANTS_CLEARED_NOTICE = {
    en: "Session command grants cleared: every command asks again.",
    es: "Permisos de comandos de la sesión borrados: cada comando vuelve a preguntar.",
};
/**
 * A confirmed consent whose apply failed (S3-R2-04): `{m}` the model, `{r}` the redacted reason. It does not
 * say whether the switch happened (the session may have switched before the config write failed); the
 * status frame sent with it shows what is in effect.
 */
export const CONSENT_APPLY_FAILED_COPY = {
    model: {
        en: "Could not switch to {m}: {r}. The status bar shows the model in use.",
        es: "No se pudo cambiar a {m}: {r}. La barra de estado muestra el modelo en uso.",
    },
    fullMode: {
        en: "Could not turn on full permissions: {r}. The status bar shows the mode in use.",
        es: "No se pudieron activar los permisos completos: {r}. La barra de estado muestra el modo en uso.",
    },
    acceptAll: {
        en: "Could not turn on Accept all: {r}. The status bar shows the mode in use.",
        es: "No se pudo activar Aceptar todo: {r}. La barra de estado muestra el modo en uso.",
    },
    plan: {
        en: "Could not apply the plan: {r}. Settings › Models shows the roles in use.",
        es: "No se pudo aplicar el plan: {r}. Ajustes › Modelos muestra los roles en uso.",
    },
};
/** S7-R3-03: a web plan apply cancelled or refused because a task runs; the plan is kept to apply again. */
export const PLAN_NOT_APPLIED_COPY = {
    en: "The plan was not applied: a task is running. Apply it again when it ends.",
    es: "El plan no se aplicó: hay una tarea en marcha. Vuelve a aplicarlo cuando termine.",
};
/** `consent/full-mode`: Full on the host runs commands with the user's own access. */
export const FULL_MODE_COPY = {
    title: { en: "Enable full permissions for this session?", es: "¿Activar permisos completos durante esta sesión?" },
    body: [
        {
            en: "Without asking, the agent reads files, runs any project script (npm run …, make …), deploy or publish too if they exist, and changes files inside the project. git and everything else still ask. In PowerShell, every command asks; with a shell other than bash or /bin/sh in /settings (zsh, fish…), everything asks except look-ups such as ls or pwd, which no mode asks about.",
            es: "Sin preguntar, el agente lee archivos, ejecuta cualquier script del proyecto (npm run …, make …), también deploy o publish si existen, y cambia archivos dentro del proyecto. git y todo lo demás siguen preguntando. En PowerShell, pregunta cualquier comando; con un shell que no sea bash ni /bin/sh en /ajustes (zsh, fish…), pregunta todo salvo consultas como ls o pwd, que no preguntan en ningún modo.",
        },
        {
            en: "On your computer, Full permissions mode lets the AI write code and run it through the project's scripts, with your account's access. To really isolate it, use the sandbox (/sandbox).",
            es: "En tu ordenador, el modo Permisos completos deja que la IA escriba código y lo ejecute con los scripts del proyecto, con el acceso de tu cuenta. Para aislarlo de verdad, usa el sandbox (/sandbox).",
        },
        { en: "Switch back at any time with /mode manual or Shift+Tab.", es: "Vuelve al modo manual cuando quieras con /modo manual o Shift+Tab." },
    ],
};
/**
 * `consent/accept-all` (spec 2026-12-11): Accept all on the host runs every command but the red ones
 * unasked, with the user's own access. Danger tone, Cancel preselected, asked every time (from Full too).
 */
export const ACCEPT_ALL_COPY = {
    title: { en: "Accept everything without asking for this session?", es: "¿Aceptar todo sin preguntar durante esta sesión?" },
    body: [
        {
            en: "Without asking, the agent runs any command on this computer (installs, network, git commit, scripts, also outside the project folder), reads any public web page and changes files inside the project.",
            es: "Sin preguntar, el agente ejecuta cualquier comando en este ordenador (instalar, red, git commit, scripts, también fuera de la carpeta del proyecto), lee cualquier web pública y cambia archivos dentro del proyecto.",
        },
        {
            en: "Still asks: commands freevibe marks in red, such as rm -rf, git push, publish, sudo, downloading and running code, protected files (.env, keys, ~/.ssh, ~/.freevibe) and wildcards, and commands whose text freevibe cannot read (text fed to a shell such as echo … | bash, or a computed command name or computed argument such as rm $FLAGS, $HOME/x or $(…), except for tools that only take files such as cp or ls). In PowerShell, or with a shell other than bash or /bin/sh in /settings (zsh, fish…), everything asks except look-ups such as ls or pwd. Never: the AI's file tools cannot reach files outside the project or secrets, and paid models still ask.",
            es: "Sigue preguntando: los comandos que freevibe marca en rojo, como rm -rf, git push, publicar, sudo, descargar y ejecutar código, archivos protegidos (.env, claves, ~/.ssh, ~/.freevibe) y comodines, y los comandos cuyo texto freevibe no puede leer (texto pasado a una shell como echo … | bash, o un nombre de comando o un argumento calculado como rm $FLAGS, $HOME/x o $(…), salvo en herramientas que solo reciben archivos como cp o ls). En PowerShell, o con un shell que no sea bash ni /bin/sh en /ajustes (zsh, fish…), pregunta todo salvo consultas como ls o pwd. Nunca: las herramientas de archivos de la IA no llegan a archivos fuera del proyecto ni a secretos, y los modelos de pago siguen preguntando.",
        },
        {
            en: "This is not a security barrier: a script the AI writes and runs, a git alias it sets up, or a download it runs in a later step can do anything your account can. To really isolate it, use the sandbox (/sandbox).",
            es: "Esto no es una barrera de seguridad: un script que la IA escriba y ejecute, un alias de git que configure o una descarga que ejecute en otro paso pueden hacer cualquier cosa que pueda tu cuenta. Para aislarlo de verdad, usa el sandbox (/sandbox).",
        },
        { en: "Switch back at any time with Shift+Tab or /mode manual.", es: "Vuelve cuando quieras con Shift+Tab o /modo manual." },
    ],
};
/** Accept all asked for in a sandbox session (spec 2026-12-11): it is for the host only. */
export const ACCEPT_ALL_SANDBOX_REFUSAL = {
    en: "Accept all is only for your computer. In the sandbox, an auto-grade sandbox already runs everything unasked; a supervised one asks before commands because its VM may see your home folder.",
    es: "Aceptar todo es solo para tu ordenador. En el sandbox, si es de grado auto ya se ejecuta todo sin preguntar; si es supervisado, los comandos preguntan porque su VM puede ver tu carpeta personal.",
};
/* ───────────────────────── Paid model consent (§8.4) ───────────────────────── */
export const PAID_COPY = {
    title: { en: "Use {m} with paid credit?", es: "¿Usar {m} con saldo de pago?" },
    price: { en: "{in} / {out} per 1M tokens (input / output) · {p}. Rates may change.", es: "{in} / {out} por 1 M de tokens (entrada / salida) · {p}. La tarifa puede variar." },
    needsConnect: { en: "Needs an OpenRouter key with credit. Saved for this project.", es: "Necesita una clave de OpenRouter con saldo. La elección se guarda para este proyecto." },
    connectAndActivate: { en: "Connect OpenRouter and activate", es: "Conectar OpenRouter y activar" },
    activate: { en: "Activate paid model", es: "Activar modelo de pago" },
    pricingPage: { en: "Open the pricing page", es: "Abrir página de tarifas" },
    unknownTitle: { en: "Use {m}? Its price is unknown", es: "¿Usar {m}? No sé su precio" },
    unknownBody: {
        en: "It is not in the live list, so its rate cannot be shown. It may be charged to your {p} credit.",
        es: "No está en la lista en vivo, así que no puedo mostrar su tarifa. Puede cobrarse de tu saldo en {p}.",
    },
    activateAnyway: { en: "Activate anyway", es: "Activar igualmente" },
};
/* ───────────────────────── Type-ahead queue (§5.8 queued.*) ───────────────────────── */
export const QUEUE_COPY = {
    /** queued.held: after an unfinished turn the queued messages wait in the input box. */
    held: {
        en: "Queued messages were not sent: they are back in the input box to edit, send or delete.",
        es: "Los mensajes en cola no se han enviado: están en el cuadro de texto para editarlos, enviarlos o borrarlos.",
    },
    /** queued.shellHeld (F15): a queued host `!` typed before the AI changed files. */
    shellHeld: {
        en: "This command was typed before the AI changed files; it did not run. Check it and send it again.",
        es: "Este comando se escribió antes de que la IA cambiara archivos; no se ha ejecutado. Revísalo y vuelve a enviarlo.",
    },
};
