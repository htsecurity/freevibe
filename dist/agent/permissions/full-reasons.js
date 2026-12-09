export const FULL_REASONS = {
    codeOnInput: {
        es: "le pasa código a un intérprete por la entrada (tubería, heredoc o archivo): ese código no se ve aquí",
        en: "feeds code to an interpreter on its input (pipe, heredoc or file): that code isn't shown here",
    },
    codeInArgument: { es: "ejecuta código escrito dentro de un argumento (-c, -e, eval, system()…)", en: "runs code written inside an argument (-c, -e, eval, system()…)" },
    nestedCommand: { es: "ejecuta otra orden escrita dentro de esta (sh -c, find -exec, un alias de git)", en: "runs another command written inside this one (sh -c, find -exec, a git alias)" },
    gitConfig: { es: "cambia la configuración de git en la propia orden (-c), que puede ejecutar programas", en: "changes git's configuration in the command itself (-c), which can run programs" },
    environment: { es: "sus variables de entorno cambian lo que se ejecuta (configuración de git, PATH…)", en: "its environment variables change what runs (git config, PATH…)" },
    computed: { es: "parte de la orden se calcula al ejecutarse ($…, comodines o un nombre variable)", en: "part of the command is computed when it runs ($…, wildcards or a variable name)" },
    unknown: {
        es: "en Permisos completos solo se ejecutan solas las órdenes que freevibe sabe que son locales, y esta no la conoce",
        en: "in Full permissions only commands freevibe knows are local run by themselves, and it doesn't know this one",
    },
    outside: { es: "una ruta o un valor de opción sale del proyecto (absoluto, ~ o ..)", en: "a path or option value leaves the project (absolute, ~ or ..)" },
    unreadable: { es: "en Permisos completos freevibe no puede leer con seguridad toda esta línea de órdenes", en: "in Full permissions freevibe can't safely read this whole command line" },
};
/**
 * The Full reason lines for one command. None when Full runs it, or when the card already says why
 * (network and red commands carry their own reasons, invisible characters their own line).
 */
export function fullModeReasons(facts) {
    if (facts.level === "auto")
        return [];
    if (facts.runsHiddenCommand)
        return facts.hiddenReasons;
    if (facts.network || facts.level === "red" || facts.invisible)
        return [];
    if (!facts.known)
        return [facts.leavesProject ? FULL_REASONS.outside : FULL_REASONS.unknown];
    return facts.grammar ? [] : [FULL_REASONS.unreadable];
}
