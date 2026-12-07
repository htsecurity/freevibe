import { afterAll, describe, expect, it } from "vitest";
import { webAccessFlag, webAccessFlags } from "../src/app/web-flags.js";
import { getLang, setLang } from "../src/lib/lang.js";

describe("--allow-web on -p", () => {
  const lang = getLang();
  afterAll(() => setLang(lang));

  it("absent: the docs allowlist only, no warning", () => {
    expect(webAccessFlag(undefined)).toEqual({ ok: true, allowWeb: false });
  });

  it("bare: any public host, with a stderr warning in the user's language", () => {
    setLang("es");
    const es = webAccessFlag(true);
    expect(es).toMatchObject({ ok: true, allowWeb: true });
    expect(es.ok && es.warning).toContain("cualquier dirección pública");
    setLang("en");
    const en = webAccessFlag(true);
    expect(en.ok && en.warning).toContain("any public address");
  });

  it("=<hosts>: exactly those hosts on top of the allowlist (it used to turn web tools off)", () => {
    expect(webAccessFlag("Api.Example.com,docs.example.org")).toEqual({ ok: true, allowWeb: false, allowWebHosts: ["api.example.com", "docs.example.org"] });
  });

  it("a bad list is an error naming the bad item", () => {
    setLang("en");
    const bad = webAccessFlag("https://evil.example/x");
    expect(bad.ok).toBe(false);
    expect(!bad.ok && bad.error).toContain("https://evil.example/x");
    expect(webAccessFlag("").ok).toBe(false);
  });

  it("=true and =1 still mean bare --allow-web (with the warning), as before host lists", () => {
    setLang("en");
    for (const value of ["true", "1", "TRUE", " True "]) {
      const flag = webAccessFlag(value);
      expect(flag).toMatchObject({ ok: true, allowWeb: true });
      expect(flag.ok && flag.warning).toContain("any public address");
      expect(flag.ok && flag.allowWebHosts).toBeFalsy();
    }
  });

  it("=false and =0 are an error that says how to turn it off", () => {
    for (const lang of ["en", "es"] as const) {
      setLang(lang);
      for (const value of ["false", "0", "False"]) {
        const flag = webAccessFlag(value);
        expect(flag.ok).toBe(false);
        expect(!flag.ok && flag.error).toContain(lang === "en" ? "leave it out" : "quítalo");
      }
    }
  });

  it("hosts web_fetch can never reach are refused by name: single labels, IP forms, private and local names", () => {
    setLang("en");
    for (const bad of ["localhost", "intranet", "169.254.169.254", "10.0.0.1", "999.999.999.999", "1.2.3", "printer.local", "app.localhost", "db.internal"]) {
      const flag = webAccessFlag(`docs.example.org,${bad}`);
      expect(flag.ok, bad).toBe(false);
      expect(!flag.ok && flag.error, bad).toContain(bad);
    }
  });

  it("public names and public IPv4 literals are accepted", () => {
    expect(webAccessFlag("api.example.com,93.184.216.34")).toEqual({ ok: true, allowWeb: false, allowWebHosts: ["api.example.com", "93.184.216.34"] });
  });
});

// Review D-R3-2: a repeated --allow-web used to keep only its last value.
describe("--allow-web given more than once", () => {
  const lang = getLang();
  afterAll(() => setLang(lang));

  it("host lists add up, in order, without duplicates (after normalising)", () => {
    expect(webAccessFlags(["a.com", "b.com"])).toEqual({ ok: true, allowWeb: false, allowWebHosts: ["a.com", "b.com"] });
    expect(webAccessFlags(["b.org,A.com", "a.com.,c.net", "B.org"])).toEqual({ ok: true, allowWeb: false, allowWebHosts: ["b.org", "a.com", "c.net"] });
  });

  it("bare (or =true, =1) anywhere means any host, with the warning", () => {
    setLang("en");
    for (const values of [[true, "a.com"], ["a.com", true], ["a.com", "true"], ["1", "b.com"]] as const) {
      const flag = webAccessFlags(values);
      expect(flag, JSON.stringify(values)).toMatchObject({ ok: true, allowWeb: true });
      expect(flag.ok && flag.warning).toContain("any public address");
      expect(flag.ok && flag.allowWebHosts).toBeFalsy();
    }
  });

  it("one bad value in any position is an error naming it", () => {
    setLang("en");
    for (const values of [["false", "a.com"], ["a.com", "0"], [true, "false"], ["a.com", "localhost"], ["10.0.0.1", "a.com"]] as const) {
      const flag = webAccessFlags(values);
      expect(flag.ok, JSON.stringify(values)).toBe(false);
    }
    const named = webAccessFlags(["a.com", "intranet"]);
    expect(!named.ok && named.error).toContain("intranet");
  });

  it("none, or a single value, reads as before", () => {
    expect(webAccessFlags([])).toEqual(webAccessFlag(undefined));
    expect(webAccessFlags(["a.com,b.org"])).toEqual(webAccessFlag("a.com,b.org"));
    expect(webAccessFlags([true])).toEqual(webAccessFlag(true));
  });
});
