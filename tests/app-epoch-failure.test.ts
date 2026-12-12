/**
 * S3-R1-04 (spec §1.4 F4: "a failed bump is logged and the local note still counts"): a write-epoch bump
 * that fails reaches the run's sink (stderr for -p, a notice line in the TUI), redacted, and the tracker
 * still counts its own write.
 */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Writable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startEmbeddedGateway } from "../src/agent/gateway/embedded.js";
import { createChangeTracker } from "../src/agent/permissions/changes.js";
import type { AppState } from "../src/app/app-state.js";
import { AppController } from "../src/app/controller.js";
import { epochFailureReason, headlessEpochFailure, lateEpochFailureSink } from "../src/app/epoch-failure.js";
import { WRITE_EPOCH_COPY } from "../src/agent/service/copy-notices.js";
import { setLang } from "../src/lib/lang.js";
import { stripTerminal } from "../src/lib/sanitize.js";
import { createLineScreen } from "../src/tui/line-screen.js";
import { sharedWrites } from "../src/lib/write-epoch.js";
import { keysFor, testCatalog, testConfig } from "./helpers/fixtures.js";
import { createTempProject } from "./helpers/temp-project.js";

const SECRET = "sk-test-0123456789abcdef";
const redact = (text: string): string => text.replaceAll(SECRET, "[redacted]");

describe("a failed write-epoch bump is reported", () => {
  let base = "";
  let previousHome: string | undefined;
  beforeEach(async () => {
    base = await mkdtemp(join(tmpdir(), "fv-epoch-fail-"));
    previousHome = process.env.FREEVIBE_HOME;
    process.env.FREEVIBE_HOME = join(base, "home");
    // `locks` is a file, so the bump cannot create its folder.
    await mkdir(join(base, "home"), { recursive: true });
    await writeFile(join(base, "home", "locks"), "not a folder");
  });
  afterEach(async () => {
    if (previousHome === undefined) delete process.env.FREEVIBE_HOME;
    else process.env.FREEVIBE_HOME = previousHome;
    await rm(base, { recursive: true, force: true });
  });

  it("reaches onError while the local note still counts", async () => {
    const errors: unknown[] = [];
    const tracker = createChangeTracker({ shared: sharedWrites(base, "agent-a", "tui", { onError: (error) => { errors.push(error); } }) });
    tracker.note();
    await tracker.settled();
    expect(errors).toHaveLength(1);
    expect(tracker.writes()).toBe(1);
    expect(tracker.changed()).toBe(true);
  });

  it("-p writes one redacted line to stderr in the run's language", () => {
    setLang("es");
    const lines: string[] = [];
    headlessEpochFailure((line) => { lines.push(line); }, redact)(new Error(`EACCES ${SECRET}\u001b[31m`));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^! /u);
    expect(lines[0]).toContain(WRITE_EPOCH_COPY.failed.es.split("{r}")[0]);
    expect(lines[0]).toContain("[redacted]");
    expect(lines[0]).not.toContain(SECRET);
    expect(lines[0]).not.toContain("\u001b");
    expect(lines[0]?.endsWith("\n")).toBe(true);
    setLang("en");
  });

  it("the reason is redacted, stripped and bounded", () => {
    const reason = epochFailureReason(new Error(`${SECRET} ${"x".repeat(1000)}`), redact);
    expect(reason).not.toContain(SECRET);
    expect(reason.length).toBeLessThanOrEqual(200);
    expect(epochFailureReason("plain", redact)).toBe("plain");
  });

  it("the TUI's sink holds failures until the controller binds, then reports each once", () => {
    const sink = lateEpochFailureSink();
    sink.onError(new Error("early"));
    const seen: unknown[] = [];
    sink.bind((error) => { seen.push(error); });
    sink.onError(new Error("late"));
    expect(seen.map((error) => (error as Error).message)).toEqual(["early", "late"]);
  });
});

describe("the TUI prints a failed bump as one warning line", () => {
  it("redacts the gateway's keys and keeps the reason on one line", async () => {
    setLang("es");
    const project = await createTempProject({ "package.json": "{}" });
    const gateway = await startEmbeddedGateway({ load: async () => ({ config: testConfig(), catalog: testCatalog({ alpha: "http://127.0.0.1:9/v1", beta: "http://127.0.0.1:9/v1" }), keys: keysFor("ALPHA_API_KEY") }), usagePath: false });
    let written = "";
    const screen = createLineScreen(new PassThrough(), new Writable({ write(chunk: Buffer, _encoding, done) { written += chunk.toString(); done(); } }));
    const state: AppState = {
      trustedFolders: {}, privacyAck: true, projectModels: {}, mode: "ask", ui: "plain", thinking: false, tierPreference: "balanced",
      effort: "medium", autoAdvisor: false, autoSubtasks: false, modelTeam: true, sandboxNetwork: "offline", roleModels: {}, spanishOffered: false,
    };
    const app = new AppController({ gateway, screen, root: project.root, displayRoot: project.root, chatOnly: false, subfolder: false, state });
    try {
      app.reportEpochFailure(new Error("EACCES writes.json sk-alpha_api_key-secret-value\nsecond line"));
      // The view wraps the line at the screen width.
      const text = stripTerminal(written).replace(/\s+/gu, " ");
      expect(text).toContain("No se pudo avisar a otros agentes de freevibe de este cambio (EACCES writes.json");
      expect(text).not.toContain("sk-alpha_api_key-secret-value");
      expect(text).toContain("EACCES writes.json [redacted] second line): uno que trabaje");
    } finally {
      await app.close();
      await gateway.close();
      await project.cleanup();
      setLang("en");
    }
  });
});
