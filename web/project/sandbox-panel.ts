/**
 * The sandbox panel (drawer, web spec §7.2, P56, P59–P63, P66) and the security panel the location chip
 * opens (P67), in one side sheet (a bottom sheet on a phone) beside the session panel:
 *  - sandbox: status (on/off, network, tier and grade, VM, engine) from `GET /sandbox` and
 *    `/sandbox/availability`; "Internet en el sandbox" (the switch's own live, fail-closed change);
 *    "Cambios en la copia" from `GET /sandbox/diff` (40 + "n más", each with its §7.5 review group) with
 *    Revisar y aplicar and Empezar de cero; "Ejecutar en el sandbox" and "Repetir: <último comando>";
 *    Avanzado: "Apagar la VM" (the hub's `confirm/vm-stop`, drawn here) and what the sandbox isolates;
 *  - security: the TUI's /seguridad facts for the host or the open sandbox (`GET /security`), a link to
 *    Privacidad and to the sandbox panel.
 * Every value is the server's; text goes in text nodes only; colours are theme tokens (sandbox.css).
 */
import { planeGet, planePost } from "../api.js";
import { byId, el } from "../dom.js";
import { checks } from "../envelope.js";
import { localized, t } from "../i18n.js";
import type { MessageKey } from "../i18n-strings.js";
import type { SandboxAvailabilityWire, SandboxDiffEntryWire, SandboxDiffWire, SandboxStateWire } from "../../src/web/sandbox-wire.js";
import { confirmThrough } from "../views/confirm-flow.js";
import { revealText } from "./reveal.js";
import { availabilityOf, execAcceptedOf, securityOf, type SecurityView } from "./sandbox-model.js";
import { isRecord } from "./wire-check.js";

export type PanelView = "sandbox" | "security";

export interface SandboxPanelDeps {
  readonly pid: () => string | undefined;
  readonly state: () => SandboxStateWire | undefined;
  readonly notify: (text: string | undefined, tone?: "info" | "warn" | "error") => void;
  /** The switch's own actions (the same requests as its menu). */
  readonly act: (action: "apply" | "reset") => Promise<void>;
  readonly setNetwork: (network: "online" | "offline") => Promise<void>;
  /** The panel learnt something the switch should re-read (a command entered the sandbox, the VM stopped). */
  readonly refresh: () => Promise<void>;
}

export interface SandboxPanel {
  open(view: PanelView): void;
  close(): void;
  isOpen(): boolean;
  /** The switch's state changed: the open panel redraws (and re-reads its list). */
  render(): void;
}

const GROUP_KEYS: Readonly<Record<string, MessageKey>> = { blocked: "sbxGroupBlocked", flagged: "sbxGroupFlagged", code: "sbxGroupCode", media: "sbxGroupMedia", deleted: "sbxGroupDeleted" };
const KIND_KEYS: Readonly<Record<string, MessageKey>> = { added: "sbxKindAdded", modified: "sbxKindModified", deleted: "sbxKindDeleted" };
const VM_KEYS: Readonly<Record<string, MessageKey>> = { running: "sbxVmRunning", stopped: "sbxVmStopped", "not-initialized": "sbxVmNotInit", unavailable: "sbxVmUnavailable" };

export function diffOf(value: unknown): SandboxDiffWire | undefined {
  if (!isRecord(value) || typeof value.total !== "number" || !Number.isSafeInteger(value.total) || value.total < 0 || !Array.isArray(value.entries)) return undefined;
  const entries = value.entries.flatMap((raw: unknown): SandboxDiffEntryWire[] => {
    if (!isRecord(raw) || typeof raw.path !== "string" || typeof raw.bytes !== "number") return [];
    if (raw.kind !== "added" && raw.kind !== "modified" && raw.kind !== "deleted") return [];
    const group = raw.group === "blocked" || raw.group === "flagged" || raw.group === "code" || raw.group === "media" || raw.group === "deleted" ? raw.group : undefined;
    const preview = group === "media" && typeof raw.preview === "string" && /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/u.test(raw.preview) ? raw.preview : undefined;
    return [{ ...(preview ? { preview } : {}), path: raw.path, kind: raw.kind, bytes: raw.bytes, ...(group !== undefined ? { group } : {}) }];
  });
  return { entries, total: value.total };
}

