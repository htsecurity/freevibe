import { describe, expect, it } from "vitest";
import { commandChecks, installerChecks } from "../src/commands/doctor.js";
import { setLang } from "../src/lib/lang.js";

/** J38: doctor says whether typing `freevibe` works, and what to type when it does not. */
describe("doctor: the freevibe command", () => {
  it("is fine when typing freevibe works", () => {
    setLang("en", true);
    expect(commandChecks({ kind: "on-path" })).toEqual([expect.objectContaining({ status: "ok", label: "Typing freevibe in a terminal opens it" })]);
  });

  it("after npx, gives the install command", () => {
    setLang("es", true);
    const [check] = commandChecks({ kind: "one-shot" });
    expect(check).toEqual(expect.objectContaining({ status: "info", fix: "npm install -g freevibe" }));
    expect(check?.labelText?.en).toBe("Started without installing (npx): the freevibe command is not installed (paste the line below)");
    expect(check?.paste).toBe(true);
  });

  it("off PATH, names the folder and the line to paste, in both languages", () => {
    setLang("es", true);
    const line = `printf '\\n%s\\n' 'export PATH="$HOME/.npm-global/bin:$PATH"' >> ~/.zshrc`;
    const [check] = commandChecks({ kind: "off-path", binDir: "/Users/ana/.npm-global/bin" }, () => line, "darwin");
    expect(check?.status).toBe("warn");
    expect(check?.label).toBe("freevibe está instalado en /Users/ana/.npm-global/bin, pero tu terminal no busca comandos ahí: pega esto (la línea de abajo) y abre una terminal nueva");
    expect(check?.labelText?.en).toBe("freevibe is installed in /Users/ana/.npm-global/bin, but your terminal does not look for commands there: paste this (the line below), then open a new terminal");
    // The fix row is exactly the line to paste: copying it copies nothing else.
    expect(check?.fix).toBe(line);
    expect(check?.fixText).toBeUndefined();
    expect(check?.paste).toBe(true);
  });

  it("off PATH with a folder that cannot be quoted, says it in words without printing the name", () => {
    setLang("en", true);
    const [check] = commandChecks({ kind: "off-path", binDir: "/odd'dir/\u001b[2Jbin" }, () => undefined, "darwin");
    expect(check?.label).toBe("freevibe is installed, but the folder npm put the command in is not on your PATH");
    expect(check?.fix).toBe("Add the bin folder inside the one `npm prefix -g` prints to your PATH, then open a new terminal.");
    expect(commandChecks({ kind: "off-path", binDir: "C:\\x" }, () => undefined, "win32")[0]?.fix).toBe("Add the folder `npm prefix -g` prints to your Path, then open a new terminal.");
  });

  it("installed with the installer and not on PATH yet: open a new terminal, with the launcher line as a fallback", () => {
    setLang("es", true);
    const line = `printf '\\n%s\\n' 'export PATH="$HOME/.freevibe/bin:$PATH"' >> ~/.zshrc`;
    const [check] = commandChecks({ kind: "off-path", binDir: "/Users/ana/.freevibe/bin", layout: "installer" }, () => line, "darwin");
    expect(check?.status).toBe("info");
    expect(check?.label).toBe("freevibe está instalado en /Users/ana/.freevibe/bin. Abre una terminal nueva y escribe freevibe; si dice «command not found», pega la línea de abajo y abre otra");
    expect(check?.labelText?.en).toBe("freevibe is installed in /Users/ana/.freevibe/bin. Open a new terminal and type freevibe; if it says command not found, paste the line below and open another one");
    expect(check?.fix).toBe(line);
    expect(check?.paste).toBe(true);
  });

  it.skipIf(process.platform === "win32")("with zsh and ZDOTDIR set, the line to paste writes $ZDOTDIR/.zshrc, the file install.sh wrote", () => {
    setLang("en", true);
    const saved = { shell: process.env.SHELL, zdotdir: process.env.ZDOTDIR };
    try {
      process.env.SHELL = "/bin/zsh";
      process.env.ZDOTDIR = "/opt/zdot";
      const [check] = commandChecks({ kind: "off-path", binDir: "/opt/fv/bin", layout: "installer" });
      expect(check?.fix).toBe(`printf '\\n%s\\n' 'export PATH="/opt/fv/bin:$PATH"' >> "/opt/zdot/.zshrc"`);
    } finally {
      if (saved.shell === undefined) delete process.env.SHELL;
      else process.env.SHELL = saved.shell;
      if (saved.zdotdir === undefined) delete process.env.ZDOTDIR;
      else process.env.ZDOTDIR = saved.zdotdir;
    }
  });

  it("installed with the installer in a folder that cannot be quoted: no folder name and no npm advice", () => {
    setLang("en", true);
    const [check] = commandChecks({ kind: "off-path", binDir: "/odd'dir/\u001b[2Jbin", layout: "installer" }, () => undefined, "darwin");
    expect(check?.label).toBe("freevibe is installed. Open a new terminal and type freevibe");
    expect(check?.fix).toBeUndefined();
  });

  it("says when freevibe came from the installer, and whose Node.js it runs on", () => {
    setLang("en", true);
    expect(installerChecks({ ownNode: true })).toEqual([expect.objectContaining({ status: "info", label: "Installed with the freevibe installer, in ~/.freevibe, with its own Node.js (run the installer again to update)" })]);
    expect(installerChecks({ ownNode: false })[0]?.labelText?.es).toBe("Instalado con el instalador de freevibe, en ~/.freevibe, usando tu Node.js (ejecuta el instalador otra vez para actualizar)");
    expect(installerChecks(undefined)).toEqual([]);
  });

  it("a checkout says nothing", () => {
    expect(commandChecks({ kind: "unknown" })).toEqual([]);
  });
});
