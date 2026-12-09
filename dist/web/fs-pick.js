/**
 * "Elegir carpeta…" (web spec §6.1): the system's folder dialog, from a fixed script with no user input
 * in it (macOS `osascript`, Windows `FolderBrowserDialog`, Linux `zenity` then `kdialog`). One dialog at a
 * time: a second request while one is open waits for the same answer. It returns the path, `cancelled`
 * or `unavailable` (no dialog program; the page then offers Explorar).
 */
import { execFile } from "node:child_process";
/** The dialog waits for a person; after this long it is treated as cancelled. */
export const PICK_TIMEOUT_MS = 10 * 60 * 1_000;
const PROMPT = { es: "Elige la carpeta del proyecto", en: "Choose the project folder" };
function commandsFor(platform, lang) {
    const prompt = PROMPT[lang];
    if (platform === "darwin")
        return [{ file: "osascript", args: ["-e", `POSIX path of (choose folder with prompt "${prompt}")`] }];
    if (platform === "win32") {
        const script = `Add-Type -AssemblyName System.Windows.Forms; $d = New-Object System.Windows.Forms.FolderBrowserDialog; $d.Description = '${prompt}'; if ($d.ShowDialog() -eq 'OK') { $d.SelectedPath } else { exit 1 }`;
        return [{ file: "powershell.exe", args: ["-NoProfile", "-STA", "-Command", script] }];
    }
    return [
        { file: "zenity", args: ["--file-selection", "--directory", `--title=${prompt}`] },
        { file: "kdialog", args: ["--getexistingdirectory", "~", "--title", prompt] },
    ];
}
const runCommand = (command) => new Promise((resolve) => {
    execFile(command.file, [...command.args], { timeout: PICK_TIMEOUT_MS, windowsHide: false }, (error, stdout) => {
        if (error !== null && error.code === "ENOENT")
            resolve({ missing: true });
        else
            resolve({ code: error === null ? 0 : typeof error.code === "number" ? error.code : 1, stdout: String(stdout) });
    });
});
export function createFolderPicker(options = {}) {
    const platform = options.platform ?? process.platform;
    const run = options.run ?? runCommand;
    let open;
    const ask = async (lang) => {
        for (const command of commandsFor(platform, lang)) {
            const result = await run(command);
            if ("missing" in result)
                continue;
            const picked = result.stdout.trim().replace(/[\\/]+$/u, "");
            return result.code === 0 && picked !== "" ? { path: picked } : { cancelled: true };
        }
        return { unavailable: true };
    };
    return {
        pick(lang) {
            open ??= ask(lang).finally(() => { open = undefined; });
            return open;
        },
    };
}