const fact = (label: MessageKey, value: string, tone?: string): HTMLElement =>
  el("div", { className: "sbx-fact", ...(tone !== undefined ? { dataset: { tone } } : {}) }, [el("dt", { text: t(label) }), el("dd", { text: value })]);

const section = (title: MessageKey, children: readonly (Node | null)[]): HTMLElement =>
  el("section", { className: "sbx-sec" }, [el("h3", { className: "sbx-sec-title", text: t(title) }), ...children]);

export function createSandboxPanel(deps: SandboxPanelDeps): SandboxPanel {
  const root = byId("sbx-panel", HTMLElement);
  const title = byId("sbx-panel-title", HTMLElement);
  const body = byId("sbx-panel-body", HTMLElement);
  let view: PanelView | undefined;
  let returnTo: HTMLElement | undefined;
  let availability: SandboxAvailabilityWire | undefined;
  let diff: SandboxDiffWire | undefined;
  let security: SecurityView | undefined;
  let generation = 0;
  /** "Avanzado" stays as the user left it across redraws (the VM card answers, then the panel refreshes). */
  let advancedOpen = false;
  // One field for the panel's life: a redraw (the facts arriving, a refresh) keeps what is being typed.
  const execInput = el("input", { type: "text", className: "text-input", id: "sbx-exec-input", maxlength: "8000", autocomplete: "off", spellcheck: "false", placeholder: t("sbxExecPh"), "aria-label": t("sbxExec") });
  // The "Apagar la VM" card's host lives as long as the panel too: a redraw while it asks keeps the card (S9B-R1-06).
  const vmCard = el("div", { className: "sbx-confirm", id: "sbx-vm-card" });

  const base = (): string => `/app/api/projects/${deps.pid() ?? ""}`;

  async function load(): Promise<void> {
    const mine = ++generation;
    const state = deps.state();
    const [avail, changes, sec] = await Promise.all([
      planeGet("/app/api/sandbox/availability", availabilityOf),
      state?.on === true ? planeGet(`${base()}/sandbox/diff`, diffOf) : Promise.resolve(undefined),
      planeGet(`${base()}/security`, securityOf),
    ]);
    if (mine !== generation) return;
    availability = avail.ok ? avail.data : undefined;
    diff = changes?.ok === true ? changes.data : undefined;
    security = sec.ok ? sec.data : undefined;
    draw();
  }

  function statusNode(state: SandboxStateWire | undefined): HTMLElement {
    const status = state === undefined ? t("sbxLoadFailed") : state.opening ? t("sbxStatusOpening") : state.on ? t("sbxStatusOn") : t("sbxStatusOff");
    const facts = [fact("sbxStatus", status, state?.on === true ? "ok" : "host")];
    if (state?.on === true) {
      facts.push(fact("sbxNetwork", t(state.network === "online" ? "sbxNetOnline" : "sbxNetOffline")));
      if (state.tier !== undefined) facts.push(fact("sbxIsolation", t("sbxIsolationValue", { t: state.tier, g: state.grade ?? "" })));
    }
    if (availability !== undefined) {
      facts.push(fact("sbxVm", t(VM_KEYS[availability.vm] ?? "sbxVmUnavailable")));
      facts.push(fact("sbxEngine", availability.engine === "none" ? t("sbxEngineNone") : availability.engine));
    }
    return el("dl", { className: "sbx-facts", id: "sbx-status" }, facts);
  }

  function networkNode(state: SandboxStateWire | undefined): HTMLElement {
    const input = el("input", { type: "checkbox", role: "switch", id: "sbx-net", className: "sbx-net-input" });
    input.checked = state?.network === "online";
    input.disabled = state?.on !== true;
    input.addEventListener("change", () => {
      input.disabled = true;
      void deps.setNetwork(input.checked ? "online" : "offline").finally(() => void load());
    });
    return el("label", { className: "sbx-net", for: "sbx-net" }, [input, el("span", { text: t("sbxInternet") })]);
  }

  function changeRow(entry: SandboxDiffEntryWire): HTMLElement {
    const group = entry.group !== undefined ? GROUP_KEYS[entry.group] : undefined;
    return el("li", { className: "sbx-change", dataset: { kind: entry.kind, ...(entry.group !== undefined ? { group: entry.group } : {}) } }, [
      el("code", { className: "sbx-change-path", text: revealText(entry.path) }),
      el("span", { className: "sbx-change-meta", text: `${t(KIND_KEYS[entry.kind] ?? "sbxKindModified")} · ${entry.bytes.toLocaleString()} B` }),
      group !== undefined ? el("span", { className: "sbx-chip", dataset: { group: entry.group ?? "" }, text: t(group) }) : null,
    ]);
  }

  function changesNode(state: SandboxStateWire | undefined): HTMLElement {
    const on = state?.on === true;
    const list = !on ? el("p", { className: "tp-note", text: t("sbxChangesOff") })
      : diff === undefined ? el("p", { className: "tp-note", text: t("panelLoading") })
        : diff.total === 0 ? el("p", { className: "tp-note", text: t("sbxChangesNone") })
          : el("ul", { className: "tp-list sbx-changes", id: "sbx-changes" }, [
            ...diff.entries.map(changeRow),
            diff.total > diff.entries.length ? el("li", { className: "tp-note sbx-more", text: t("sbxChangesMore", { n: diff.total - diff.entries.length }) }) : null,
          ]);
    const apply = el("button", { type: "button", className: "btn btn-primary", id: "sbx-apply", text: t("sbxApply") });
    apply.disabled = !on;
    apply.addEventListener("click", () => void deps.act("apply"));
    const reset = el("button", { type: "button", className: "btn btn-ghost", id: "sbx-reset", text: t("sbxReset") });
    reset.disabled = !on && state?.existingCopy !== true;
    reset.addEventListener("click", () => void deps.act("reset"));
    return section("sbxChanges", [list, el("div", { className: "tp-actions" }, [apply, reset])]);
  }

  /** Sends exec or rerun; `accepted` runs only on a 202 (a refusal keeps what was typed, S9B-R1-08). */
  async function run(path: string, payload: unknown, accepted?: () => void): Promise<void> {
    const result = await planePost(`${base()}/sandbox/${path}`, payload, execAcceptedOf);
    if (!result.ok) {
      deps.notify(t("whereFailed", { r: result.message !== undefined ? localized(result.message) : t("pickerFailed") }), "error");
      return;
    }
    accepted?.();
    await deps.refresh();
  }

  function execNode(state: SandboxStateWire | undefined): HTMLElement {
    const input = execInput;
    input.placeholder = t("sbxExecPh");
    input.setAttribute("aria-label", t("sbxExec"));
    const go = el("button", { type: "submit", className: "btn btn-primary", id: "sbx-exec-run", text: t("sbxExecRun") });
    const form = el("form", { className: "sbx-exec", novalidate: true }, [input, go]);
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const command = input.value.trim();
      if (command === "") return;
      void run("exec", { command }, () => {
        if (input.value.trim() === command) input.value = "";
      });
    });
    const last = state?.lastCommand;
    const rerun = el("button", { type: "button", className: "btn btn-ghost sbx-rerun", id: "sbx-rerun" }, [
      el("span", { className: "sbx-rerun-text", text: last !== undefined ? t("sbxRerun", { c: last }) : t("sbxRerunNone") }),
    ]);
    // A long command is clamped by sandbox.css; the whole of it stays in the tooltip (S9B-R1-05).
    if (last !== undefined) rerun.title = last;
    rerun.disabled = last === undefined;
    rerun.addEventListener("click", () => void run("rerun", {}));
    return section("sbxExec", [form, el("p", { className: "tp-sub", text: t("sbxExecNote") }), rerun]);
  }

  function advancedNode(): HTMLElement {
    const host = vmCard;
    const stop = el("button", { type: "button", className: "btn btn-danger", id: "sbx-vm-stop", text: t("sbxVmStop") });
    stop.addEventListener("click", () => {
      void confirmThrough(planePost("/app/api/sandbox/vm/stop", {}, checks.consent), host, "sbx-vm-card-title").then(() => deps.refresh()).then(() => load());
    });
    const details = el("details", { className: "sbx-advanced" }, [
      el("summary", { text: t("sbxAdvanced") }),
      stop,
      host,
      el("h4", { className: "sbx-sec-title", text: t("sbxIsolates") }),
      el("ul", { className: "sbx-isolates" }, (["sbxIsolatesCopy", "sbxIsolatesLimits", "sbxIsolatesNet"] as const).map((key) => el("li", { text: t(key) }))),
    ]);
    details.open = advancedOpen;
    details.addEventListener("toggle", () => { advancedOpen = details.open; });
    return details;
  }

  function securityNodes(): readonly HTMLElement[] {
    const facts: [MessageKey, string, string?][] = security === undefined ? []
      : security.kind === "host"
        ? [["secCommands", t("secCommandsHost")], ["secSecrets", t("secSecretsHost")], ["secFix", t("secFixHost")]]
        : [
          ["secIsolation", t("sbxIsolationValue", { t: security.tier, g: security.grade }), "ok"],
          ["secNetwork", t(security.network === "bridge" ? "secNetOnline" : "secNetOffline"), security.network === "bridge" ? "warn" : "ok"],
          ["secCopy", t("secCopyText")], ["secLimits", t("secLimitsText")], ["secChanges", t("secChangesText")],
        ];
    const warn = security?.kind === "host" ? el("p", { className: "sbx-warn", id: "sec-host-warn", text: t("secHostWarn") }) : null;
    const open = el("button", { type: "button", className: "btn btn-ghost", id: "sec-open-sandbox", text: t("secOpenSandbox") });
    open.addEventListener("click", () => show("sandbox"));
    return [
      ...(warn !== null ? [warn] : []),
      security === undefined ? el("p", { className: "tp-note", text: t("panelLoading") }) : el("dl", { className: "sbx-facts", id: "sec-facts" }, facts.map(([label, value, tone]) => fact(label, value, tone))),
      el("p", { className: "tp-sub" }, [el("span", { text: `${t("secData")}: ` }), el("a", { className: "link-btn", id: "sec-privacy", href: "#/ajustes/privacidad", text: t("secDataLink") })]),
      open,
    ];
  }

  function draw(): void {
    if (view === undefined) return;
    const state = deps.state();
    root.dataset.view = view;
    if (view === "security") {
      title.textContent = t("secTitle");
      body.replaceChildren(...securityNodes());
      return;
    }
    title.textContent = t("sbxPanelTitle");
    const typing = document.activeElement === execInput;
    body.replaceChildren(statusNode(state), networkNode(state), changesNode(state), execNode(state), advancedNode());
    if (typing) execInput.focus();
  }

  function show(next: PanelView): void {
    if (view === undefined) returnTo = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
    view = next;
    root.hidden = false;
    root.closest(".page-project")?.toggleAttribute("data-panel-open", true);
    draw();
    title.focus();
    void load();
  }

  function close(): void {
    if (view === undefined) return;
    view = undefined;
    generation += 1;
    root.hidden = true;
    root.closest(".page-project")?.toggleAttribute("data-panel-open", false);
    body.replaceChildren();
    execInput.value = "";
    const back = returnTo;
    returnTo = undefined;
    if (back !== undefined && back.isConnected && back.closest("[hidden]") === null) back.focus();
  }

  byId("sbx-panel-close", HTMLButtonElement).addEventListener("click", close);
  root.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    event.preventDefault();
    event.stopPropagation();
    close();
  });

  return {
    open: show,
    close,
    isOpen: () => view !== undefined,
    render() {
      if (view === undefined) return;
      // The exec field is one element for the panel's life and draw() refocuses it, so a redraw keeps what is
      // typed; the facts and Repetir follow every change, even with focus in the field (S9B-R1-02).
      void load();
    },
  };
}
