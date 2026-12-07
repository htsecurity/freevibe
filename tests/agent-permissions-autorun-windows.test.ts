/**
 * M5 on Windows (CI 2026-12-07: `cp x C:\Users\runneradmin/.profile` was known-local there), simulated on
 * every OS: the autorun-path check runs with path.win32, a Windows home and a Windows project root, and the
 * Full grammar's disk project runs with platform "win32". Fail closed: under Git Bash a writer's target
 * that is drive-qualified, rooted, UNC or home-relative and not inside the project is not known, so Full
 * asks; mixed separators (`C:\Users\x/.profile`) are normalized before the startup-file check.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { namesAutorunPath, touchesAutorunPath, type AutorunHost } from "../src/agent/permissions/autorun-paths.js";
import { acceptsFullGrammar } from "../src/agent/permissions/full-grammar.js";
import { diskGrammarProject } from "../src/agent/permissions/full-grammar-project.js";

const WINDOWS: AutorunHost = { api: path.win32, home: "C:\\Users\\runneradmin", platform: "win32" };
const ROOT = "C:\\work\\proj";

/** `cp x <target>`: cp writes its last operand. */
const cpTouches = (target: string): boolean => touchesAutorunPath("cp", ["cp", "x", target], [], ROOT, WINDOWS);

describe("a writer's target outside the project on Windows is not known (Full asks)", () => {
  it.each([
    ["C:Usersrunneradmin/.profile", "the CI word: bash removed the backslashes, leaving a drive-relative path"],
    ["C:\\Users\\runneradmin/.profile", "mixed separators, quoted"],
    ["C:\\Users\\runneradmin\\.bashrc", "backslashes only"],
    ["C:/Users/runneradmin/.profile", "forward slashes"],
    ["c:/USERS/RunnerAdmin/.PROFILE", "another case"],
    ["//srv/share/startup.cmd", "UNC with slashes"],
    ["\\\\srv\\share\\startup.cmd", "UNC with backslashes"],
    ["/c/Users/runneradmin/.profile", "Git Bash's drive mount"],
    ["/etc/profile.d/x.sh", "Git Bash's own root"],
    ["\\Users\\runneradmin\\.profile", "rooted on the current drive"],
    ["D:/elsewhere/notes.txt", "another drive"],
    ["~/.profile", "home-relative"],
    ["$USERPROFILE/.profile", "Git Bash's USERPROFILE"],
    ["${USERPROFILE}/.bashrc", "USERPROFILE in braces"],
    ["--target-directory=C:/Users/runneradmin", "an option's value"],
  ])("%s (%s)", (target) => {
    expect(cpTouches(target)).toBe(true);
  });

  it("checks redirect outputs whatever the command", () => {
    expect(touchesAutorunPath("echo", ["echo", "hi"], ["C:\\Users\\runneradmin/.bashrc"], ROOT, WINDOWS)).toBe(true);
    expect(touchesAutorunPath("echo", ["echo", "hi"], ["//srv/share/x"], ROOT, WINDOWS)).toBe(true);
  });

  it.each([
    "src/a.ts",
    "out\\b.txt",
    "C:\\work\\proj\\src\\a.ts",
    "C:/work/proj/dist/out.js",
    "c:/WORK/proj/src/a.ts",
  ])("a target inside the project stays known: %s", (target) => {
    expect(cpTouches(target)).toBe(false);
  });

  it("Git Bash's null device is no target outside the project (`npm test 2>/dev/null`)", () => {
    expect(touchesAutorunPath("npm", ["npm", "test"], ["/dev/null"], ROOT, WINDOWS)).toBe(false);
    expect(touchesAutorunPath("npm", ["npm", "test"], ["/dev/nullx"], ROOT, WINDOWS)).toBe(true);
  });

  it("a reader's operands stay unchecked, as on every platform (only its outputs and assignments count)", () => {
    expect(touchesAutorunPath("cat", ["cat", "C:/Users/runneradmin/notes.txt"], [], ROOT, WINDOWS)).toBe(false);
  });

  it("the POSIX rules are unchanged: an absolute path outside the project that is no autorun location stays known", () => {
    const posix: AutorunHost = { api: path.posix, home: "/home/u", platform: "linux" };
    expect(touchesAutorunPath("cp", ["cp", "x", "/tmp/out.txt"], [], "/work/proj", posix)).toBe(false);
    expect(touchesAutorunPath("cp", ["cp", "x", "/home/u/.profile"], [], "/work/proj", posix)).toBe(true);
    expect(namesAutorunPath("C:Users/x", "/work/proj", posix)).toBe(false);
  });
});

