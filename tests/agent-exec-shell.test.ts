import { describe, expect, it } from "vitest";
import {
  POWERSHELL_PREFIX,
  classifierShellFor,
  encodePowerShellCommand,
  grammarShell,
  resolveShell,
  shellInvocation,
  type ShellProbe,
} from "../src/agent/exec/shell.js";

function probe(platform: NodeJS.Platform, files: readonly string[], env: Record<string, string> = {}, override?: string): ShellProbe {
  const present = new Set(files.map((file) => file.toLowerCase()));
  return { platform, env, isFile: (p) => present.has(p.toLowerCase()), override };
}

describe("POSIX shell (§5.4)", () => {
  it("prefers /bin/bash", () => {
    expect(resolveShell(probe("darwin", ["/bin/bash", "/bin/sh"]))).toMatchObject({ kind: "bash", path: "/bin/bash", label: "bash" });
  });

  it("falls back to /bin/sh", () => {
    expect(resolveShell(probe("linux", ["/bin/sh"]))).toMatchObject({ kind: "sh", path: "/bin/sh" });
  });

  it("an existing absolute override wins; a missing one is ignored", () => {
    expect(resolveShell(probe("linux", ["/bin/bash", "/usr/bin/zsh"], {}, "/usr/bin/zsh")).path).toBe("/usr/bin/zsh");
    expect(resolveShell(probe("linux", ["/bin/bash"], {}, "/nope/zsh")).path).toBe("/bin/bash");
    expect(resolveShell(probe("linux", ["/bin/bash", "zsh"], {}, "zsh")).path).toBe("/bin/bash");
  });

  it("runs [shell, -c, command] with no extra environment", () => {
    const shell = resolveShell(probe("linux", ["/bin/bash"]));
    expect(shellInvocation(shell, "echo hi")).toEqual({ file: "/bin/bash", args: ["-c", "echo hi"], env: {} });
  });

  it("classifies with bash rules", () => {
    expect(classifierShellFor(resolveShell(probe("linux", ["/bin/sh"])).kind)).toBe("bash");
  });
});

describe("Full's closed grammar models bash only (review C-BYP-1)", () => {
  it("bash, Git Bash and /bin/sh are read like bash", () => {
    expect(grammarShell(resolveShell(probe("linux", ["/bin/bash"])))).toBe(true);
    expect(grammarShell(resolveShell(probe("linux", ["/bin/sh"])))).toBe(true);
    expect(grammarShell(resolveShell(probe("darwin", ["/bin/sh", "/opt/homebrew/bin/bash"], {}, "/opt/homebrew/bin/bash")))).toBe(true);
    expect(grammarShell(resolveShell(probe("linux", ["/bin/bash", "/bin/sh"], {}, "/bin/sh")))).toBe(true);
    expect(grammarShell({ kind: "git-bash", path: "C:\\Program Files\\Git\\bin\\bash.exe" })).toBe(true);
  });

  it.each(["/bin/zsh", "/usr/bin/zsh", "/usr/local/bin/fish", "/opt/homebrew/bin/nu", "/usr/local/bin/mypwsh", "/bin/ksh", "/usr/bin/sh"])(
    "an override to %s is not (zsh expands a leading =, the others are not bash)",
    (file) => {
      expect(grammarShell(resolveShell(probe("darwin", ["/bin/bash", file], {}, file)))).toBe(false);
    },
  );

  it("PowerShell and an sh-kind shell with no path are not", () => {
    expect(grammarShell({ kind: "pwsh" })).toBe(false);
    expect(grammarShell({ kind: "powershell" })).toBe(false);
    expect(grammarShell({ kind: "sh" })).toBe(false);
  });
});

