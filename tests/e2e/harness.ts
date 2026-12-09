/**
 * One freevibe gateway with the app plane mounted, as `serve` runs it (web spec §11 seams): port 0 unless a
 * test needs a fixed one, a temp FREEVIBE_HOME, a scripted upstream instead of real providers (no paid
 * calls), and the gateway and plane logs and the audit file kept for the secret greps (traffic.ts). The
 * shell and modules are the built dist/client.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ServerResponse } from "node:http";
import type { Page } from "@playwright/test";
import { bootPlane, mint, type PlaneRig } from "../helpers/app-plane.js";
import { keysFor, sseChunk, testConfig, type MockRequest } from "../helpers/fixtures.js";
import { updateConfig, type UserConfig } from "../../src/lib/config.js";
import type { AdminOptions } from "../../src/web/admin.js";
import { createGatewayTokenHolder } from "../../src/web/token-holder.js";

export { launchFromDaemon, launchWithCli, type Launch } from "./cli-launch.js";
export { recordTraffic, type Traffic } from "./traffic.js";

export interface RigSecrets {
  readonly mintSecret: string;
  readonly gatewayToken: string;
  /** The values behind ALPHA/BETA/GAMMA_API_KEY (helpers/fixtures keysFor). */
  readonly providerKeys: readonly string[];
}

export interface AppRig extends PlaneRig {
  /** The temp FREEVIBE_HOME of this rig. */
  readonly home: string;
  readonly secrets: RigSecrets;
  /** Every line the gateway and the plane logged. */
  readonly logs: readonly string[];
  /** The lines of the plane's audit file (app-audit.jsonl). */
  auditLines(): readonly string[];
  /** The gateway token now (it changes when the page rotates it, F11). */
  currentGatewayToken(): string;
  /** A fresh launch code (what `freevibe web` hands the browser). */
  code(): Promise<string>;
}

export interface AppOptions {
  /** A fixed port, for the tests that plant a server on it first; default 0. */
  readonly port?: number;
  readonly config?: Partial<UserConfig>;
  /** S8: the admin services (providers, keys, settings, Sistema); absent → those routes 404, as in S4. */
  readonly admin?: AdminOptions;
}

const STEP_MS = 40;
const SLOW_STEP_MS = 400;
/** A prompt with "anidada" gets two lines quoted this deep (S4-R2-01: 25 levels hung WebKit before the cap). */
export const NESTED_QUOTE_DEPTH = 30;
/** A prompt with "lista profunda" gets a list this deep (S4-R3-02: 700 levels crashed the Chromium tab before the cap). */
export const NESTED_LIST_DEPTH = 800;
const DEEP_LIST_CHUNKS = 64;
/** A prompt with "énfasis pegado" gets this many adjacent emphasis elements with no space (S4-R3-05). */
export const ADJACENT_EMPHASIS = 5_000;

function deepList(): string {
  return Array.from({ length: NESTED_LIST_DEPTH }, (_, level) => `${" ".repeat(level)}- nivel ${level}`).join("\n");
}

/** The reply in stream chunks: word by word, or a deep list in a few large chunks. */
function chunksOf(text: string, deep: boolean): string[] {
  if (!deep) return text.split(/(?<= )/);
  const size = Math.ceil(text.length / DEEP_LIST_CHUNKS);
  return Array.from({ length: DEEP_LIST_CHUNKS }, (_, index) => text.slice(index * size, (index + 1) * size));
}
const PROVIDER_KEYS = keysFor("ALPHA_API_KEY", "BETA_API_KEY", "GAMMA_API_KEY");

function lastUserText(req: MockRequest): string {
  const messages = Array.isArray(req.body.messages) ? (req.body.messages as { role?: unknown; content?: unknown }[]) : [];
  const last = messages.filter((message) => message.role === "user").at(-1);
  return typeof last?.content === "string" ? last.content : "";
}

/**
 * Streams "Respuesta de <model> a: <prompt>" in a few chunks; a prompt with "lento" streams slowly, and one
 * with "markdown" gets formatted text with a link to the app's own origin (which must stay text, SC-10), and
 * one with "anidada" gets deeply nested quotes.
 */
