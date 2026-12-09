import { describe, expect, it } from "vitest";
import { commandChecks } from "../src/commands/doctor.js";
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
    expect(check).toEqual(expect.objectContaining({ status: "info", fix: "npm install -g https://github.com/htsecurity/freevibe/tarball/main" }));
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

  it("a checkout says nothing", () => {
    expect(commandChecks({ kind: "unknown" })).toEqual([]);
  });
});
