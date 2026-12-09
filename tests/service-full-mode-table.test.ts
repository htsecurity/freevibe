/**
 * T-PEND-6, service half (web spec §3.4, P54): in Full on the host each hidden-code class and each unsafe
 * safe-task flag value asks, through the shared card (both clients draw `permissionCard`), and the card
 * names its class's reason (S9a-R1-06: classify.ts adds the reason line only for a Full classification,
 * so cards in the other modes are unchanged). A hidden-code command is never grantable: its card has no
 * session option and says so.
 * The commands are the table the web renders (tests/helpers/full-mode-classes.ts,
 * tests/e2e/pending-security.spec.ts). Nothing runs: the classifier and the policy are pure.
 */
import { writeFileSync } from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { classifyCommand } from "../src/agent/permissions/classify.js";
import { createGrantStore } from "../src/agent/permissions/grants.js";
import { commandDecision } from "../src/agent/permissions/policy.js";
import { permissionCard } from "../src/agent/service/cards.js";
import type { HostExecutor } from "../src/agent/sandbox/types.js";
import type { HostToolContext, PermissionRequest, Redactor } from "../src/agent/types.js";
import { permissionPrompt } from "../src/app/views/permission-prompt.js";
import { setLang } from "../src/lib/lang.js";
import { plain, viewContext } from "./app-views-fixtures.js";
import { FULL_MODE_CASES, FULL_MODE_CONTROL, FULL_REASONS } from "./helpers/full-mode-classes.js";
import { createFullModeProject } from "./helpers/full-mode-project.js";

/** The no-grant line every hidden-code card carries (the TUI's words). */
const NO_SESSION_ES = "Esta orden no se puede permitir para toda la sesión.";

const project = createFullModeProject();
writeFileSync(path.join(project.root, "notas.txt"), "notas\n");
afterAll(() => project.cleanup());

const passthrough: Redactor = { redact: (text) => text, redactCommandOutput: (text) => text, longestSecret: 0 };
const executor: HostExecutor = { kind: "host", root: project.root, shellLabel: "bash", run: () => Promise.reject(new Error("never runs")) };
const context: HostToolContext = { root: project.root, signal: new AbortController().signal, mode: "full", outBudgetChars: 8_000, redactor: passthrough, executor };
const facts = { shell: "bash", root: project.root, projectPackages: project.packages, fullGrammar: true } as const;

describe("T-PEND-6: Full on the host asks for every class", () => {
  it.each(FULL_MODE_CASES)("$kind: $command @P54", ({ command, hidden, reason }) => {
    const classification = classifyCommand(command, facts);
    expect(classification.knownLocal).not.toBe(true);
    expect(commandDecision({ context, command, classification, grants: createGrantStore(), projectChanged: false }).kind).toBe("ask");
    const request: PermissionRequest = { kind: "command", command, cwd: ".", shell: "bash", timeoutSeconds: 120, classification, requestedBy: { provider: "alpha", model: "alpha-coder" } };
    const card = permissionCard(request);
    for (const line of classification.reasons) expect(card.body).toContainEqual(line);
    // Its class's own reason (T-PEND-6 per-class table).
    expect(card.body.map((line) => line.es)).toContain(reason);
    if (!hidden) return;
    expect(classification.runsHiddenCommand).toBe(true);
    expect(card.options.map((option) => option.value)).not.toContain("allow-session");
    expect(card.body.map((line) => line.es)).toContain(NO_SESSION_ES);
  });

  it(`control: ${FULL_MODE_CONTROL} runs unasked in Full and asks in Manual, so the rig does not just ask everything`, () => {
    const classification = classifyCommand(FULL_MODE_CONTROL, facts);
    const decide = (mode: "full" | "ask"): string => commandDecision({ context: { ...context, mode }, command: FULL_MODE_CONTROL, classification, grants: createGrantStore(), projectChanged: false }).kind;
    expect(decide("full")).toBe("run");
    expect(decide("ask")).toBe("ask");
  });

  it("the TUI's card prints the same reason line (both clients draw classification.reasons)", () => {
    setLang("es");
    const [first] = FULL_MODE_CASES;
    if (first === undefined) throw new Error("no case");
    const classification = classifyCommand(first.command, facts);
    const request: PermissionRequest = { kind: "command", command: first.command, cwd: ".", shell: "bash", timeoutSeconds: 120, classification, requestedBy: { provider: "alpha", model: "alpha-coder" } };
    const prompt = permissionPrompt(request, viewContext(120, "es", false));
    expect(plain([prompt.title, ...prompt.body]).join(" ")).toContain(first.reason);
  });

  it("outside Full the same commands get no Full reason line: those cards are unchanged", () => {
    for (const { command } of FULL_MODE_CASES) {
      const manual = classifyCommand(command, { ...facts, fullGrammar: false });
      for (const reason of Object.values(FULL_REASONS)) expect(manual.reasons.map((line) => line.es)).not.toContain(reason);
    }
  });
});
