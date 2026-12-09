/**
 * T-PEND-1, IDN fixtures (web spec §3.4 web_fetch row, F8): `dоcs.python.org` with a Cyrillic "о" is keyed
 * as its punycode host, never matches the docs allowlist, and its card (both clients) shows the Unicode
 * form with a warning and offers no session option; a forged session answer counts once. A plain host
 * keeps its session option, which names the exact host only. The whole address, a 3 KB query included,
 * is on the TUI card.
 */
import { afterAll, describe, expect, it } from "vitest";
import { createChangeTracker } from "../src/agent/permissions/changes.js";
import { createGrantStore } from "../src/agent/permissions/grants.js";
import { isIdnHost, offeredPermissionValues } from "../src/agent/permissions/prompt-rules.js";
import { applySessionAnswer } from "../src/agent/permissions/session-answer.js";
import { isDocsHost, normalizeHost } from "../src/agent/tools/web-hosts.js";
import { permissionCard } from "../src/agent/service/cards.js";
import type { PermissionRequest } from "../src/agent/types.js";
import type { ViewContext } from "../src/app/views/format.js";
import { permissionPrompt } from "../src/app/views/permission-prompt.js";
import { getLang, setLang } from "../src/lib/lang.js";
import { createTheme } from "../src/tui/theme.js";
import { NOW, ORIGIN, plain, ZONE } from "./app-views-fixtures.js";

const initialLang = getLang();
afterAll(() => setLang(initialLang));

const LOOK_ALIKE = "https://dоcs.python.org/3/library/os.html";
const request = (address: string): PermissionRequest => {
  const url = new URL(address);
  return { kind: "web", tool: "web_fetch", url: url.href, host: normalizeHost(url.hostname), requestedBy: ORIGIN };
};

const context = (): ViewContext => {
  setLang("es");
  return { theme: createTheme({ color: false, ascii: false }), width: 400, now: NOW, timeZone: ZONE };
};

describe("an IDN host (F8)", () => {
  const idn = request(LOOK_ALIKE);

  it("is keyed as punycode and never matches the docs allowlist", () => {
    if (idn.kind !== "web") throw new Error("fixture");
    expect(idn.host.startsWith("xn--")).toBe(true);
    expect(isIdnHost(idn.host)).toBe(true);
    expect(isDocsHost(idn.host)).toBe(false);
    expect(isDocsHost("docs.python.org")).toBe(true);
  });

  it("warns with the Unicode form and offers no session option, in the card and the TUI", () => {
    const card = permissionCard(idn);
    expect(card.options.map((option) => option.value)).toEqual(["deny", "allow"]);
    expect(offeredPermissionValues(idn)).not.toContain("allow-session");
    const warning = card.body.find((line) => line.es.includes("otros alfabetos"));
    expect(warning?.es).toContain("dоcs.python.org");
    expect(warning?.en).toContain("other alphabets");

    const prompt = permissionPrompt(idn, context(), { layout: "full" });
    expect(prompt.options.map((option) => option.value)).toEqual(["deny", "allow"]);
    expect(plain(prompt.body).join(" ")).toContain("Esta dirección usa letras de otros alfabetos (dоcs.python.org)");
  });

  it("a forged session answer counts once and stores no grant", () => {
    const deps = { mode: () => "ask" as const, raiseToAutoEdit: () => undefined, changes: createChangeTracker(), grants: createGrantStore() };
    expect(applySessionAnswer(idn, deps)).toBe("once");
    expect(deps.grants.list()).toEqual([]);
  });
});

describe("a plain host", () => {
  it("keeps the session option, naming the exact host; a longer look-alike is another host", () => {
    const docs = request("https://docs.python.org/3/");
    const card = permissionCard(docs);
    expect(card.options.map((option) => option.value)).toEqual(["deny", "allow", "allow-session"]);
    expect(card.options[2]?.label.es).toBe("Sí para docs.python.org durante esta sesión");
    expect(card.body.some((line) => line.es.includes("otros alfabetos"))).toBe(false);
    const lookAlike = request("https://docs.python.org.evil.example/");
    expect(lookAlike.kind === "web" && lookAlike.host).toBe("docs.python.org.evil.example");
    expect(isDocsHost("docs.python.org.evil.example")).toBe(false);
  });

  it("shows the whole address on the card, a 3 KB query included", () => {
    const long = request(`https://example.org/search?q=${"a".repeat(3_000)}`);
    const prompt = permissionPrompt(long, context(), { layout: "full" });
    expect(plain(prompt.body).join("")).toContain("a".repeat(3_000));
  });
});