const scriptedReply = (origin: () => string) => async (req: MockRequest, res: ServerResponse): Promise<void> => {
  const prompt = lastUserText(req);
  const model = typeof req.body.model === "string" ? req.body.model : "?";
  const slow = prompt.includes("lento");
  const deep = prompt.includes("lista profunda");
  const text = deep ? deepList() : prompt.includes("énfasis pegado") ? `${"*_".repeat(ADJACENT_EMPHASIS)}x${"_*".repeat(ADJACENT_EMPHASIS)}` : prompt.includes("markdown")
    ? "## Título\n\n- uno\n- **dos**\n\n```js\nconst a = 1;\n```\n\n[enlace](https://example.com) y [panel](" + origin() + "/#/entrar)\n\n[https://banco.es/login](https://evil.example/phish)"
    : prompt.includes("anidada")
      ? `${">".repeat(NESTED_QUOTE_DEPTH)} fondo de la cita\n${">".repeat(NESTED_QUOTE_DEPTH)} segunda línea`
      : `Respuesta de ${model} a: ${prompt}`;
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
  const words = chunksOf(text, deep);
  const steps = slow ? 12 : words.length;
  for (let index = 0; index < steps; index += 1) {
    if (res.destroyed) return;
    res.write(sseChunk(slow ? `${index} ` : words[index] ?? ""));
    await new Promise((resolve) => setTimeout(resolve, slow ? SLOW_STEP_MS : STEP_MS));
  }
  res.write(`data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\n`);
  res.end("data: [DONE]\n\n");
};

function readLines(file: string): readonly string[] {
  try {
    return readFileSync(file, "utf8").split("\n").filter((line) => line.length > 0);
  } catch {
    return [];
  }
}

export async function startApp(options: AppOptions = {}): Promise<AppRig> {
  const home = mkdtempSync(join(tmpdir(), "fv-e2e-home-"));
  const previousHome = process.env.FREEVIBE_HOME;
  process.env.FREEVIBE_HOME = home;
  const auditFile = join(home, "app-audit.jsonl");
  const logs: string[] = [];
  const log = (line: string): void => {
    logs.push(line);
  };
  const providerKeys = Object.values(PROVIDER_KEYS).map((key) => key.value);
  const config = testConfig({ port: options.port ?? 0, ...options.config });
  // As serve wires it: one live token for /v1 and the plane; a rotation saves config.json in the temp home.
  // Unlike serve it does not follow config.json (savedTokenReader, S4-R2-02): this config is never written
  // there, so the first saved setting would mint a different token.
  const tokens = createGatewayTokenHolder(config.token, async (token) => void (await updateConfig({ token })));
  const rig = await bootPlane(
    auditFile,
    { log, extraSecrets: () => providerKeys, runDir: join(home, "run"), gatewayToken: tokens.current, rotateGatewayToken: tokens.rotate, ...(options.admin !== undefined ? { admin: options.admin } : {}) },
    { dashboardHtml: undefined, config, log, keys: PROVIDER_KEYS, gatewayToken: tokens.current },
  );
  rig.upstream.setHandler(scriptedReply(() => rig.origin));
  return {
    ...rig,
    home,
    secrets: { mintSecret: rig.plane.auth.mintSecret, gatewayToken: config.token, providerKeys },
    logs,
    auditLines: () => readLines(auditFile),
    currentGatewayToken: tokens.current,
    code: () => mint(rig),
    close: async () => {
      await rig.close();
      if (previousHome === undefined) delete process.env.FREEVIBE_HOME;
      else process.env.FREEVIBE_HOME = previousHome;
      rmSync(home, { recursive: true, force: true });
    },
  };
}

/** Signs `page` in through the launch URL, as `freevibe web` does, and waits for the home page. */
export async function signInPage(page: Page, rig: AppRig, hash = "#/"): Promise<void> {
  await page.goto(`${rig.origin}/#k=${await rig.code()}`);
  await page.locator('[data-page="home"]').waitFor({ state: "visible" });
  if (hash !== "#/") await page.goto(`${rig.origin}/${hash}`);
}
