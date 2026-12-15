/**
 * The ui-qa measure on every S4 page (web spec §11: es and en, light and dark, 1440, 768 and 390 px, plus
 * 375): no sideways scroll, nothing outside the viewport, no overlapping controls, 44 px tap targets on
 * phones, WCAG AA text contrast, and no console error. Links inside model text are inline (exempt).
 */
import { expect, test, type Page } from "@playwright/test";
import { signInPage, startApp, type AppRig } from "./harness.js";

const MEASURE = `(() => {
  const vw = innerWidth, out = [];
  if (document.documentElement.scrollWidth > vw) out.push("page scrolls sideways: " + document.documentElement.scrollWidth);
  const els = [...document.querySelectorAll("body *")].filter(e => { const r = e.getBoundingClientRect(), s = getComputedStyle(e); return r.width && r.height && s.visibility !== "hidden" && s.position !== "fixed" && !e.closest(".side"); });
  for (const e of els) { const r = e.getBoundingClientRect(); if (r.right > vw + 1 || r.left < -1) out.push(("overflows viewport: " + e.tagName + "." + e.className).slice(0, 120)); }
  const hits = [...document.querySelectorAll("a,button,input,select,textarea,[role=button]")].filter(e => !e.closest("[hidden]") && getComputedStyle(e).visibility !== "hidden").map(e => [e, e.getBoundingClientRect()]).filter(([, r]) => r.width && r.height);
  for (let i = 0; i < hits.length; i++) for (let j = i + 1; j < hits.length; j++) { const [a, ra] = hits[i], [b, rb] = hits[j]; if (a.contains(b) || b.contains(a)) continue; if (ra.left < rb.right && rb.left < ra.right && ra.top < rb.bottom && rb.top < ra.bottom) out.push("overlap: " + a.tagName + a.id + "/" + a.textContent.trim().slice(0, 20) + " x " + b.tagName + b.id + "/" + b.textContent.trim().slice(0, 20)); }
  if (vw < 500) for (const [e, r] of hits) if (!e.closest(".rich") && r.height < 44 && r.right > 0 && r.left < vw) out.push("small tap target: " + e.tagName + "#" + e.id + "." + e.className + " '" + e.textContent.trim().slice(0, 20) + "' " + Math.round(r.height));
  return [...new Set(out)].slice(0, 40);
})()`;

/**
 * WCAG AA contrast of every visible text node against the first opaque background behind it (4.5:1, or
 * 3:1 for large text and disabled controls are exempt). Translucent colours are blended over that background.
 */
const CONTRAST = `(() => {
  const parse = (c) => { const m = c.match(/rgba?\\(([^)]+)\\)/); if (!m) return null; const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number); return [p[0], p[1], p[2], p.length > 3 ? p[3] : 1]; };
  const lum = ([r, g, b]) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
  const blend = (fg, bg) => [0, 1, 2].map(i => fg[i] * fg[3] + bg[i] * (1 - fg[3]));
  const bgOf = (e) => { const layers = []; for (let n = e; n; n = n.parentElement) { const c = parse(getComputedStyle(n).backgroundColor); if (c && c[3] > 0) { layers.push(c); if (c[3] >= 1) break; } } let base = [255, 255, 255]; const root = parse(getComputedStyle(document.documentElement).backgroundColor); if (root && root[3] >= 1) base = root.slice(0, 3); for (const l of layers.reverse()) base = blend(l, base); return base; };
  const out = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let t = walker.nextNode(); t; t = walker.nextNode()) {
    const e = t.parentElement; if (!e || !t.textContent.trim()) continue;
    if (e.closest("[hidden],[aria-hidden=true],:disabled,.side-backdrop")) continue;
    const s = getComputedStyle(e), r = e.getBoundingClientRect();
    if (!r.width || !r.height || s.visibility === "hidden" || Number(s.opacity) === 0 || r.bottom < 0 || r.top > innerHeight * 3) continue;
    const fg = parse(s.color); if (!fg) continue;
    const bg = bgOf(e), col = blend(fg, bg);
    const [a, b] = [lum(col), lum(bg)].sort((x, y) => y - x), ratio = (a + 0.05) / (b + 0.05);
    const size = parseFloat(s.fontSize), large = size >= 24 || (size >= 18.66 && Number(s.fontWeight) >= 700);
    if (ratio < (large ? 3 : 4.5)) out.push(e.tagName + "." + String(e.className).slice(0, 30) + " '" + t.textContent.trim().slice(0, 24) + "' " + ratio.toFixed(2));
  }
  return [...new Set(out)].slice(0, 40);
})()`;

