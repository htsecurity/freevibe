/**
 * The web client's markup, styles and source rules (web spec §5, SC-7, SC-9, T-XSS-0): ported from
 * tests/dashboard.test.ts, now over web/index.html, web/styles/*.css and web/**\/*.ts.
 */
import { readdirSync, readFileSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";
import { dashboardFontsDir } from "../src/gateway/server.js";
import { ES } from "../web/i18n-strings.js";

const WEB = join(import.meta.dirname, "..", "web");
const STYLE_ORDER = ["tokens", "shell", "chat", "pages", "app", "project", "admin", "tools", "settings-models", "sandbox", "responsive", "workspace", "compose"];

const html = readFileSync(join(WEB, "index.html"), "utf8");

it("keeps the home picker primary and offers a review path for isolated edits", () => {
  expect(html).toContain('id="pick-choose"');
  expect(html).toMatch(/<details class="home-more">[\s\S]*?class="home-cards"[\s\S]*?<\/details>/);
  expect(html).toContain('id="copy-summary" hidden');
  expect(html).toContain('id="copy-review"');
  expect(ES.copyPending).toContain("{n}");
  expect(ES.copyReview).toContain("carpeta");
});
const css = STYLE_ORDER.map((name) => readFileSync(join(WEB, "styles", `${name}.css`), "utf8")).join("\n");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return entry.name.endsWith(".ts") ? [path] : [];
  });
}

const sources = sourceFiles(WEB).map((path) => ({ name: relative(WEB, path).split(sep).join("/"), text: readFileSync(path, "utf8") }));
const source = (name: string): string => sources.find((file) => file.name === name)?.text ?? "";
const allSource = sources.map((file) => file.text).join("\n");

function declaredTokens(block: string): Set<string> {
  return new Set([...block.matchAll(/(--[a-z0-9-]+)\s*:/g)].map((match) => match[1] ?? ""));
}

function rootBlocks(text: string): { dark: string; light: string; all: string[] } {
  const all = [...text.matchAll(/:root\s*\{([^}]*)\}/g)].map((match) => match[1] ?? "");
  const light = /@media\s*\(prefers-color-scheme:\s*light\)\s*\{\s*:root\s*\{([^}]*)\}/.exec(text)?.[1] ?? "";
  return { dark: all[0] ?? "", light, all };
}

function mediaBlock(query: string): string {
  const start = css.indexOf(`@media ${query}`);
  expect(start, query).toBeGreaterThan(-1);
  let depth = 0;
  for (let index = css.indexOf("{", start); index < css.length; index += 1) {
    if (css[index] === "{") depth += 1;
    if (css[index] === "}") depth -= 1;
    if (depth === 0) return css.slice(css.indexOf("{", start) + 1, index);
  }
  return "";
}

const COLOR_TOKENS = ["--bg", "--side", "--surface", "--raised", "--line", "--text", "--muted", "--accent", "--accent-strong", "--on-accent", "--gold", "--danger"];

