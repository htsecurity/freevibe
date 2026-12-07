import { describe, expect, it } from "vitest";
import { createHostGrants, DOCS_HOSTS, isDocsHost, normalizeHost, parseAllowWebHosts } from "../src/agent/tools/web-hosts.js";

describe("web_fetch docs/registry allowlist", () => {
  it("allows each listed host and its subdomains", () => {
    for (const host of ["developer.mozilla.org", "docs.python.org", "nodejs.org", "registry.npmjs.org", "www.npmjs.com", "pypi.org", "docs.rs", "crates.io", "pkg.go.dev", "www.typescriptlang.org", "typescriptlang.org", "react.dev", "nextjs.org"]) {
      expect(isDocsHost(host), host).toBe(true);
    }
    expect(isDocsHost("es.react.dev")).toBe(true);
    expect(isDocsHost("NodeJS.org.")).toBe(true);
  });

  it("matches on a dot boundary only, never a look-alike suffix or prefix", () => {
    for (const host of ["evilnodejs.org", "nodejs.org.evil.com", "react.dev-evil.com", "xpypi.org", "pypi.org.attacker.example"]) {
      expect(isDocsHost(host), host).toBe(false);
    }
  });

  it("holds no user-content host (no GitHub raw or gist, no pastebins)", () => {
    for (const host of ["github.com", "raw.githubusercontent.com", "gist.github.com", "gist.githubusercontent.com", "pastebin.com", "attacker.example"]) {
      expect(isDocsHost(host), host).toBe(false);
    }
    expect(DOCS_HOSTS.every((host) => host === normalizeHost(host))).toBe(true);
  });
});

describe("session host grants", () => {
  it("cover the exact host only, not its parent or siblings", () => {
    const grants = createHostGrants();
    grants.add("api.example.com");
    expect(grants.has("api.example.com")).toBe(true);
    expect(grants.has("API.example.com.")).toBe(true);
    expect(grants.has("example.com")).toBe(false);
    expect(grants.has("x.api.example.com")).toBe(false);
    grants.clear();
    expect(grants.has("api.example.com")).toBe(false);
  });
});

describe("--allow-web=<hosts>", () => {
  it("parses a comma list into normalized exact hosts", () => {
    expect(parseAllowWebHosts("Example.com, api.test.dev ,")).toEqual({ ok: true, hosts: ["example.com", "api.test.dev"] });
  });

  it("refuses an empty list, URLs, paths, ports and wildcards", () => {
    for (const raw of ["", " , ", "https://example.com", "example.com/path", "example.com:8080", "*.example.com", "exa mple.com"]) {
      expect(parseAllowWebHosts(raw).ok, raw).toBe(false);
    }
  });
});