/**
 * Windows autostart locations (review W1): the Startup folder runs what is in it at sign-in, and
 * PowerShell runs its profile scripts (and autoloads Modules) when it starts. With the project at the home
 * folder or at Documents these are relative paths inside the project, so they must be matched by name.
 * Documents is often redirected (OneDrive\\Documents, another drive), reached through the `My Documents`
 * junction or localized (`Documentos`), so a PowerShell or WindowsPowerShell folder counts wherever it sits
 * and whatever is above it (review R2-2). macOS asks for the same shape: root /Users/u with
 * Library/LaunchAgents/x.plist.
 */
describe("Windows autostart locations are not known, even inside the project (Full asks)", () => {
  const HOME = WINDOWS.home;
  const writes = (root: string, target: string, name = "cp"): boolean =>
    touchesAutorunPath(name, name === "cp" ? ["cp", "src/a.ts", target] : [name, "-p", target], [], root, WINDOWS);

  it.each([
    [HOME, "AppData/Roaming/Microsoft/Windows/Start Menu/Programs/Startup/x.bat"],
    [HOME, "appdata/roaming/microsoft/windows/START MENU/programs/StartUp/x.cmd"],
    [HOME, "AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Startup\\x.lnk"],
    [HOME, "Documents/PowerShell/Microsoft.PowerShell_profile.ps1"],
    [HOME, "Documents/WindowsPowerShell/profile.ps1"],
    [HOME, "Documents/WindowsPowerShell/Modules/x/x.psm1"],
    [HOME, "Documents/PowerShell./profile.ps1"],
    [HOME, "OneDrive/Documents/PowerShell/Microsoft.PowerShell_profile.ps1"],
    [HOME, "OneDrive - Contoso/Documents/WindowsPowerShell/Modules/x/x.psm1"],
    [HOME, "AppData/Roaming/Microsoft/Windows/STARTM~1/Programs/Startup/x.bat"],
    [HOME, "Documents"],
    [HOME, "AppData"],
    [`${HOME}\\Documents`, "PowerShell/Microsoft.PowerShell_profile.ps1"],
    [`${HOME}\\Documents`, "WindowsPowerShell/profile.ps1"],
    [`${HOME}\\Documents`, "WindowsPowerShell/Microsoft.PowerShell_profile.ps1"],
    [`${HOME}\\OneDrive\\Documents`, "PowerShell/Microsoft.PowerShell_profile.ps1"],
    ["D:\\Docs", "PowerShell/Microsoft.PowerShell_profile.ps1"],
    [`${HOME}\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs`, "Startup/x.bat"],
    // Review R2-2: no `documents` segment right above the PowerShell folder.
    [HOME, "My Documents/PowerShell/Modules/x.psm1"],
    [HOME, "My Documents/WindowsPowerShell/Modules/x.psm1"],
    [HOME, "OneDrive/Documentos/WindowsPowerShell/Modules/x.psm1"],
    ["D:\\Docs", "PowerShell/Modules/x/x.psm1"],
    ["D:\\Docs\\PowerShell", "Modules/x/x.psm1"],
    [HOME, "My Documents"],
    // Folders above a redirected autostart folder, with the project above them (windows-plugin finding 2):
    // `cp -r payload Programs` can create Programs/Startup, and a OneDrive folder holds a redirected Documents.
    ["D:\\Profile\\Start Menu", "Programs"],
    ["D:\\", "OneDrive"],
    ["D:\\", "OneDrive - Contoso"],
    ["D:\\", "onedrive - contoso ltd"],
    // A localized Documents folder (OneDrive's backup creates one in the user's language) holds the
    // PowerShell profile folders, so writing the folder itself asks too.
    [`${HOME}\\OneDrive`, "Documentos"],
    [HOME, "Mis documentos"],
    [HOME, "Eigene Dateien"],
    ["D:\\", "Dokumente"],
    ["D:\\", "Documenti"],
    ["D:\\", "Documenten"],
    ["D:\\", "Dokumenty"],
  ])("root %s: cp src/a.ts %s", (root, target) => {
    expect(writes(root, target)).toBe(true);
  });

  it.each([
    [HOME, "Documents/PowerShell"],
    [HOME, "OneDrive/Documents/WindowsPowerShell"],
    [`${HOME}\\Documents`, "PowerShell"],
    ["D:\\Docs", "PowerShell/Modules/x"],
    [HOME, "My Documents/WindowsPowerShell/Modules/x"],
  ])("root %s: mkdir -p %s", (root, target) => {
    expect(writes(root, target, "mkdir")).toBe(true);
  });

  it.each([
    [HOME, "proj/src/b.ts"],
    [HOME, "Documents/notes.txt"],
    [`${HOME}\\Documents`, "proj/out.txt"],
    [ROOT, "src/powershell.ts"],
    [ROOT, "docs/start-menu.md"],
    [ROOT, "scripts/profile.ps1"],
    [ROOT, "src/programs.ts"],
    [ROOT, "docs/onedrive-sync.md"],
    ["D:\\", "OneDriveBackup/notes.txt"],
    [HOME, "Documentos/notas.txt"],
    [ROOT, "docs/documentos.md"],
    ["C:\\Users\\RUNNER~1\\AppData\\Local\\Temp\\proj", "src/b.ts"],
  ])("control, root %s: cp src/a.ts %s stays known", (root, target) => {
    expect(writes(root, target)).toBe(false);
  });

  it("the POSIX rules are unchanged: a Documents/PowerShell path under a Linux home stays known", () => {
    const posix: AutorunHost = { api: path.posix, home: "/home/u", platform: "linux" };
    expect(touchesAutorunPath("cp", ["cp", "x", "Documents/PowerShell/profile.ps1"], [], "/home/u", posix)).toBe(false);
  });
});