const PAGES = ["#/", "#/guardian", "#/chat", "#/comparar", "#/proveedores", "#/ajustes/general", "#/ajustes/modelos", "#/ajustes/herramientas", "#/ajustes/sistema", "#/entrar"] as const;
const WIDTHS = [375, 390, 768, 1440] as const;
/** Set FV_SCREENSHOTS to a folder to keep shots of the states only a click opens. */
const shotDir = process.env.FV_SCREENSHOTS;

let rig: AppRig;
test.beforeAll(async () => {
  rig = await startApp();
});
test.afterAll(async () => {
  await rig.close();
});

/** Waits for running CSS animations (the message fade-in), so boxes are measured at rest. */
async function settled(page: Page): Promise<void> {
  await page.evaluate(() => Promise.all(document.getAnimations().filter((animation) => animation.effect?.getComputedTiming().endTime !== Infinity).map((animation) => animation.finished.catch(() => undefined))));
}

async function prepare(page: Page, lang: "es" | "en", scheme: "light" | "dark"): Promise<string[]> {
  const errors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  page.on("pageerror", (error) => errors.push(error.message));
  await page.emulateMedia({ colorScheme: scheme });
  await page.goto(`${rig.origin}/#/entrar`);
  await page.evaluate((value) => window.localStorage.setItem("freevibe.lang", value), lang);
  // A new document, so boot reads the stored choice (hash-only navigations keep the page).
  await page.reload();
  await signInPage(page, rig, "#/chat");
  await page.locator("#prompt").fill(lang === "es" ? "Explícame esto con markdown" : "Explain this with markdown");
  await page.locator("#prompt").press("Enter");
  await page.locator(".msg-ai .codeblock").waitFor();
  await expect(page.locator("#send")).toHaveAttribute("data-state", "send");
  return errors;
}

for (const lang of ["es", "en"] as const) {
  for (const scheme of ["light", "dark"] as const) {
    test(`every S4 page passes the ui-qa measure and AA contrast (${lang}, ${scheme})`, async ({ page }) => {
      test.setTimeout(180_000);
      const errors = await prepare(page, lang, scheme);
      for (const width of WIDTHS) {
        await page.setViewportSize({ width, height: 860 });
        for (const hash of PAGES) {
          await page.goto(`${rig.origin}/${hash}`);
          await page.waitForTimeout(150);
          // A shown page restarts the 180 ms message fade-in; a box mid-transform measures 43.99997 px tall.
          await settled(page);
          await expect(page.locator("html"), `${width} ${hash}`).toHaveAttribute("lang", lang === "es" ? "es-ES" : "en");
          expect((await page.evaluate(MEASURE)) as string[], `${lang} ${scheme} ${width} ${hash}`).toEqual([]);
          expect((await page.evaluate(CONTRAST)) as string[], `contrast ${lang} ${scheme} ${width} ${hash}`).toEqual([]);
        }
        // The confirm/token-rotate card (S4-R1-05) only exists once asked for; Esc closes it unanswered.
        await page.goto(`${rig.origin}/#/ajustes/sistema`);
        await page.locator("#rotate-token").click();
        await page.getByRole("alertdialog").waitFor();
        expect((await page.evaluate(MEASURE)) as string[], `${lang} ${scheme} ${width} rotate card`).toEqual([]);
        expect((await page.evaluate(CONTRAST)) as string[], `contrast ${lang} ${scheme} ${width} rotate card`).toEqual([]);
        if (shotDir !== undefined && (width === 390 || width === 1440)) await page.screenshot({ path: `${shotDir}/web-S4-rotate-card-${lang}-${scheme}-${width}.png` });
        await page.keyboard.press("Escape");
        await expect(page.getByRole("alertdialog")).toBeHidden();
      }
      expect(errors).toEqual([]);
    });
  }
}

/** Elements whose box ends past the right edge of the viewport (a2#2), the drawer and fixed layers aside. */
const PAST_RIGHT_EDGE = `(() => {
  const vw = innerWidth;
  const clipped = (e) => { for (let n = e; n; n = n.parentElement) if (getComputedStyle(n).clip === "rect(0px, 0px, 0px, 0px)") return true; return false; };
  return [...document.querySelectorAll("body *")].filter((e) => { const r = e.getBoundingClientRect(), s = getComputedStyle(e); return r.width && r.height && s.visibility !== "hidden" && s.position !== "fixed" && !e.closest(".side") && !clipped(e) && r.right > vw + 1; }).map((e) => (e.tagName + "#" + e.id + "." + e.className + " right=" + Math.round(e.getBoundingClientRect().right)).slice(0, 100)).slice(0, 12);
})()`;

