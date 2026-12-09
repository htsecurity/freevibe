/**
 * D11: the TUI and -p mark the project and print one line when the web panel holds a related root.
 */
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { webPanelLine, webPanelLineFor } from "../src/app/presence-line.js";
import { setLang } from "../src/lib/lang.js";
import { markProject, type PresenceMarker } from "../src/lib/project-presence.js";

const marker = (client: PresenceMarker["client"], origin?: string): PresenceMarker => ({
  v: 1, pid: 1, started: "x", agentId: "aaaaaaaaaaaaaaaa", client, root: "/w/app", sandbox: false, since: 1, refreshed: 1, ...(origin ? { origin } : {}),
});

let base: string;
let previousHome: string | undefined;

beforeEach(async () => {
  setLang("es");
  base = await realpath(await mkdtemp(join(tmpdir(), "fv-presence-line-")));
  previousHome = process.env.FREEVIBE_HOME;
  process.env.FREEVIBE_HOME = join(base, "home");
  await mkdir(join(base, "app", "src"), { recursive: true });
});

afterEach(async () => {
  if (previousHome === undefined) delete process.env.FREEVIBE_HOME;
  else process.env.FREEVIBE_HOME = previousHome;
  await rm(base, { recursive: true, force: true });
});

describe("webPanelLine", () => {
  it("names the web panel's origin when a web marker holds the project", () => {
    expect(webPanelLine([marker("tui"), marker("web", "http://127.0.0.1:4141")])).toBe(
      "Este proyecto también está abierto en el panel web (http://127.0.0.1:4141). Los dos podéis cambiar los mismos archivos.",
    );
    setLang("en");
    expect(webPanelLine([marker("web")])).toBe("This project is also open in the web panel. Both can change the same files.");
  });

  it("says nothing for other terminals (two TUIs on one project keep working silently)", () => {
    expect(webPanelLine([marker("tui"), marker("headless")])).toBeUndefined();
    expect(webPanelLine([])).toBeUndefined();
  });

  it("strips terminal escapes from an origin read off disk", () => {
    expect(webPanelLine([marker("web", "http://x\u001b[2J")])).not.toContain("\u001b");
  });
});

describe("webPanelLineFor", () => {
  it("finds a web marker on an ancestor of the TUI's folder, and never the TUI's own marker", async () => {
    const tui = await markProject(join(base, "app", "src"), "tui");
    expect(await webPanelLineFor(join(base, "app", "src"), tui.agentId)).toBeUndefined();
    const web = await markProject(join(base, "app"), "web", { origin: "http://127.0.0.1:4141" });
    expect(await webPanelLineFor(join(base, "app", "src"), tui.agentId)).toContain("(http://127.0.0.1:4141)");
    await web.release();
    await tui.release();
  });
});