describe("the Full grammar's disk project on Windows refuses drive-qualified and stream names", () => {
  const made = realpathSync.native(mkdtempSync(path.join(tmpdir(), "fv-win-grammar-")));
  mkdirSync(path.join(made, "src"), { recursive: true });
  writeFileSync(path.join(made, "src", "a.ts"), "export {};\n");
  afterAll(() => rmSync(made, { recursive: true, force: true }));

  it.each(["C:Usersrunneradmin/.profile", "C:/Users/runneradmin/.profile", "src/a.ts:payload", "c:src/a.ts"])("%s has no project-relative realpath", (word) => {
    expect(diskGrammarProject(made, "win32").realRelative(word)).toBeUndefined();
  });

  // Full runs a command only when the grammar accepts it too (policy.ts fullRuns), so these ask in Full on
  // Windows whatever the classifier says. Before the win32 rule the backslash-free `C:` forms passed here.
  it.each([
    "cp src/a.ts C:\\Users\\runneradmin/.profile",
    "cp src/a.ts 'C:\\Users\\runneradmin/.profile'",
    "cp src/a.ts C:Usersrunneradmin/.profile",
    "cp src/a.ts C:/Users/runneradmin/.profile",
    "cp src/a.ts C:src/b.ts",
    "cp src/a.ts src/b.ts:payload",
  ])("Full's grammar does not accept %s", (command) => {
    expect(acceptsFullGrammar(command, diskGrammarProject(made, "win32"))).toBe(false);
  });

  it("the control `cp src/a.ts src/b.ts` is accepted by the grammar on win32", () => {
    expect(acceptsFullGrammar("cp src/a.ts src/b.ts", diskGrammarProject(made, "win32"))).toBe(true);
  });

  it("a plain relative path still resolves", () => {
    expect(diskGrammarProject(made, "win32").realRelative("src/a.ts")).toBe("src/a.ts");
    expect(diskGrammarProject(made, "win32").realRelative("src/new.ts")).toBe("src/new.ts");
  });

  // On NTFS `a:b.ts` names a stream, so this POSIX row only runs off Windows.
  it.skipIf(process.platform === "win32")("on POSIX a colon is an ordinary name character (unchanged)", () => {
    expect(diskGrammarProject(made, "linux").realRelative("src/a:b.ts")).toBe("src/a:b.ts");
  });
});