describe("web shell markup (SC-7, SC-23)", () => {
  it("has no inline script, style element, style attribute or event handler", () => {
    expect(html).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/i);
    expect(html).not.toMatch(/<style\b/i);
    expect(html).not.toContain('style="');
    expect(html).not.toMatch(/ on[a-z]+=/i);
  });

  it("loads its script and styles from the per-process static path with SRI placeholders", () => {
    const tags = html.match(/<(?:script|link rel="stylesheet")\s[^>]*>/gi) ?? [];
    expect(tags.length).toBe(STYLE_ORDER.length + 1);
    expect(tags.filter(tag=>tag.startsWith("<link")).map(tag=>tag.match(/\/styles\/([a-z-]+)\.css/)?.[1])).toEqual(STYLE_ORDER);
    for(const name of STYLE_ORDER)expect(html).toContain(`href="/app/static/{{V}}/styles/${name}.css" integrity="{{SRI:styles/${name}.css}}"`);
    for (const tag of tags) {
      expect(tag).toMatch(/(src|href)="\/app\/static\/\{\{V\}\}\/[a-z/-]+\.(js|css)"/);
      expect(tag).toMatch(/integrity="\{\{SRI:[a-z/-]+\.(js|css)\}\}"/);
    }
    expect(html).toContain("<!--fv:meta-->");
    expect(html).not.toContain("freevibe-token");
  });

  it("loads nothing from other hosts", () => {
    expect(html).not.toMatch(/\b(src|href)="https?:/i);
    expect(css).not.toMatch(/url\(["']?https?:/i);
  });

  it("only references fonts that ship in the fonts folder", async () => {
    const shipped = new Set(await readdir(dashboardFontsDir()));
    const referenced = [...css.matchAll(/\/assets\/fonts\/([^"')]+)/g)].map((match) => match[1]);
    expect(referenced.length).toBeGreaterThan(0);
    for (const name of referenced) expect(shipped.has(name ?? "")).toBe(true);
  });

  it("has a page for every route and a sidebar link for the tools, and no element id that equals a route", () => {
    for (const page of ["home", "chat", "comparar", "proveedores", "ajustes", "entrar"]) expect(html, page).toContain(`data-page="${page}"`);
    for (const route of ["chat", "comparar", "proveedores"]) {
      expect(html, route).toContain(`href="#/${route}" data-route="${route}"`);
      // An element with that id would make the browser scroll to it on navigation.
      expect(html, route).not.toContain(`id="${route}"`);
    }
    expect(html).toContain('href="#/ajustes/general" data-route="ajustes"');
    for (const page of ["general", "modelos", "herramientas", "sistema"]) {
      expect(html).toContain(`href="#/ajustes/${page}" data-settings-link="${page}"`);
      expect(html).toContain(`data-settings="${page}"`);
    }
  });

  it("keeps the chat log a live log and the save note a status", () => {
    expect(html).toMatch(/id="log" role="log"/);
    expect(html).toMatch(/id="save-note"[^>]*role="status"/);
  });

  it("keeps password managers off the code field", () => {
    expect(html).toMatch(/id="code-input"[^>]*autocomplete="off"[^>]*data-1p-ignore[^>]*data-lpignore="true"/);
  });
});

describe("web design guarantees (§5: colours only from tokens)", () => {
  it("defines every colour token in both the dark and the light scheme", () => {
    const { dark, light } = rootBlocks(css);
    expect(light).not.toBe("");
    const darkTokens = declaredTokens(dark);
    const lightTokens = declaredTokens(light);
    for (const token of COLOR_TOKENS) {
      expect(darkTokens.has(token), `dark ${token}`).toBe(true);
      expect(lightTokens.has(token), `light ${token}`).toBe(true);
    }
    for (const token of lightTokens) expect(darkTokens.has(token), `light-only ${token}`).toBe(true);
    expect(rootBlocks(css).dark).toContain("--accent: #f4f4f5");
    expect(rootBlocks(css).light).toContain("--accent: #151618");
  });

  it("the Tema blocks repeat the dark and light schemes value for value (S8-R2-03)", () => {
    const { dark, light } = rootBlocks(css);
    const declarations = (block: string): string[] => [...block.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)].map((match) => `${match[1] ?? ""}: ${match[2] ?? ""}`).sort();
    const forced = (scheme: string): string => new RegExp(`:root\\[data-theme="${scheme}"\\]\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? "";
    expect(declarations(forced("dark"))).toEqual(declarations(dark));
    expect(declarations(forced("light"))).toEqual(declarations(light));
    expect(forced("dark")).toContain("color-scheme: dark");
    expect(forced("light")).toContain("color-scheme: light");
  });

  it("declares every custom property it uses", () => {
    const declared = new Set(rootBlocks(css).all.flatMap((block) => [...declaredTokens(block)]));
    // --pane-count is set from script with a fallback in the var() itself.
    const used = [...css.matchAll(/var\((--[a-z0-9-]+)(,[^)]*)?\)/g)].filter((match) => !match[2]).map((match) => match[1] ?? "");
    expect(used.length).toBeGreaterThan(0);
    for (const name of used) expect(declared.has(name), name).toBe(true);
  });

  it("takes every colour from tokens: no literal colours outside the token blocks", () => {
    const rest = css.replace(/:root(?:\[data-theme="(?:dark|light)"\])?\s*\{[^}]*\}/g, "").replace(/data:[a-z/+]+;base64,[A-Za-z0-9+/=]+/g, "");
    // A selector like :is(#add-image,…) contains the hex-shaped prefix “#add”.
    const literal=/:[^;{}]*(#[0-9a-fA-F]{3,8}(?![\w-])|\brgba?\(|\bhsla?\()/;
    expect(literal.test(":is(#add-image)")).toBe(false);
    for(const paint of ["#add","#1a2c","#112233","#ABCDEF00","rgb(1 2 3)","hsla(40,50%,60%,1)"])
      expect(literal.test("div { color:"+paint+" }")).toBe(true);
    expect(literal.exec(rest)?.[0]).toBeUndefined();
  });

  it("respects reduced motion", () => {
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)/);
  });

  it("keeps the vertical padding of the log and the dock below 900px, and the model menu inside the screen", () => {
    const small = mediaBlock("(max-width: 899px)");
    expect(small).toMatch(/\.column \{ padding-left: 14px; padding-right: 14px; \}/);
    expect(small).not.toMatch(/\.column \{[^}]*padding:/);
    expect(small).toMatch(/\.menu \{ position: fixed;[^}]*left: 16px; right: 16px;[^}]*max-width: none;/);
  });

  it("draws focus rings inside the boxes that sit in clipping scrollers", () => {
    expect(css).toMatch(/\.recent-open:focus-visible, \.recent-del:focus-visible, \.codeblock pre:focus-visible \{ outline-offset: -2px; \}/);
  });

  it("gives touch targets at least 44px below 900px, the new pages included", () => {
    const small = mediaBlock("(max-width: 899px)");
    expect(small).toMatch(/\.icon-btn, \.icon-btn-lg, \.send \{ width: 44px; height: 44px; \}/);
    const selectors = [...small.matchAll(/\n\s*([^{}]+)\{ min-height: 44px; \}/g)].flatMap((match) => (match[1] ?? "").split(",").map((item) => item.trim()));
    for (const selector of [".side-btn", ".nav a", ".recent-open", ".menu-item", ".btn", ".pill select", ".seg button", ".idle-hops summary", ".model-btn", ".set-links a", ".home-card", ".text-input", ".proj-link", ".browse-entry", ".pcard-opt", ".ctl", ".pick-recent"]) {
      expect(selectors, selector).toContain(selector);
    }
  });

  it("keeps the composer one line high before and after the first send, and hides the keyboard hint on touch", () => {
    expect(source("views/composer.ts")).toContain('input.style.height = input.value ? `${input.scrollHeight}px` : "";');
    expect(css).toMatch(/\.box textarea::placeholder \{[^}]*white-space: nowrap;[^}]*text-overflow: ellipsis;/);
    expect(ES.promptPh.length).toBeLessThanOrEqual(40);
    expect(css).toContain("@media (hover: none) and (pointer: coarse) { .hint { display: none; } }");
  });
});

describe("web client source rules (SC-9, T-XSS-0)", () => {
  it("never builds markup from strings or sets inline style attributes", () => {
    expect(sources.length).toBeGreaterThan(20);
    for (const { name, text } of sources) {
      expect(text, name).not.toMatch(/\.(innerHTML|outerHTML)\b/);
      expect(text, name).not.toMatch(/insertAdjacentHTML|document\.write|createContextualFragment|DOMParser|\beval\(|new Function\(/);
      expect(text, name).not.toMatch(/setAttribute\(\s*["']style["']/);
      expect(text, name).not.toMatch(/\bconsole\./);
    }
  });

  it("only touches localStorage inside the guarded storage helpers", () => {
    const storage = source("storage.ts");
    expect(storage.match(/try \{[\s\S]*?localStorage[\s\S]*?\} catch/g)?.length).toBe(3);
    for (const { name, text } of sources.filter((file) => file.name !== "storage.ts")) {
      expect(text, name).not.toContain("localStorage.");
      expect(text, name).not.toContain("sessionStorage");
    }
  });

  it("names only message keys that exist", () => {
    const named = [
      ...[...html.matchAll(/data-i18n(?:-aria|-ph)?="([A-Za-z0-9]+)"/g)].map((match) => match[1] ?? ""),
      ...[...allSource.matchAll(/\bt\("([A-Za-z0-9]+)"/g)].map((match) => match[1] ?? ""),
      ...[...allSource.matchAll(/i18n(?:Aria)?: "([A-Za-z0-9]+)"/g)].map((match) => match[1] ?? ""),
      ...[...allSource.matchAll(/\bpart\("([A-Za-z0-9]+)"/g)].map((match) => match[1] ?? ""),
      ...[...allSource.matchAll(/\binfo\("([A-Za-z0-9]+)"/g)].map((match) => match[1] ?? ""),
    ];
    expect(named.length).toBeGreaterThan(60);
    for (const key of named) expect(Object.keys(ES), key).toContain(key);
  });

  it("never passes a conditional null to replaceChildren (the DOM would print \"null\")", () => {
    const calls = allSource.match(/replaceChildren\([^;]*\);/g) ?? [];
    expect(calls.length).toBeGreaterThan(10);
    for (const call of calls) expect(call, call).not.toMatch(/:\s*null\s*[,)]/);
  });

  it("opens model links in a new tab that cannot reach the opener (SC-10)", () => {
    expect(source("md.ts")).toContain('el("a", { href: token.href, target: "_blank", rel: "noopener noreferrer", text: token.href })');
    expect(source("md.ts")).toContain("inlineTokens(text, window.location.port");
  });
});

describe("web client behaviour kept from the dashboard", () => {
  it("ignores a Stop click that is the tail of a double-click on Send, and Esc stops from anywhere", () => {
    const composer = source("views/composer.ts");
    expect(composer).toMatch(/const STOP_GUARD_MS = \d+;/);
    expect(composer).toContain("performance.now() - runningSince() < STOP_GUARD_MS");
    expect(source("views/shell.ts")).toMatch(/else if \(isRunning\(\)\) \{\s*\/\/[^\n]*\n\s*stopAll\(\);/);
  });

  it("checks the compare picks before clearing the prompt", () => {
    const composer = source("views/composer.ts");
    const check = composer.indexOf("comparePicks().length < 2");
    expect(check).toBeGreaterThan(-1);
    expect(check).toBeLessThan(composer.indexOf('input.value = "";'));
  });

  it("gives up on a status poll that hangs, so a frozen gateway shows as down", () => {
    expect(source("status.ts")).toMatch(/const STATUS_TIMEOUT_MS = \d+;/);
    expect(source("status.ts")).toContain("AbortSignal.timeout(STATUS_TIMEOUT_MS)");
  });

  it("only defers an unknown model before the first status, and a new choice clears it", () => {
    const models = source("views/models.ts");
    expect(models).toContain('pendingModel = statusState().status ? "" : value;');
    expect(models).toMatch(/mainSelect\(\)\.addEventListener\("change", \(\) => \{\s*pendingModel = "";/);
  });

  it("does not pull a reader who scrolled up back to the bottom when the answer ends", () => {
    const chat = source("views/chat.ts");
    const finallyBlock = chat.slice(chat.lastIndexOf("} finally {"));
    expect(finallyBlock).toContain("if (stick) scroller.scrollTop = scroller.scrollHeight;");
  });

  it("keeps two tabs in step instead of letting the last writer win", () => {
    const recents = source("views/recents.ts");
    expect(recents).toMatch(/window\.addEventListener\("storage", \(event\) => \{\s*if \(event\.key !== CHATS_KEY && event\.key !== null\) return;/);
    expect(recents).toContain("stored.updatedAt <= current.savedAt");
    expect(source("views/chats.ts")).toContain("stored.updatedAt > open.savedAt");
  });

  it("adds up a turn's save losses and clears them only when the next question is sent (S4-R1-10)", () => {
    expect(source("views/chats.ts")).toContain("loss = addSaveLoss(loss, result, capped);");
    expect(source("views/chat.ts")).toMatch(/hideSaveNote\(\);\s*appendMessage\(\{ role: "user", content: prompt \}\);\s*saveOpenChat\(model\);/);
  });

  it("re-renders runtime text from stored I18N parts on a language switch", () => {
    const i18n = source("i18n.ts");
    expect(i18n).toMatch(/function switchTo\([^)]*\): void \{[\s\S]*applyStaticText\(\);\s*refreshLocalText\(\);/);
    expect(source("views/feedback.ts")).toContain('if (error.stopped) return localNode("p", "stopped", error.parts);');
    expect(source("views/compare-panes.ts")).not.toMatch(/meta\.textContent\s*=/);
    expect(source("views/chat.ts")).toContain('[el("span", { dataset: { i18n: "you" }, text: t("you") }), ": "]');
  });
});