for (const lang of ["es", "en"] as const) {
  test(`a2#2: at 320 px nothing runs past the right edge, onboarding and General included (${lang})`, async ({ page }) => {
    test.setTimeout(120_000);
    await prepare(page, lang, "light");
    await page.setViewportSize({ width: 320, height: 640 });
    for (const hash of [...PAGES, "#/bienvenida"]) {
      await page.goto(`${rig.origin}/${hash}`);
      await page.waitForTimeout(150);
      await settled(page);
      expect((await page.evaluate(PAST_RIGHT_EDGE)) as string[], `${lang} 320 ${hash}`).toEqual([]);
    }
    // The onboarding choices wrap instead of being cut: each button shows its whole label.
    await page.goto(`${rig.origin}/#/bienvenida`);
    await settled(page);
    const cut = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('[data-page="bienvenida"] .btn, [data-page="bienvenida"] .row-desc')].filter((node) => node.getBoundingClientRect().width > 0 && node.scrollWidth > node.clientWidth + 1).map((node) => node.textContent.trim().slice(0, 40)));
    expect(cut, `${lang} cut labels`).toEqual([]);
  });
}

/**
 * S4-R2-04: an absolutely positioned `.sr-only` span takes its containing block from the nearest positioned
 * ancestor. With none, it is placed against the initial containing block at its spot inside a scroller, so
 * it stretched the document past the app shell (body is overflow hidden) and scrolling it into view left a
 * blank screen. Every page, a long chat included, must end at the viewport and stay there.
 */
const PAST_SHELL = `(() => {
  const doc = document.documentElement, app = document.querySelector(".app");
  const out = [];
  if (doc.scrollHeight !== innerHeight) out.push("document " + doc.scrollHeight + " != " + innerHeight);
  if (app && app.scrollHeight !== app.clientHeight) out.push("app " + app.scrollHeight + " != " + app.clientHeight);
  const spans = [...document.querySelectorAll(".sr-only")].filter((e) => !e.closest("[hidden]"));
  const last = spans.at(-1);
  if (last) last.scrollIntoView();
  if (scrollY !== 0) out.push("window scrolled to " + scrollY + " after the last sr-only span");
  if (app && app.scrollTop !== 0) out.push("app scrolled to " + app.scrollTop);
  return out;
})()`;

/** As a fresh install shows it: thirteen providers without a key, each with a signup link and its sr-only suffix. */
async function keylessProviders(page: Page): Promise<void> {
  await page.route("**/api/status", async (route) => {
    const response = await route.fetch();
    const status = (await response.json()) as { providers?: Record<string, unknown>[] };
    const template = status.providers?.[0] ?? {};
    const providers = Array.from({ length: 13 }, (_, index) => ({ ...template, id: `p${index}`, name: `Proveedor ${index}`, available: false, reason: "missing_key", signupUrl: `https://example.com/key/${index}`, benched: [] }));
    await route.fulfill({ response, json: { ...status, providers } });
  });
}

test("no page reaches past the app shell, even with sr-only text far down a scroller (S4-R2-04)", async ({ page }) => {
  test.setTimeout(90_000);
  await keylessProviders(page);
  await signInPage(page, rig, "#/chat");
  for (let turn = 0; turn < 14; turn += 1) {
    await page.locator("#prompt").fill(`pregunta ${turn}`);
    await page.locator("#prompt").press("Enter");
    await expect(page.locator(".msg-ai .rich").last()).toHaveText(`Respuesta de alpha-coder a: pregunta ${turn}`);
    // The final text chunk can land before the transport signals completion.
    await expect(page.locator("#send")).toHaveAttribute("data-state", "send");
  }
  for (const size of [{ width: 1440, height: 900 }, { width: 768, height: 1024 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(size);
    for (const hash of PAGES) {
      await page.goto(`${rig.origin}/${hash}`);
      if (hash === "#/chat") {
        await expect(page.locator(".msg-user")).toHaveCount(14);
        // The newest turns (and their sr-only "Tú:") sit below the fold once the log is read from the top.
        await page.locator("#log").evaluate((log) => log.scrollTo(0, 0));
      }
      if (hash === "#/proveedores") await expect(page.locator(".prov-key a")).toHaveCount(13);
      await page.waitForTimeout(150);
      expect((await page.evaluate(PAST_SHELL)) as string[], `${size.width} ${hash}`).toEqual([]);
    }
  }
});

/** S4-R2-06: equal-height home cards must not stretch their rows, so the title-to-text gap is the same in each. */
test("the home cards keep one gap between title and text (S4-R2-06)", async ({ page }) => {
  await signInPage(page, rig, "#/");
  for (const width of [768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    const gaps = await page.locator(".home-card").evaluateAll((cards) => cards.map((card) => {
      const title = card.querySelector(".home-card-title")?.getBoundingClientRect();
      const text = card.querySelector(".home-card-text")?.getBoundingClientRect();
      return title && text ? Math.round(text.top - title.bottom) : -1;
    }));
    expect(gaps.length, `${width}`).toBeGreaterThan(1);
    expect(new Set(gaps).size, `${width} ${gaps.join(",")}`).toBe(1);
  }
});