describe("Windows shell order (§5.5), resolved with path.win32 rules", () => {
  const ENV = {
    ProgramFiles: "C:\\Program Files",
    LocalAppData: "C:\\Users\\ana\\AppData\\Local",
    SystemRoot: "C:\\Windows",
    Path: "C:\\Windows\\System32;C:\\Tools\\Git\\cmd;C:\\Program Files\\PowerShell\\7",
  };
  const GIT_BASH = "C:\\Program Files\\Git\\bin\\bash.exe";
  const LOCAL_GIT_BASH = "C:\\Users\\ana\\AppData\\Local\\Programs\\Git\\bin\\bash.exe";
  const PATH_GIT = "C:\\Tools\\Git\\cmd\\git.exe";
  const PATH_GIT_BASH = "C:\\Tools\\Git\\bin\\bash.exe";
  const PWSH = "C:\\Program Files\\PowerShell\\7\\pwsh.exe";
  const POWERSHELL = "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe";

  it("1. the override", () => {
    expect(resolveShell(probe("win32", [GIT_BASH, PWSH], ENV, PWSH))).toMatchObject({ kind: "pwsh", path: PWSH });
  });

  it("2. Git Bash in Program Files, then in LocalAppData", () => {
    expect(resolveShell(probe("win32", [GIT_BASH, LOCAL_GIT_BASH, PWSH], ENV))).toMatchObject({ kind: "git-bash", path: GIT_BASH, label: "Git Bash" });
    expect(resolveShell(probe("win32", [LOCAL_GIT_BASH, PWSH], ENV)).path).toBe(LOCAL_GIT_BASH);
  });

  it("3. the bash.exe that belongs to git.exe on PATH (environment names are case-insensitive)", () => {
    const env = { ...ENV, Path: undefined, PATH: ENV.Path } as unknown as Record<string, string>;
    expect(resolveShell(probe("win32", [PATH_GIT, PATH_GIT_BASH, PWSH], env)).path).toBe(PATH_GIT_BASH);
  });

  it("3. never System32\\bash.exe or the WindowsApps launcher", () => {
    const env = { ...ENV, Path: "C:\\Windows\\System32;C:\\Users\\ana\\AppData\\Local\\Microsoft\\WindowsApps" };
    const files = [
      "C:\\Windows\\System32\\bash.exe",
      "C:\\Windows\\System32\\git.exe",
      "C:\\Users\\ana\\AppData\\Local\\Microsoft\\WindowsApps\\bash.exe",
      "C:\\Users\\ana\\AppData\\Local\\Microsoft\\WindowsApps\\git.exe",
      "C:\\Users\\ana\\AppData\\Local\\Microsoft\\bin\\bash.exe",
      POWERSHELL,
    ];
    expect(resolveShell(probe("win32", files, env))).toMatchObject({ kind: "powershell", path: POWERSHELL });
  });

  it("4. pwsh.exe on PATH when Git Bash is absent", () => {
    expect(resolveShell(probe("win32", [PWSH, POWERSHELL], ENV))).toMatchObject({ kind: "pwsh", label: "PowerShell 7" });
  });

  it("5. Windows PowerShell last", () => {
    expect(resolveShell(probe("win32", [POWERSHELL], ENV))).toMatchObject({ kind: "powershell", label: "Windows PowerShell 5.1" });
    expect(resolveShell(probe("win32", [], ENV)).kind).toBe("powershell");
  });

  it("Git Bash gets the command through FREEVIBE_CMD, never as an argument", () => {
    const shell = resolveShell(probe("win32", [GIT_BASH], ENV));
    const command = "echo 'ñandú' && ls";
    expect(shellInvocation(shell, command)).toEqual({ file: GIT_BASH, args: ["-c", 'eval "$FREEVIBE_CMD"'], env: { FREEVIBE_CMD: command } });
    expect(classifierShellFor(shell.kind)).toBe("bash");
  });

  it("PowerShell gets -NoProfile -NonInteractive -EncodedCommand, UTF-16LE with the UTF-8 prefix; the policy is never bypassed", () => {
    const shell = resolveShell(probe("win32", [PWSH], ENV));
    const invocation = shellInvocation(shell, "Write-Output 'ñandú'");
    expect(invocation.args.slice(0, 3)).toEqual(["-NoProfile", "-NonInteractive", "-EncodedCommand"]);
    expect(invocation.args.join(" ")).not.toMatch(/ExecutionPolicy|Bypass/i);
    const decoded = Buffer.from(invocation.args[3] ?? "", "base64").toString("utf16le");
    expect(decoded).toBe(`${POWERSHELL_PREFIX}Write-Output 'ñandú'`);
    expect(encodePowerShellCommand("x")).toBe(Buffer.from(`${POWERSHELL_PREFIX}x`, "utf16le").toString("base64"));
    expect(classifierShellFor(shell.kind)).toBe("powershell");
  });

  it("PowerShell's progress stream is off before the command runs, so no #< CLIXML progress record reaches the output (Windows CI)", () => {
    const shell = resolveShell(probe("win32", [PWSH], ENV));
    const decoded = Buffer.from(shellInvocation(shell, "Write-Output 'x'").args[3] ?? "", "base64").toString("utf16le");
    expect(decoded.startsWith("$ProgressPreference='SilentlyContinue'; ")).toBe(true);
    expect(decoded.endsWith("Write-Output 'x'")).toBe(true);
  });
});
