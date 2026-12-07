import { afterAll, describe, expect, it } from "vitest";
import { getLang, setLang } from "../src/lib/lang.js";
import type { SafeText } from "../src/lib/safe-text.js";
import { createLiveRegion } from "../src/tui/live-region.js";
import { openSelect, renderSelect } from "../src/tui/select-list.js";
import type { ChoicePrompt } from "../src/tui/screen.js";
import {
  fullDiffLines, isDangerous, offersSessionGrant, PERMISSION_KEY_GUARD_MS, permissionPrompt, permissionScrollback, placePermissionPrompt, type PermissionChoice,
} from "../src/app/views/permission-prompt.js";
import type { ViewContext } from "../src/app/views/format.js";
import type { PermissionRequest } from "../src/agent/types.js";
import { commandRequest, fileRequest, LANGS, ORIGIN, overflowing, plain, RED_REQUEST, renderPrompt, viewContext, WIDTHS } from "./app-views-fixtures.js";

/**
 * Spec §7.4 / T5 and A15.4, A16.4: the permission prompt hides nothing, fails closed, and never
 * truncates. Text is checked after rendering, with SGR removed, joining the box rows back together.
 */

const values = (prompt: ChoicePrompt<PermissionChoice>): PermissionChoice[] => prompt.options.map((option) => option.value);

/** The box's inside text, rows concatenated (wrapExact keeps every character, so this reads the content back). */
function inside(lines: readonly SafeText[]): string {
  return plain(lines)
    .slice(1, -1)
    .map((row) => row.slice(2, -2).replace(/·+$/u, "").trimEnd())
    .join("");
}

function fitsIn(rows: number, ctx: ViewContext): (prompt: ChoicePrompt<PermissionChoice>) => boolean {
  const region = createLiveRegion({ columns: () => ctx.width + 1, rows: () => rows, write: () => undefined });
  return (prompt) => region.fits(renderSelect(prompt, openSelect(prompt, 0), { width: ctx.width, theme: ctx.theme }));
}

