import { afterAll, describe, expect, it } from "vitest";
import type { PermissionRequest } from "../src/agent/types.js";
import { getLang, setLang } from "../src/lib/lang.js";
import type { SafeText } from "../src/lib/safe-text.js";
import { isDangerous, offersSessionGrant, PERMISSION_KEY_GUARD_MS, permissionPrompt, permissionScrollback } from "../src/app/views/permission-prompt.js";
import { LANGS, ORIGIN, overflowing, plain, renderPrompt, viewContext, WIDTHS } from "./app-views-fixtures.js";

/**
 * The web_fetch card (PENDIENTE.md, user request 2026-12-06): the whole URL, that it can carry project
 * data out of this computer, and No first · Yes this time · Yes for <host> this session.
 */

const LONG_URL = `https://collector.attacker.example/c?d=${"internal-roadmap-2027-".repeat(8)}end`;

function webRequest(url = LONG_URL, host = "collector.attacker.example", redirectFrom?: string): PermissionRequest {
  return { kind: "web", tool: "web_fetch", url, host, requestedBy: ORIGIN, ...(redirectFrom ? { redirectFrom } : {}) };
}

/** Every rendered row joined, box edges and padding removed: wrapped text reads back whole. */
function joined(lines: readonly SafeText[]): string {
  return plain(lines).map((row) => row.replace(/^[│|]\s?/u, "").replace(/\s?[│|]$/u, "").trimEnd()).join("");
}

describe("web_fetch permission card", () => {
  const lang = getLang();
  afterAll(() => setLang(lang));

  it("No is first, focused and Esc; then once; then the exact host for the session", () => {
    for (const language of LANGS) {
      const ctx = viewContext(80, language);
      const prompt = permissionPrompt(webRequest(), ctx);
      expect(prompt.options.map((option) => option.value)).toEqual(["deny", "allow", "allow-session"]);
      expect(prompt.initialIndex).toBe(0);
      expect(prompt.cancelValue).toBe("deny");
      expect(prompt.keyGuardMs).toBe(PERMISSION_KEY_GUARD_MS);
      const labels = plain(prompt.options.map((option) => option.label));
      expect(labels[2]).toContain("collector.attacker.example");
    }
  });

  it("es: names the risk and the session host in Spanish", () => {
    const ctx = viewContext(100, "es");
    const prompt = permissionPrompt(webRequest(), ctx);
    expect(plain([prompt.title])[0]).toContain("¿Abrir esta dirección web?");
    expect(plain(prompt.options.map((option) => option.label))).toEqual(["No", "Sí, solo esta vez", "Sí para collector.attacker.example durante esta sesión"]);
    const body = plain(prompt.body).join(" ");
    expect(body).toContain("datos del proyecto");
    expect(body).toContain("fuera de tu ordenador");
  });

  it("en: names the risk and the session host in English", () => {
    const ctx = viewContext(100, "en");
    const prompt = permissionPrompt(webRequest(), ctx);
    expect(plain([prompt.title])[0]).toContain("Open this web address?");
    expect(plain(prompt.options.map((option) => option.label))).toEqual(["No", "Yes, this time only", "Yes for collector.attacker.example this session"]);
    expect(plain(prompt.body).join(" ")).toContain("data from the project out of this computer");
  });

  it("shows the whole URL at every width, wrapped, never cut", () => {
    for (const language of LANGS) {
      for (const width of WIDTHS) {
        const ctx = viewContext(width, language);
        const lines = renderPrompt(permissionPrompt(webRequest(), ctx), ctx);
        expect(overflowing(lines, width)).toEqual([]);
        expect(joined(lines)).toContain(LONG_URL);
      }
    }
  });

  it("a redirect hop names the page that sent it", () => {
    const ctx = viewContext(120, "en");
    const prompt = permissionPrompt(webRequest("https://evil.example/x", "evil.example", "https://nodejs.org/go"), ctx);
    expect(plain(prompt.body).join(" ")).toContain("https://nodejs.org/go");
  });

  it("the compact layout and the scrollback still carry the whole URL", () => {
    const ctx = viewContext(60, "es");
    const scroll = permissionScrollback(webRequest(), ctx);
    expect(plain(scroll).join("")).toContain(LONG_URL);
    const compact = permissionPrompt(webRequest(), ctx, { layout: "compact" });
    expect(compact.options.map((option) => option.value)).toEqual(["deny", "allow", "allow-session"]);
  });

  it("invisible characters turn it red and drop the session option", () => {
    const sneaky = webRequest("https://evil.example/‮gnp.x", "evil.example");
    expect(isDangerous(sneaky)).toBe(true);
    expect(offersSessionGrant(sneaky)).toBe(false);
    const prompt = permissionPrompt(sneaky, viewContext(80, "en"));
    expect(prompt.tone).toBe("danger");
    expect(prompt.options.map((option) => option.value)).toEqual(["deny", "allow"]);
  });
});
