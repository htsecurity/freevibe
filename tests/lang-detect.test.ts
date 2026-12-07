import { afterEach, describe, expect, it } from "vitest";
import {
  detectLang, detectLangSource, isLangExplicit, langFromMacPrefs, looksSpanish, parseAppleLanguages, readMacLocalePrefs,
  setLang, shouldOfferSpanish,
} from "../src/lib/lang.js";

afterEach(() => setLang("en"));

const THIS_MAC_LANGUAGES = '(\n    "en-US",\n    "es-ES"\n)\n';
const THIS_MAC_LOCALE = "en_US@rg=eszzzz\n";

describe("macOS system language", () => {
  it("parses `defaults read -g AppleLanguages`", () => {
    expect(parseAppleLanguages(THIS_MAC_LANGUAGES)).toEqual(["en-US", "es-ES"]);
    expect(parseAppleLanguages("(\n    \"zh-Hans-CN\",\n    en\n)")).toEqual(["zh-Hans-CN", "en"]);
    expect(parseAppleLanguages("")).toEqual([]);
  });

  it("this Mac (en-US, es-ES; en_US@rg=eszzzz) resolves to Spanish", () => {
    const run = (key: string): string => key === "AppleLanguages" ? THIS_MAC_LANGUAGES : THIS_MAC_LOCALE;
    const prefs = readMacLocalePrefs(run);
    expect(prefs).toEqual({ languages: ["en-US", "es-ES"], locale: "en_US@rg=eszzzz" });
    expect(langFromMacPrefs(prefs)).toBe("es");
  });

  it("follows the first preferred language, then the locale; a Spanish region wins", () => {
    expect(langFromMacPrefs({ languages: ["es-MX", "en-US"], locale: "en_US" })).toBe("es");
    expect(langFromMacPrefs({ languages: ["en-GB"], locale: "en_GB" })).toBe("en");
    expect(langFromMacPrefs({ languages: [], locale: "es_ES" })).toBe("es");
    expect(langFromMacPrefs({ languages: ["en-US"], locale: "en_ES" })).toBe("es");
    expect(langFromMacPrefs({ languages: ["fr-FR"], locale: "fr_FR" })).toBeUndefined();
  });

  it("never crashes when `defaults` is missing or fails", () => {
    const run = (): string => { throw new Error("spawn defaults ENOENT"); };
    expect(readMacLocalePrefs(run)).toEqual({ languages: [] });
    expect(langFromMacPrefs(readMacLocalePrefs(run))).toBeUndefined();
  });
});

describe("detectLang order", () => {
  const spanishMac = (): "es" => "es";

  it("uses the macOS preference when LANG and LC_* are unset", () => {
    expect(detectLang({ env: {}, system: spanishMac })).toBe("es");
    expect(detectLangSource({ env: {}, system: spanishMac })).toEqual({ lang: "es", explicit: false });
  });

  it("flag, FREEVIBE_LANG, saved config and LANG all beat the system preference", () => {
    expect(detectLang({ flag: "en", env: {}, system: spanishMac })).toBe("en");
    expect(detectLang({ env: { FREEVIBE_LANG: "en" }, system: spanishMac })).toBe("en");
    expect(detectLang({ saved: "en", env: {}, system: spanishMac })).toBe("en");
    expect(detectLang({ env: { LANG: "en_US.UTF-8" }, system: spanishMac })).toBe("en");
    expect(detectLangSource({ saved: "en", env: {}, system: spanishMac })).toEqual({ lang: "en", explicit: true });
  });

  it("does not read the system preference when an earlier source answers", () => {
    let calls = 0;
    detectLang({ env: { LANG: "es_ES.UTF-8" }, system: () => { calls += 1; return "en"; } });
    expect(calls).toBe(0);
  });
});

describe("Spanish prose in an English UI", () => {
  it("recognises Spanish prose and leaves English alone", () => {
    expect(looksSpanish("quiero programar toda la tarde con los mejores resultados")).toBe(true);
    expect(looksSpanish("añade un botón para borrar")).toBe(true);
    expect(looksSpanish("¿por qué falla el test?")).toBe(true);
    expect(looksSpanish("fix the failing test in src/app")).toBe(false);
    expect(looksSpanish("create a new component for the login page")).toBe(false);
    expect(looksSpanish("add a todo for the es and en locales")).toBe(false);
    expect(looksSpanish("run el script in un-minified mode with su")).toBe(false);
    expect(looksSpanish("me")).toBe(false);
  });

  it("offers the switch only while the interface is English", () => {
    const prose = "quiero programar un juego con los mejores modelos";
    setLang("en");
    expect(shouldOfferSpanish(prose)).toBe(true);
    expect(shouldOfferSpanish("write a parser for the config file")).toBe(false);
    setLang("es");
    expect(shouldOfferSpanish(prose)).toBe(false);
  });

  it("knows whether the user chose the language", () => {
    setLang("en", false);
    expect(isLangExplicit()).toBe(false);
    setLang("en");
    expect(isLangExplicit()).toBe(true);
  });
});
