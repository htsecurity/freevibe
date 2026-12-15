import { setTimeout as wait } from "node:timers/promises";
import { out } from "../lib/term.js";
import { getLang, tr } from "../lib/lang.js";
import { redactWith } from "../agent/fs/secret-set.js";
import { revealInvisible } from "../lib/sanitize.js";
import { advice, boundaryNote, validScope } from "../guardian/protocol.js";
const usage = "freevibe guardian [--scope src] [--freeze-tests] [--json] | freevibe guardian --diff [--json]";
function printIssue(item) {
    const name = item.path || tr({ es: "Cambio", en: "Change" });
    out.line("  " + name + (item.line ? ":" + item.line : "") + "  " + tr(advice[item.rule]));
    if (item.proof)
        out.line("    " + boundaryNote(item.proof, getLang()));
    const related = item.relatedTest;
    if (related)
        out.line("    " + tr({ es: "También cambió la prueba", en: "Matching test also changed" }) + "  " + related.path + ":" + related.line);
}
/** One bounded UTF-8 patch on stdin. No project open, Git invocation, agent or file writes. */
async function reviewInput(json) {
    const { checkPatch, MAX_PASTE } = await import("../guardian/patch.js");
    const invalid = (reason) => {
        if (json)
            out.line(JSON.stringify({ files: 0, added: 0, removed: 0, partial: true, gaps: [reason], issues: [] }));
        else
            out.error(tr({ es: "Usa git diff | freevibe guardian --diff con un parche de texto UTF-8 de hasta 240.000 caracteres.",
                en: "Use git diff | freevibe guardian --diff with a UTF-8 patch of up to 240,000 characters." }));
        return 2;
    };
    if (process.stdin.isTTY)
        return invalid("stdin");
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let patch = "";
    try {
        for await (const chunk of process.stdin) {
            patch += decoder.decode(chunk, { stream: true });
            if (patch.length > MAX_PASTE)
                return invalid("size");
        }
        patch += decoder.decode();
    }
    catch {
        return invalid("encoding");
    }
    const report = checkPatch(patch);
    if (!report.files && !report.partial)
        return invalid("format");
    const label = (path) => redactWith(revealInvisible(path), []);
    const issues = report.issues.map(it => ({ ...it, path: label(it.path),
        ...(it.relatedTest ? { relatedTest: { ...it.relatedTest, path: label(it.relatedTest.path) } } : {}) }));
    if (json)
        out.line(JSON.stringify({ ...report, issues }));
    else {
        out.line(tr({ es: "Archivos " + report.files + " · Avisos " + issues.length, en: "Files " + report.files + " · Alerts " + issues.length }));
        for (const item of issues)
            printIssue(item);
        if (report.partial)
            out.line(tr({ es: "Revisión parcial. Comprueba el formato y divide el parche si es necesario.",
                en: "Partial review. Check the format and split the patch if needed." }) + " (" + report.gaps.join(", ") + ")");
    }
    if (report.partial)
        return 2;
    return issues.length ? 1 : 0;
}
export const guardianCommand = {
    name: "guardian",
    aliases: ["guard", "guardián"],
    summary: { en: "Watch your agent's changes for regressions", es: "Vigila los cambios de tu agente y avisa de posibles fallos" },
    usage,
    async run({ args, flags }) {
        const scope = typeof flags.scope === "string" ? flags.scope : undefined;
        if (args.length || Object.keys(flags).some((key) => !["json", "plain", "lang", "diff", "scope", "freeze-tests"].includes(key))
            || (flags.diff !== undefined && (flags.diff !== true || flags.scope !== undefined || flags["freeze-tests"] !== undefined))
            || (flags.json !== undefined && flags.json !== true)
            || (flags.scope !== undefined && (!scope || !validScope(scope)))
            || (flags["freeze-tests"] !== undefined && flags["freeze-tests"] !== true)) {
            out.error(usage);
            return 2;
        }
        if (flags.diff)
            return reviewInput(flags.json === true);
        const { startGuardian, publicReport } = await import("../guardian/monitor.js");
        const controller = new AbortController();
        const stop = () => controller.abort();
        process.once("SIGINT", stop);
        process.once("SIGTERM", stop);
        try {
            const guard = await startGuardian(process.cwd(), { scope, freezeTests: flags["freeze-tests"] === true });
            if (!flags.json)
                out.line(tr({ es: "Guardián activo en esta carpeta. Deja que tu agente trabaje aquí. Ctrl+C para terminar.", en: "Guardian is watching this folder. Let your agent work here. Ctrl+C to stop." }));
            let previous = "";
            while (!controller.signal.aborted) {
                const report = publicReport(await guard.scan(), (text) => redactWith(text, []));
                const json = JSON.stringify(report);
                if (previous !== json) {
                    if (flags.json)
                        out.line(json);
                    else {
                        const n = report.total;
                        const count = report.findings.length;
                        out.line(tr({ es: "Archivos vigilados " + report.watched + " · Cambios " + n + " · Avisos " + count, en: "Files watched " + report.watched + " · Changed " + n + " · Alerts " + count }));
                        for (const item of report.findings)
                            printIssue(item);
                        if (report.partial)
                            out.line(tr({ es: "Revisión parcial. Se alcanzó un límite o hay archivos que no se han podido leer.", en: "Partial scan. Some files were inaccessible or a limit was reached." }));
                    }
                    previous = json;
                }
                await wait(2500, undefined, { signal: controller.signal }).catch(() => undefined);
            }
            return 0;
        }
        catch {
            out.error(tr({ es: "No puedo vigilar esta carpeta. Abre una carpeta de proyecto y comprueba los permisos.", en: "Cannot monitor this directory. Open a project folder and check permissions." }));
            return 1;
        }
        finally {
            process.off("SIGINT", stop);
            process.off("SIGTERM", stop);
        }
    },
};
