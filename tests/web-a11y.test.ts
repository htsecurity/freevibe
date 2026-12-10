/**
 * Web panel accessibility (v0.4 audit a2): rules a screen reader, a low-vision user and a phone depend on.
 * Vitest has no DOM, so these read the markup, the styles and the pure modules the page runs.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { docTitleOf } from "../web/doc-title.js";
import { EN, ES, translate } from "../web/i18n-strings.js";
import { liveSayKey, nextLiveSay, type LiveSay } from "../web/project/live-say.js";
import { sideRowName, sideRowSpoken, type SideSessionRow } from "../web/project/side-sessions-model.js";

const WEB = join(import.meta.dirname, "..", "web");
const html = readFileSync(join(WEB, "index.html"), "utf8");
const source = (name: string): string => readFileSync(join(WEB, name), "utf8");

/** The opening tag of the element with this id. */
function tagOf(id: string): string {
  return new RegExp(`<[a-z]+[^>]*\\bid="${id}"[^>]*>`, "u").exec(html)?.[0] ?? "";
}

describe("working status is announced on state changes only (a2#0)", () => {
  it("a whole turn says working once, waiting once per card and finished once", () => {
    const facts = [
      { turnActive: true, pending: 0 },
      { turnActive: true, pending: 0 },
      { turnActive: true, pending: 1 },
      { turnActive: true, pending: 1 },
      { turnActive: true, pending: 0 },
      { turnActive: false, pending: 0 },
      { turnActive: false, pending: 0 },
    ];
    const said: LiveSay[] = [];
    let state: LiveSay = "";
    for (const fact of facts) {
      const next = nextLiveSay(state, fact);
      if (next !== state) said.push(next);
      state = next;
    }
    expect(said).toEqual(["working", "waiting", "working", "finished"]);
  });

  it("an idle project says nothing, and a card with no turn running still says waiting", () => {
    expect(nextLiveSay("", { turnActive: false, pending: 0 })).toBe("");
    expect(nextLiveSay("", { turnActive: false, pending: 1 })).toBe("waiting");
    expect(nextLiveSay("", undefined)).toBe("");
    expect(nextLiveSay("finished", undefined)).toBe("");
  });

  it("the spoken words carry no timer, in both languages", () => {
    for (const say of ["working", "waiting", "finished"] as const) {
      const key = liveSayKey(say);
      expect(ES[key], key).not.toMatch(/\{|\d/u);
      expect(EN[key], key).not.toMatch(/\{|\d/u);
    }
    expect(ES[liveSayKey("finished")]).toBe("Terminado");
    expect(EN[liveSayKey("finished")]).toBe("Finished");
  });

  it("the ticking line is hidden from screen readers and the live region is a separate element", () => {
    expect(tagOf("proj-live")).toContain('aria-hidden="true"');
    expect(tagOf("proj-live")).not.toMatch(/aria-live|role=/u);
    expect(tagOf("proj-live-say")).toMatch(/role="status"/u);
    expect(tagOf("proj-live-say")).toMatch(/aria-live="polite"/u);
    expect(tagOf("proj-live-say")).toContain("sr-only");
    // The timer is written only to the visual line.
    const composer = source("project/composer.ts");
    expect(composer).toMatch(/byId\("proj-live-say"/u);
    expect(/liveWorking[^\n]*formatElapsed/u.test(composer)).toBe(true);
  });
});

const STYLE_NAMES = ["tokens", "shell", "chat", "pages", "app", "project", "admin", "tools", "settings-models", "sandbox", "responsive"];
const css = STYLE_NAMES.map((name) => source(`styles/${name}.css`)).join("\n");

/** The declarations of the first rule whose selector list is exactly `selector`. */
function ruleOf(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  return new RegExp(`(?:^|\\})\\s*${escaped}\\s*\\{([^}]*)\\}`, "mu").exec(css)?.[1] ?? "";
}

function tokensOf(scheme: "dark" | "light"): Readonly<Record<string, string>> {
  const block = new RegExp(`:root\\[data-theme="${scheme}"\\]\\s*\\{([^}]*)\\}`, "u").exec(css)?.[1] ?? "";
  return Object.fromEntries([...block.matchAll(/(--[a-z0-9-]+)\s*:\s*(#[0-9a-f]{6})\s*;/gu)].map((match) => [match[1] ?? "", match[2] ?? ""]));
}

function luminance(hex: string): number {
  const channel = (at: number): number => {
    const value = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

/** WCAG 2 contrast ratio of two #rrggbb colours. */
function contrast(one: string, other: string): number {
  const [light, dark] = [luminance(one), luminance(other)].sort((a, b) => b - a);
  return ((light ?? 0) + 0.05) / ((dark ?? 0) + 0.05);
}

const NON_TEXT_MIN = 3;

describe("form controls have a border you can see (a2#1, WCAG 1.4.11)", () => {
  it.each(["dark", "light"] as const)("%s: --control-line is at least 3:1 against the page, the sidebar and both control fills", (scheme) => {
    const tokens = tokensOf(scheme);
    expect(tokens["--control-line"], "--control-line").toMatch(/^#[0-9a-f]{6}$/u);
    for (const surface of ["--bg", "--side", "--surface", "--raised"]) {
      expect(contrast(tokens["--control-line"] ?? "#000000", tokens[surface] ?? "#000000"), `${scheme} ${surface}`).toBeGreaterThanOrEqual(NON_TEXT_MIN);
    }
    // The decorative divider stays quiet: it is not what marks a control.
    expect(contrast(tokens["--line"] ?? "#000000", tokens["--bg"] ?? "#000000")).toBeLessThan(NON_TEXT_MIN);
  });

  it.each([".text-input", ".box", ".pill select", ".select-wrap select", ".ctl", ".seg"])("%s draws its border with --control-line", (selector) => {
    expect(ruleOf(selector)).toContain("border: 1px solid var(--control-line)");
  });

  it("focus, an open control and the no-sandbox warning still change the border colour", () => {
    expect(ruleOf(".text-input:focus-visible")).toContain("border-color: var(--accent)");
    expect(ruleOf(".box:focus-within")).toContain("border-color: var(--accent)");
    expect(ruleOf('.ctl[aria-expanded="true"]')).toContain("border-color: var(--accent)");
    expect(ruleOf('.ctl[data-where="host"]')).toContain("border-color: var(--danger)");
    expect(css.indexOf('.ctl[data-where="host"]')).toBeGreaterThan(css.indexOf(".ctl {"));
  });
});

describe("the chosen option of a toggle is marked by more than a faint fill (a2#8)", () => {
  it("a pressed segment has a 2 px accent ring that is 3:1 against the bar and its own fill", () => {
    const pressed = ruleOf('.seg button[aria-pressed="true"]');
    expect(pressed).toContain("box-shadow: inset 0 0 0 2px var(--accent)");
    for (const scheme of ["dark", "light"] as const) {
      const tokens = tokensOf(scheme);
      for (const surface of ["--bg", "--surface", "--raised"]) {
        expect(contrast(tokens["--accent"] ?? "#000000", tokens[surface] ?? "#000000"), `${scheme} ${surface}`).toBeGreaterThanOrEqual(NON_TEXT_MIN);
      }
    }
  });
});

/** `color-mix(in srgb, top share, under)` for two #rrggbb colours. */
function mix(top: string, under: string, share: number): string {
  const channel = (at: number): string => Math.round(Number.parseInt(top.slice(at, at + 2), 16) * share + Number.parseInt(under.slice(at, at + 2), 16) * (1 - share)).toString(16).padStart(2, "0");
  return `#${channel(1)}${channel(3)}${channel(5)}`;
}

const TEXT_MIN = 4.5;

describe("the current conversation in the sidebar (a2#7)", () => {
  const es = (key: Parameters<typeof translate>[1], vars?: Readonly<Record<string, string | number>>): string => translate("es", key, vars);
  const row: SideSessionRow = { id: "s1", label: "Arregla el login", requests: 2, updatedAt: 0, current: true };

  it("the time of the current row is drawn in --text: --muted is under 4.5:1 on the accent tint", () => {
    expect(ruleOf('.side-session[aria-current="true"] .side-session-when')).toContain("color: var(--text)");
    for (const scheme of ["dark", "light"] as const) {
      const tokens = tokensOf(scheme);
      // --tint-accent is 14% accent over the sidebar.
      const tint = mix(tokens["--accent"] ?? "#000000", tokens["--side"] ?? "#000000", 0.14);
      expect(contrast(tokens["--text"] ?? "#000000", tint), scheme).toBeGreaterThanOrEqual(TEXT_MIN);
    }
    const light = tokensOf("light");
    expect(contrast(light["--muted"] ?? "#000000", mix(light["--accent"] ?? "#000000", light["--side"] ?? "#000000", 0.14))).toBeLessThan(TEXT_MIN);
  });

  it("the row's name is its own text: the visible title and time, with the requests in between for screen readers", () => {
    expect(sideRowSpoken(row, es)).toBe(" — 2 peticiones · ");
    expect(`${row.label ?? ""}${sideRowSpoken(row, es)}hace 3 min`).toBe(sideRowName(row, "hace 3 min", es));
    const view = source("project/side-sessions.ts");
    expect(view).not.toMatch(/"aria-label": name/u);
    expect(view).toMatch(/className: "sr-only", text: sideRowSpoken\(row, t\)/u);
  });
});

describe("a wrong sign-in code stays tied to its field (a2#11)", () => {
  const entry = source("views/entry.ts");

  it("an error marks the field invalid and describes it with the message; no error clears both", () => {
    const body = /function showCodeError\(text: string\): void \{([\s\S]*?)\n\}/u.exec(entry)?.[1] ?? "";
    expect(body).toMatch(/setAttribute\("aria-invalid", "true"\)/u);
    expect(body).toMatch(/setAttribute\("aria-describedby", "code-error"\)/u);
    expect(body).toMatch(/removeAttribute\("aria-invalid"\)/u);
    expect(body).toMatch(/removeAttribute\("aria-describedby"\)/u);
    expect(tagOf("code-error")).toContain('role="alert"');
  });

  it("typing again clears the error", () => {
    expect(entry).toMatch(/addEventListener\("input", \(\) => showCodeError\(""\)\)/u);
  });
});

describe("the browser tab names the view or the project (a2#9)", () => {
  it("a view's title comes first, then the product; with nothing to name it is the product's own title", () => {
    expect(docTitleOf("Ajustes", ES.docTitle)).toBe("Ajustes · freevibe");
    expect(docTitleOf("mi-tienda", EN.docTitle)).toBe("mi-tienda · freevibe");
    expect(docTitleOf(undefined, ES.docTitle)).toBe("freevibe: tu panel de IA");
    expect(docTitleOf("  ", EN.docTitle)).toBe("freevibe: your AI panel");
  });

  it("a long folder name is cut so the tab still ends with the product", () => {
    const title = docTitleOf("x".repeat(300), EN.docTitle);
    expect(title.length).toBeLessThanOrEqual(80 + " · freevibe".length);
    expect(title.endsWith("… · freevibe")).toBe(true);
  });

  it("the router names the tab and the top bar from the page, and a project by its folder", () => {
    const router = source("router.ts");
    expect(router).toMatch(/setDocTitlePart\(pageTitle\)/u);
    expect(router).toMatch(/currentPage === "project" \? byId\("proj-h1", HTMLElement\)\.textContent/u);
    // The i18n pass no longer writes the fixed title over the page's.
    expect(source("i18n.ts")).not.toMatch(/document\.title = t\("docTitle"\)/u);
    expect(source("project/page-state.ts")).toMatch(/headerListener\(\)/u);
  });
});

describe("an approval card reads more than its title when it takes focus (a2#5)", () => {
  const view = source("project/card-view.ts");

  it("the card is described by its subject, its question and its keys, never by a whole diff", () => {
    expect(view).toMatch(/"aria-describedby"/u);
    const subjects = /const CARD_SUBJECT = "([^"]+)";/u.exec(view)?.[1] ?? "";
    expect(subjects.split(", ").sort()).toEqual([".pcard-cmd", ".pcard-file", ".pcard-host"]);
    expect(subjects).not.toContain("diff");
    expect(view).toMatch(/describeCard\(node, \[\.\.\.detailHost\.querySelectorAll<HTMLElement>\(CARD_SUBJECT\), \.\.\.body, hint\]/u);
  });
});

describe("the project box uses only ARIA a textarea allows (a2#6)", () => {
  it("has no aria-expanded (not allowed on a textbox), in the markup or set from code", () => {
    expect(tagOf("proj-prompt")).not.toContain("aria-expanded");
    for (const name of ["project/file-complete.ts", "project/slash-palette.ts"]) {
      expect(source(name), name).not.toMatch(/box\.setAttribute\("aria-expanded"/u);
    }
  });

  it("keeps what a textbox may carry: the list it controls and the highlighted option", () => {
    expect(tagOf("proj-prompt")).toContain('aria-autocomplete="list"');
    expect(tagOf("proj-prompt")).toContain('aria-controls="proj-files"');
    expect(tagOf("proj-prompt")).not.toContain("role=");
    expect(source("project/file-complete.ts")).toMatch(/box\.setAttribute\("aria-activedescendant", `proj-file-\$\{index\}`\)/u);
    expect(source("project/slash-palette.ts")).toMatch(/box\.setAttribute\("aria-activedescendant", `proj-slash-\$\{active\}`\)/u);
  });
});

describe("phone touch targets are at least 44 px (a2#10)", () => {
  /** The body of the first `@media (max-width: 899px)` block of the responsive sheet. */
  const small = ((): string => {
    const sheet = source("styles/responsive.css");
    const start = sheet.indexOf("@media (max-width: 899px)");
    const end = sheet.indexOf("@media (max-width: 639px)");
    return sheet.slice(start, end);
  })();

  it.each([
    ["Sistema › Uso: Detalle", /\.usage-detail summary \{[^}]*min-width: 44px/u],
    ["Sistema › Uso: source links", /\.usage-detail a \{[^}]*min-height: 44px/u],
  ])("%s", (_name, rule) => {
    expect(small).toMatch(rule);
  });

  it("the location chip keeps its 26 px height (the phone header has no room with a card pending) and gets a 44 px hit area", () => {
    const height = Number(/min-height: (\d+)px/u.exec(ruleOf(".loc-chip"))?.[1]);
    const inset = /\.loc-chip::after \{[^}]*inset: -(\d+)px 0 -(\d+)px;/u.exec(small);
    expect(inset, "hit area").not.toBeNull();
    // The pseudo-element is placed against the padding box: the chip's height less its two 1 px borders.
    const BORDERS = 2;
    expect(ruleOf(".loc-chip")).toContain("border: 1px solid");
    expect(height - BORDERS + Number(inset?.[1]) + Number(inset?.[2])).toBeGreaterThanOrEqual(44);
    expect(small).toMatch(/\.loc-chip \{ position: relative; \}/u);
    expect(small).not.toMatch(/\.loc-chip \{[^}]*min-height: 44px/u);
  });
});

describe("help starts with what to do first (a2#12)", () => {
  const dialogHtml = html.slice(html.indexOf('id="help-dialog"'), html.indexOf("</dialog>", html.indexOf('id="help-dialog"')));

  it("three plain steps come before any command, in both languages", () => {
    expect(dialogHtml.indexOf('data-i18n="helpStartTitle"')).toBeGreaterThan(-1);
    expect(dialogHtml.indexOf('data-i18n="helpStartTitle"')).toBeLessThan(dialogHtml.indexOf('id="help-commands"'));
    expect([ES.helpStartTitle, ES.helpStart1, ES.helpStart2, ES.helpStart3]).toEqual([
      "Primeros pasos",
      "Abre una carpeta.",
      "Escribe lo que quieres con tus palabras.",
      "freevibe pregunta antes de cambiar un archivo; pulsa 1 para decir que sí.",
    ]);
    expect([EN.helpStartTitle, EN.helpStart1, EN.helpStart2, EN.helpStart3]).toEqual([
      "Getting started",
      "Open a folder.",
      "Type what you want in plain words.",
      "freevibe asks before it changes a file; press 1 to say yes.",
    ]);
    for (const text of [ES.helpStart1, ES.helpStart2, ES.helpStart3, EN.helpStart1, EN.helpStart2, EN.helpStart3]) expect(text).not.toContain("/");
  });

  it("the command reference is folded under an optional heading", () => {
    const fold = /<details[^>]*id="help-fold"[^>]*>([\s\S]*?)<\/details>/u.exec(dialogHtml)?.[1] ?? "";
    expect(fold).toContain('data-i18n="helpCommandsFold"');
    expect(fold).toContain('id="help-commands"');
    expect(fold).toContain('id="help-detail"');
    expect(/<details[^>]*id="help-fold"[^>]*\bopen\b/u.test(dialogHtml)).toBe(false);
    expect(ES.helpCommandsFold).toBe("Comandos (opcional)");
    expect(EN.helpCommandsFold).toBe("Commands (optional)");
  });
});