describe("permission prompt", () => {
  const lang = getLang();
  afterAll(() => setLang(lang));

  it("guards keys for 250 ms and maps Esc to No", () => {
    const ctx = viewContext(80, "es");
    for (const request of [fileRequest(), commandRequest("npm test"), RED_REQUEST]) {
      const prompt = permissionPrompt(request, ctx);
      expect(prompt.keyGuardMs).toBe(PERMISSION_KEY_GUARD_MS);
      expect(PERMISSION_KEY_GUARD_MS).toBe(250);
      expect(prompt.cancelValue).toBe("deny");
    }
  });

  it("offers the session grant for a plain grantable command, quoting it exactly", () => {
    const ctx = viewContext(120, "es");
    const prompt = permissionPrompt(commandRequest("npm  test"), ctx);
    expect(values(prompt)).toEqual(["allow", "allow-session", "deny-tell"]);
    expect(prompt.tone).toBe("normal");
    expect(plain(prompt.options.slice(1, 2).map((option) => option.label))[0]).toContain("«npm  test»");
  });

  it("red: No first and focused, no grant, red box, reasons shown", () => {
    for (const language of LANGS) {
      const ctx = viewContext(80, language);
      const prompt = permissionPrompt(RED_REQUEST, ctx);
      expect(values(prompt)).toEqual(["deny", "allow", "deny-tell"]);
      expect(prompt.initialIndex).toBe(0);
      expect(prompt.tone).toBe("danger");
      const text = inside(renderPrompt(prompt, ctx));
      expect(text).toContain(language === "es" ? "borra archivos sin papelera" : "deletes files without a recycle bin");
      expect(plain([prompt.title])[0]).toContain(language === "es" ? "PELIGROSO" : "DANGEROUS");
    }
  });

  it("amber: asks every time with no session grant", () => {
    const ctx = viewContext(80, "es");
    const prompt = permissionPrompt(commandRequest("curl https://x.test", { level: "amber", grantable: false, reasons: [{ en: "uses the internet", es: "usa internet" }] }), ctx);
    expect(values(prompt)).not.toContain("allow-session");
    expect(prompt.tone).toBe("normal");
  });

  it("fails closed: a multi-line command is red with no grant even when the classifier said grantable", () => {
    const ctx = viewContext(80, "es");
    const request = commandRequest("npm test\nrm -rf ~", { grantable: true, invisible: false });
    expect(isDangerous(request)).toBe(true);
    expect(offersSessionGrant(request)).toBe(false);
    const prompt = permissionPrompt(request, ctx);
    expect(prompt.tone).toBe("danger");
    expect(values(prompt)).toEqual(["deny", "allow", "deny-tell"]);
    const text = inside(renderPrompt(prompt, ctx));
    expect(text).toContain("npm test⟨U+000A⟩rm -rf ~");
  });

  it("reveals bidi, zero-width and tab characters in the command, the folder and the why", () => {
    const ctx = viewContext(120, "en");
    const request = { ...commandRequest("ls ‮txt.exe", {}, "just​listing\tfiles"), cwd: "~/a⁦b" } as const;
    const prompt = permissionPrompt(request, ctx);
    expect(prompt.tone).toBe("danger");
    const text = inside(renderPrompt(prompt, ctx));
    expect(text).toContain("ls ⟨U+202E⟩txt.exe");
    expect(text).toContain("just⟨U+200B⟩listing⟨U+0009⟩files");
    expect(text).toContain("~/a⟨U+2066⟩b");
  });

  it("A15.4: an OSC introducer in a diff line never hides the rest of the line", () => {
    const ctx = viewContext(120, "es");
    const request = fileRequest("a = 1\n", "a = 2 \u001b]0;title\u0007 hidden tail\n", "x.py");
    const prompt = permissionPrompt(request, ctx);
    const text = inside(renderPrompt(prompt, ctx));
    expect(text).toContain("a = 2 ⟨U+001B⟩]0;title⟨U+0007⟩ hidden tail");
    expect(prompt.tone).toBe("danger");
    expect(values(prompt)).not.toContain("allow-session");
    expect(plain(fullDiffLines(request.kind === "file" ? request.diff : { path: "", added: 0, removed: 0, isNewFile: false, lines: [] }, ctx)).join("")).toContain("hidden tail");
  });

  it("a tab-indented diff stays a normal box (tabs in code are not hidden text); the tab is still shown", () => {
    const ctx = viewContext(120, "es");
    const request = fileRequest("all:\n\techo a\n", "all:\n\techo b\n", "Makefile");
    const prompt = permissionPrompt(request, ctx);
    expect(prompt.tone).toBe("normal");
    expect(values(prompt)).toContain("allow-session");
    expect(inside(renderPrompt(prompt, ctx))).toContain("⟨U+0009⟩echo b");
  });

  it("a bidi character in a file path makes the file box red", () => {
    const ctx = viewContext(80, "es");
    const request = fileRequest(undefined, "x\n", "src/‮gnp.js");
    expect(permissionPrompt(request, ctx).tone).toBe("danger");
  });

  it("offers `d` for the full diff on file prompts", () => {
    const ctx = viewContext(80, "es");
    expect(permissionPrompt(fileRequest(), ctx).extraKeys).toEqual({ d: "show-diff" });
  });

  it("never truncates: a long command reads back whole from the box at every width", () => {
    const command = `node -e "${"x".repeat(300)}" && echo fin-del-comando`;
    for (const columns of WIDTHS) {
      const ctx = viewContext(columns, "es");
      const lines = renderPrompt(permissionPrompt(commandRequest(command), ctx), ctx);
      expect(overflowing(lines, ctx.width)).toEqual([]);
      expect(inside(lines)).toContain(command);
    }
  });

  it("A16.4: a 5,000-character command at 40 columns goes to the scrollback and the box stays short", () => {
    const ctx = viewContext(40, "es");
    const fits = fitsIn(24, ctx);
    const long = `echo ${"a".repeat(5_000)}`;
    const placed = placePermissionPrompt(commandRequest(long, {}, "por qué"), ctx, fits);
    expect(placed.scrollback.length).toBeGreaterThan(0);
    expect(plain(placed.scrollback).slice(1).join("").replace(/·+/gu, "")).toContain(long);
    expect(fits(placed.prompt)).toBe(true);
    expect(inside(renderPrompt(placed.prompt, ctx))).toContain("comando largo: revísalo arriba");
    const longer = placePermissionPrompt(commandRequest(`${long}${"b".repeat(1_000)}`, {}, "por qué ".repeat(50)), ctx, fits);
    expect(renderPrompt(longer.prompt, ctx).length).toBe(renderPrompt(placed.prompt, ctx).length);
  });

  it("A16.4: a short command that fits stays in the box with nothing sent to the scrollback", () => {
    const ctx = viewContext(80, "es");
    const placed = placePermissionPrompt(commandRequest("npm test"), ctx, fitsIn(40, ctx));
    expect(placed.scrollback).toEqual([]);
    expect(inside(renderPrompt(placed.prompt, ctx))).toContain("npm test");
  });

  it("A16.4: a tall diff goes to the scrollback in full", () => {
    const ctx = viewContext(80, "en");
    const before = Array.from({ length: 60 }, (_, i) => `line ${i}`).join("\n");
    const after = Array.from({ length: 60 }, (_, i) => `LINE ${i}`).join("\n");
    const request = fileRequest(before, after, "big.txt");
    const placed = placePermissionPrompt(request, ctx, fitsIn(24, ctx));
    expect(plain(placed.scrollback).join("\n")).toContain("LINE 59");
    expect(inside(renderPrompt(placed.prompt, ctx))).toContain("long change: review it above");
    expect(permissionScrollback(request, ctx).length).toBeGreaterThan(120);
  });
});

