/**
 * The project home's welcome card (web spec §5.5 "Project with no conversations", P14): the terminal
 * welcome's facts as rows (version, folder and git branch, mode, model, ready providers, the local model,
 * AGENTS.md files, roles, where it runs, effort, the spending cap, the last conversation under 24 h).
 * Text only, in text nodes (the wire shape is checked by wire-check.ts welcomeOf).
 */
import { el } from "../dom.js";
import { formatDuration } from "../format.js";
import { t } from "../i18n.js";
import type { MessageKey } from "../i18n-strings.js";
import type { WelcomeWire } from "../../src/web/protocol.js";
import { EFFORT_KEYS, MODE_KEYS, ROUTE_KEYS } from "./labels.js";
import { revealText } from "./reveal.js";

const FIRST_PROMPT_MAX = 120;

type Row = readonly [MessageKey, string];

function modelText(w: WelcomeWire): string {
  if (w.noModel === true) return t("ctlNoModel");
  const route = ROUTE_KEYS[w.model];
  const name = route !== undefined ? t(route) : w.modelName ?? w.model;
  return w.free === true ? `${name} · ${t("modelFree")}` : name;
}

function folderText(w: WelcomeWire): string {
  const git = w.git ? (w.branch !== undefined ? t("welcomeBranch", { b: w.branch }) : t("welcomeGit")) : t("welcomeNoGit");
  return [w.folder, git, w.subfolder ? t("welcomeSubfolder") : undefined].filter((part): part is string => part !== undefined).join(" · ");
}

function whereText(w: WelcomeWire): string {
  if (w.sandbox === undefined) return t("locHost");
  return t(w.sandbox === "online" ? "locSandboxOnline" : "locSandboxOffline");
}

function rowsOf(w: WelcomeWire): Row[] {
  const ready = w.ready.map((provider) => (provider.keyless ? `${provider.name} (${t("welcomeKeyless")})` : provider.name)).join(", ");
  const roles = [w.roles.architect !== undefined ? t("welcomeArchitect", { m: w.roles.architect }) : undefined, w.roles.advisor !== undefined ? t("welcomeAdvisor", { m: w.roles.advisor }) : undefined]
    .filter((part): part is string => part !== undefined).join(" · ");
  const rows: (Row | undefined)[] = [
    ["welcomeFolder", folderText(w)],
    ["ctlMode", t(MODE_KEYS[w.mode])],
    ["ctlModel", modelText(w)],
    ["ctlWhere", whereText(w)],
    w.effort !== undefined ? ["ctlEffort", t(EFFORT_KEYS[w.effort])] : undefined,
    ["welcomeReady", ready === "" ? t("welcomeNoneReady") : ready],
    w.local !== undefined ? ["welcomeLocal", w.local.contextTokens !== undefined ? t("welcomeLocalCtx", { m: w.local.model, n: w.local.contextTokens }) : w.local.model] : undefined,
    w.instructions.length > 0 ? ["welcomeInstructions", w.instructions.join(", ")] : undefined,
    roles !== "" ? ["welcomeRoles", roles] : undefined,
    w.budgetUsd !== undefined ? ["welcomeBudget", `$${w.budgetUsd.toFixed(2)}`] : undefined,
  ];
  return rows.filter((row): row is Row => row !== undefined);
}

function lastNode(last: NonNullable<WelcomeWire["lastSession"]>): HTMLElement {
  const prompt = revealText(last.firstPrompt);
  const cut = prompt.length > FIRST_PROMPT_MAX ? `${prompt.slice(0, FIRST_PROMPT_MAX - 1)}…` : prompt;
  return el("p", { className: "welcome-last", text: t("welcomeLast", { a: formatDuration(last.ageMs, t), p: cut }) });
}

function continueNode(onContinue: () => void): HTMLElement {
  const button = el("button", { type: "button", className: "btn", id: "proj-continue", text: t("welcomeContinue") });
  button.addEventListener("click", onContinue);
  return button;
}

/** The card; `onContinue` is "Continuar la última conversación" (shown with a last session). */
export function welcomeNode(w: WelcomeWire, onContinue: () => void): HTMLElement {
  const rows = rowsOf(w).map(([key, value]) => el("div", { className: "welcome-row" }, [el("dt", { text: t(key) }), el("dd", { text: revealText(value) })]));
  return el("div", { className: "welcome-card" }, [
    el("dl", { className: "welcome-facts" }, rows.slice(0, 4)),
    el("details", { className: "welcome-details" }, [
      el("summary", { text: t("welcomeDetails") }),
      el("dl", { className: "welcome-facts" }, rows.slice(4)),
      el("p", { className: "welcome-version", text: `freevibe ${w.version}` }),
    ]),
    // R2: no free model was ready with the team off; a typed message opens the picker instead of being sent.
    w.noModel === true ? el("p", { className: "welcome-last", id: "welcome-no-model", text: t("noFreeModel") }) : null,
    // Once, after an upgrade kept a customised model team on (the server clears the flag once it sent this).
    w.teamKept === true ? el("p", { className: "welcome-last", id: "welcome-team-kept", text: t("teamKept") }) : null,
    w.lastSession !== undefined ? lastNode(w.lastSession) : null,
    w.lastSession !== undefined ? continueNode(onContinue) : null,
  ]);
}
