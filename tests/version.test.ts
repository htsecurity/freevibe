import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { docTitleOf, displayVersion } from "../web/doc-title.js";
import { VERSION } from "../src/version.js";

describe("version", () => {
  it("uses the release name on desktop and preserves patch information", () => {
    expect(displayVersion("0.7.0")).toBe("0.7");
    expect(displayVersion("0.7.1")).toBe("0.7.1");
    expect(docTitleOf("Club","Inicio","0.7.1")).toBe("Club · FreeVibe 0.7.1");
    expect(displayVersion("0.6.2")).toBe("0.6.2");
    expect(displayVersion("0.7.0-beta.1")).toBe("0.7.0-beta.1");
    expect(docTitleOf("Club", "Inicio", "0.7.0")).toBe("Club · FreeVibe 0.7");
    expect(docTitleOf(undefined, "Home", "0.7.0")).toBe("FreeVibe 0.7");
    expect(docTitleOf("My project", "Home")).toBe("My project · freevibe");
  });

  it("matches package.json", async () => {
    const pkg = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8")) as { version: string };
    expect(VERSION).toBe(pkg.version);
  });
});