describe("the dirty card (Auto on the host after the AI wrote something)", () => {
  const dirty = (command: string, overrides: Parameters<typeof commandRequest>[1] = {}, why?: string): Parameters<typeof permissionPrompt>[0] => ({
    ...(commandRequest(command, { projectTask: true, runsProjectCode: true, ...overrides }, why) as Extract<Parameters<typeof permissionPrompt>[0], { kind: "command" }>),
    afterChanges: true,
  });

  /** The box's rows joined with spaces, so a sentence wrapped across rows reads back whole. */
  const prose = (lines: readonly SafeText[]): string => plain(lines).slice(1, -1).map((row) => row.slice(2, -2).trim()).join(" ").replace(/\s+/gu, " ");

  it("explains, in Spanish, that the test runs the AI's code on this computer, and starts on No", () => {
    const ctx = viewContext(100, "es");
    const prompt = permissionPrompt(dirty("npm test"), ctx);
    expect(plain([prompt.title])).toEqual(["¿Ejecutar el código que acaba de escribir la IA?"]);
    expect(values(prompt)).toEqual(["deny", "allow", "allow-session"]);
    expect(prompt.initialIndex).toBe(0);
    expect(prompt.cancelValue).toBe("deny");
    expect(plain(prompt.options.map((option) => option.label))).toEqual(["No", "Sí, solo esta vez", "Sí durante esta sesión, entiendo el riesgo"]);
    const text = prose(renderPrompt(prompt, ctx));
    expect(text).toContain("npm test");
    expect(text).toContain("ejecuta el código que la IA ha escrito en esta sesión, en este ordenador y con el acceso de tu cuenta");
    expect(text).toContain("/sandbox");
  });

  it("says the same in English, in the compact layout too", () => {
    const ctx = viewContext(80, "en");
    for (const layout of ["full", "compact"] as const) {
      const prompt = permissionPrompt(dirty("npm test"), ctx, { layout });
      expect(plain([prompt.title])).toEqual(["Run the code the AI just wrote?"]);
      expect(plain(prompt.options.map((option) => option.label))).toEqual(["No", "Yes, this time only", "Yes for this session, I understand the risk"]);
      expect(prose(renderPrompt(prompt, ctx))).toContain("runs the code the AI wrote in this session, on this computer, with your account's access");
    }
  });

  it("a dangerous request keeps the red card and no session option", () => {
    const ctx = viewContext(100, "en");
    const prompt = permissionPrompt(dirty("npm test", {}, "hidden‮text"), ctx);
    expect(prompt.tone).toBe("danger");
    expect(values(prompt)).not.toContain("allow-session");
  });
});

describe("«lo pide:» names the model as the status line does", () => {
  const lang = getLang();
  afterAll(() => setLang(lang));
  const facts = { name: "Reflection: Beam Contributor Pro", isFree: true, inputPer1M: 0, outputPer1M: 0 };
  const web: PermissionRequest = { kind: "web", tool: "web_fetch", url: "https://example.com/a", host: "example.com", requestedBy: ORIGIN };
  const requests: readonly PermissionRequest[] = [commandRequest("npm test"), fileRequest(), web];

  it("its display name from the live catalog, never the raw id", () => {
    const ctx = viewContext(120, "es");
    for (const request of requests) {
      const text = [...plain(renderPrompt(permissionPrompt(request, ctx, { requesterFacts: facts }), ctx)), ...plain(permissionScrollback(request, ctx))].join("\n");
      expect(text, request.kind).toMatch(/lo pide: kilo › Beam Contributor Pro/u);
      expect(text, request.kind).not.toContain("reflection/beam-contributor");
    }
  });

  it("a tidy name when the catalog does not know it", () => {
    const ctx = viewContext(120, "en");
    for (const request of requests) {
      const text = plain(renderPrompt(permissionPrompt(request, ctx), ctx)).join("\n");
      expect(text, request.kind).toMatch(/asked by: kilo › Beam Contributor/u);
      expect(text, request.kind).not.toContain("reflection/beam-contributor");
    }
  });
});
