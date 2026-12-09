/**
 * A browser rig for project pages (web spec §11 S5): the app plane and a real hub whose projects run
 * embedded gateways on one scripted upstream (tests/helpers/web-api.ts), with the built dist/client shell.
 * The model's tool calls wait on a gate the test opens, so a card can arrive while the user is typing.
 * HOME and FREEVIBE_HOME are a fresh temp folder; no network, no paid call.
 */
import type { Page, Request } from "@playwright/test";
import { mint } from "../helpers/app-plane.js";
import { apiRig, type ApiRig, type ApiRigOptions } from "../helpers/web-api.js";
import { chatJson } from "../helpers/fixtures.js";
import { jsonOf } from "../helpers/raw-http.js";
import { toolCall, type ChatBody, type ToolSpec } from "../helpers/web-hub.js";

export interface ProjectRig {
  readonly api: ApiRig;
  readonly origin: string;
  readonly pid: string;
  /** Lets the model's next reply out (each tool call waits for one release). */
  release(): void;
  /** Every `/answer` request the page sent. */
  readonly answers: Request[];
  close(): Promise<void>;
}

/** Tool calls answered in order, each one only after `release()`; then `final`. */
function gatedScript(calls: readonly ToolSpec[], gate: () => Promise<void>, final: string): (body: ChatBody) => Promise<Record<string, unknown>> {
  return async (body) => {
    const done = body.messages.filter(({ role }) => role === "tool").length;
    const next = calls[done];
    if (next === undefined) return chatJson(final);
    await gate();
    return toolCall(`call${done}`, next);
  };
}

export interface GatedModel {
  readonly reply: (body: ChatBody) => Promise<Record<string, unknown>>;
  /** Lets the model's next tool call out (a release before the call is kept as credit). */
  release(): void;
}

/** A scripted model whose tool calls each wait for `release()`, so a card can open when the test wants it. */
export function gatedModel(calls: readonly ToolSpec[], final = "Hecho."): GatedModel {
  const releases: Array<() => void> = [];
  let credit = 0;
  const gate = (): Promise<void> => {
    if (credit > 0) {
      credit -= 1;
      return Promise.resolve();
    }
    return new Promise((resolve) => releases.push(resolve));
  };
  return {
    reply: gatedScript(calls, gate, final),
    release() {
      const next = releases.shift();
      if (next !== undefined) next();
      else credit += 1;
    },
  };
}

export interface ProjectRigOptions {
  /** Runs before the project opens (app.json defaults such as a saved mode). */
  readonly beforeOpen?: () => Promise<void>;
  /** Opens the folder in chat-only (the refused-folder path, answered through the hub card). */
  readonly chatOnly?: boolean;
  /** Hub overrides (a slow model discovery makes a conversation switch take a while, S6-R2-01; S7: a fixed live model list for the picker). */
  readonly hub?: ApiRigOptions["hub"];
  /** Plane options (S7: fake Ollama, catalog stub). */
  readonly plane?: ApiRigOptions["plane"];
}

async function openChatOnly(api: ApiRig): Promise<string> {
  const root = await api.folder("proyectos/charla");
  const waiting = jsonOf(await api.send("POST", "/app/api/projects/open", { path: root, chatOnly: true })).data as { promptId: string };
  const hub = api.stream("/app/api/events");
  await api.send("POST", `/app/api/prompts/${waiting.promptId}/answer`, { value: "trust" });
  const opened = await hub.next((frame) => frame.e.type === "project-opened");
  hub.close();
  return String(opened.e["pid"]);
}

/**
 * S9b: a rig with a fake sandbox reports an engine (Colima), so the switch is Available rather than §7.1's
 * Unavailable; a test that sets its own features keeps them.
 */
function planeOf(options: ProjectRigOptions): ApiRigOptions["plane"] {
  if (options.hub?.openSandbox === undefined || options.plane?.features !== undefined) return options.plane;
  return { ...options.plane, features: () => Promise.resolve({ nativePicker: false, sandboxEngine: "colima", webShell: true }) };
}

export async function projectRig(page: Page, calls: readonly ToolSpec[], options: ProjectRigOptions = {}): Promise<ProjectRig> {
  const model = gatedModel(calls);
  const plane = planeOf(options);
  const api = await apiRig({
    reply: model.reply, gateway: { dashboardHtml: undefined },
    ...(options.hub !== undefined ? { hub: options.hub } : {}), ...(plane !== undefined ? { plane } : {}),
  });
  await options.beforeOpen?.();
  const pid = options.chatOnly === true ? await openChatOnly(api) : await api.openTrusted("proyectos/web");
  const origin = api.plane.origin;
  const answers: Request[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/answer")) answers.push(request);
  });
  await page.goto(`${origin}/#k=${await mint(api.plane)}`);
  await page.locator('[data-page="home"]').waitFor({ state: "visible" });
  await page.goto(`${origin}/#/p/${pid}`);
  await page.locator("#proj-prompt").waitFor({ state: "visible" });
  return {
    api, origin, pid, answers,
    release: model.release,
    close: () => api.close(),
  };
}
