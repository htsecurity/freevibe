import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * npmjs.com renders the README from the package, so every link and image has to be absolute.
 * The language switcher and the star note are part of that page.
 */

const ROOT = join(import.meta.dirname, "..");
const READMES = ["README.md", "README.es.md", "README.pt.md", "README.fr.md", "README.it.md"] as const;

function urls(text: string): string[] {
  return [...text.matchAll(/(?:href|src|srcset)="([^"]+)"|\]\(([^)\s]+)\)/g)].map((match) => match[1] ?? match[2] ?? "");
}

describe("READMEs on npm", () => {
  it("uses absolute links and images, and keeps in-page anchors", () => {
    for (const name of READMES) {
      const text = readFileSync(join(ROOT, name), "utf8");
      for (const url of urls(text)) {
        expect(url.startsWith("https://") || url.startsWith("#"), `${name} ${url}`).toBe(true);
      }
      const labels: Record<(typeof READMES)[number], string> = {
        "README.md": "<b>English</b>",
        "README.es.md": "<b>Español</b>",
        "README.pt.md": "<b>Português</b>",
        "README.fr.md": "<b>Français</b>",
        "README.it.md": "<b>Italiano</b>",
      };
      expect(text, name).toContain(labels[name]);
      for (const other of READMES) {
        if (other === name) continue;
        expect(text, name).toContain(`https://github.com/htsecurity/freevibe/blob/main/${other}`);
      }
      expect(text, name).toContain("FREEVIBE_NO_STAR_PROMPT=1");
      expect(text, name).toContain("~/.freevibe/star-prompt.json");
    }
  });

  it("asks for a star after the tagline and again at the end, in the first person", () => {
    const en = readFileSync(join(ROOT, "README.md"), "utf8");
    expect(en).toContain("⭐ <a href=\"https://github.com/htsecurity/freevibe\">Star freevibe on GitHub</a> if you like it");
    expect(en).toContain("freevibe is free and I build it on my own. If it saved you a subscription, [leave a star](https://github.com/htsecurity/freevibe) so more people find it. Bugs and ideas go to [Discussions](https://github.com/htsecurity/freevibe/discussions).");
    const es = readFileSync(join(ROOT, "README.es.md"), "utf8");
    expect(es).toContain("freevibe es gratis y lo hago yo solo. Si te ha ahorrado una suscripción, [dale una estrella](https://github.com/htsecurity/freevibe) para que lo encuentre más gente. Los fallos y las ideas van a [Discusiones](https://github.com/htsecurity/freevibe/discussions).");
    expect(es).toContain("## Apoya el proyecto");
  });
});
