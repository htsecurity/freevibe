/**
 * The gateway status every page reads (the sidebar line, Proveedores, Rutas, the model lists), polled
 * every 5 s while the tab is visible. Without a gateway token the page can still tell whether freevibe
 * answers through the public `/health`.
 */
import { hasAppSession } from "./api.js";
import { forgetGatewayToken, gatewayToken, pageToken } from "./gateway.js";
import { parseStatus, type GatewayStatus } from "./status-model.js";

const POLL_MS = 5000;
/** A status poll that takes longer than this counts as a gateway that is not responding. */
const STATUS_TIMEOUT_MS = 4000;

export interface StatusState {
  readonly status: GatewayStatus | undefined;
  readonly fetchedAt: number;
  readonly gateway: "loading" | "up" | "down";
  readonly authFailed: boolean;
  /** No gateway token in this tab: the status-based pages cannot load. */
  readonly noToken: boolean;
}

let state: StatusState = { status: undefined, fetchedAt: 0, gateway: "loading", authFailed: false, noToken: false };
let pollTimer = 0;
let retriedToken = false;
/** Set once freevibe was shut down from this page: nothing polls a stopped server again. */
let stopped = false;
const listeners: ((next: StatusState) => void)[] = [];

export function statusState(): StatusState {
  return state;
}

export function onStatus(listener: (next: StatusState) => void): void {
  listeners.push(listener);
}

function publish(next: StatusState): void {
  state = next;
  for (const listener of listeners) listener(state);
}

async function healthOnly(): Promise<StatusState> {
  try {
    const response = await fetch("/health", { cache: "no-store", signal: AbortSignal.timeout(STATUS_TIMEOUT_MS) });
    return { ...state, gateway: response.ok ? "up" : "down", noToken: true };
  } catch {
    return { ...state, gateway: "down", noToken: true };
  }
}

async function poll(): Promise<StatusState> {
  const token = await gatewayToken();
  if (token === undefined) return healthOnly();
  try {
    const response = await fetch("/api/status", { headers: { authorization: `Bearer ${token}` }, cache: "no-store", signal: AbortSignal.timeout(STATUS_TIMEOUT_MS) });
    if (response.status === 401) {
      // A rotated token: with an app session, ask for the current one once per run of failures.
      if (hasAppSession() && pageToken() === undefined && !retriedToken) {
        retriedToken = true;
        forgetGatewayToken();
        return poll();
      }
      return { ...state, gateway: "up", authFailed: true, noToken: false };
    }
    if (!response.ok) return { ...state, gateway: "down", noToken: false };
    const status = parseStatus(await response.json());
    retriedToken = false;
    return status === undefined
      ? { ...state, gateway: "down", noToken: false }
      : { status, fetchedAt: Date.now(), gateway: "up", authFailed: false, noToken: false };
  } catch {
    return { ...state, gateway: "down", noToken: false };
  }
}

export async function refreshStatus(): Promise<void> {
  if (stopped) return;
  const next = await poll();
  if (!stopped) publish(next);
}

/** After "Apagar freevibe": stops the poll for good, including one already in flight and tab-visibility wakeups. */
export function stopStatusPolling(): void {
  stopped = true;
  window.clearTimeout(pollTimer);
}

function schedule(): void {
  window.clearTimeout(pollTimer);
  if (stopped || document.visibilityState === "hidden") return;
  pollTimer = window.setTimeout(() => {
    void refreshStatus().then(schedule);
  }, POLL_MS);
}

export function startPolling(): void {
  document.addEventListener("visibilitychange", () => {
    if (stopped) return;
    if (document.visibilityState === "hidden") {
      window.clearTimeout(pollTimer);
      return;
    }
    void refreshStatus().then(schedule);
  });
  void refreshStatus().then(schedule);
}
