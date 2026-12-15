import { getLang, tr } from "../lib/lang.js";
import { out } from "../lib/term.js";
/** Reading or sharing a challenge is offline. Only an explicit Arena invocation runs models. */
export const challengeCommand = {
    name: "challenge",
    aliases: ["reto"],
    summary: { en: "Get a daily Arena challenge or replay a code offline", es: "Consulta el reto diario de Arena o recupera uno por su código, sin conexión" },
    get usage() { return tr({ es: "freevibe reto [FV-001] [--json | --text]", en: "freevibe challenge [FV-001] [--json | --text]" }); },
    async run({ args, flags }) {
        const { challengeByCode, dailyChallenge } = await import("../arena/challenges.js");
        const selection = args[0] === undefined ? dailyChallenge(Date.now(), getLang()) : challengeByCode(args[0], getLang());
        if (!selection || args.length > 1 || (flags.json && flags.text) || Object.keys(flags).some((key) => !["lang", "text", "json", "plain"].includes(key))) {
            out.error(tr({ es: "Usa un código de FV-001 a FV-120. ", en: "Use a code from FV-001 to FV-120. " }) + challengeCommand.usage);
            return 2;
        }
        if (flags.json)
            out.line(JSON.stringify(selection));
        else if (flags.text)
            out.line(selection.task);
        else {
            out.line(`freevibe Arena  /  ${selection.code}  /  ${selection.title}\n\n${selection.task}\n`);
            out.line(tr({ es: "Entra en Arena desde freevibe web o compite desde una carpeta vacía con", en: "Open Arena in freevibe web or race from an empty folder with" }));
            out.line(`freevibe arena ${getLang() === "es" ? "--reto" : "--challenge"} ${selection.code}`);
        }
        return 0;
    },
};
