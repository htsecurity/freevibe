/**
 * J28: detail-reveal redacts exactly the text it sends. A key split by a zero-width or bidi character, or
 * carried inside an OSC/DCS payload (which stripTerminal deletes and revealInvisible shows), must never
 * reach a frame unredacted: not literally, and not once the ⟨U+…⟩ markers and invisible characters are
 * taken out of what was sent. Checked on every wire path that reveals: `/state`'s pending prompts
 * (promptWire), the stream's prompt-open frames (redactEvent), the sandbox diff route (wireText) and the
 * apply skip lines (revealForWire, the service's reveal).
 */
import { describe, expect, it } from "vitest";
import type { PendingPrompt } from "../src/agent/service/prompt-broker.js";
import { redactEvent } from "../src/agent/service/event-redact.js";
import { revealForWire, wireText } from "../src/agent/service/detail-reveal.js";
import { promptWire } from "../src/web/wire.js";

const SECRET = "fv-secret-0123456789abcdef";
/** A pattern redactor, like the real one: it only sees a key written in one piece. */
const redactor = { redact: (text: string): string => text.replace(/fv-secret-[0-9a-f]{16}/gu, "[oculto]") };
const full = { ...redactor, redactCommandOutput: redactor.redact };

const ZWSP = "​";
const ZWJ = "‍";
const RLO = "‮";
const ESC = "\u001B";
const BEL = "\u0007";

const split = (by: string): string => `${SECRET.slice(0, 9)}${by}${SECRET.slice(9)}`;
const SPLITS: readonly (readonly [string, string])[] = [
  ["a zero-width space", split(ZWSP)],
  ["a zero-width joiner", split(ZWJ)],
  ["a bidi override and a zero-width space", split(`${RLO}${ZWSP}`)],
  ["an OSC payload", `a${ESC}]0;${SECRET}${BEL}b`],
  ["a DCS payload", `a${ESC}P${SECRET}${ESC}\\b`],
  ["an OSC payload next to a bidi character", `x${RLO}y${ESC}]8;;${SECRET}${BEL}z`],
  ["a soft hyphen", split("­")],
];

/** Every string in a value, with the reveal markers and every invisible character taken out. */
function shown(value: unknown): string[] {
  if (typeof value === "string") return [value.replace(/⟨U\+[0-9A-F]{4,6}⟩/gu, "").replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/gu, "")];
  if (Array.isArray(value)) return value.flatMap(shown);
  if (value !== null && typeof value === "object") return Object.values(value).flatMap(shown);
  return [];
}
const leaks = (value: unknown): boolean => shown(value).some((text) => text.includes(SECRET));

function prompt(detail: PendingPrompt["detail"], kind: PendingPrompt["kind"]): PendingPrompt {
  const card = { title: { es: "t", en: "t" }, body: [], tone: "normal", options: [{ value: "cancel", label: { es: "Cancelar", en: "Cancel" } }], defaultValue: "cancel", cancelValue: "cancel", keyGuardMs: 0 } as const;
  return { id: "p1", kind, scope: { kind: "project", pid: "p" }, lifetime: "ui", card, ...(detail !== undefined ? { detail } : {}), createdAt: 1 };
}

const applyDetail = (text: string): PendingPrompt["detail"] => ({
  applyReview: {
    entries: [{ index: 0, path: `src/${text}.js`, kind: "added", bytes: 1, sha256: "a".repeat(64), group: "code", flags: [], riskyLines: [`"x": "${text}"`], reasons: [] }],
    counts: { blocked: 0, flagged: 0, code: 1, media: 0, deleted: 0 },
    selectable: true,
  },
} as unknown as PendingPrompt["detail"]);

const commandDetail = (text: string): PendingPrompt["detail"] => ({
  request: { kind: "command", command: `echo ${text}`, cwd: `proyectos/${text}`, why: `para ${text}`, shell: "/bin/sh", timeoutSeconds: 60, classification: {}, requestedBy: "agent" },
} as unknown as PendingPrompt["detail"]);

describe("J28: what a card reveals is what was redacted", () => {
  it.each(SPLITS)("a key split by %s never reaches a frame (apply review, both wire paths)", (_label, text) => {
    const detail = applyDetail(text);
    expect(leaks(promptWire(prompt(detail, "confirm/sandbox-apply"), redactor))).toBe(false);
    expect(leaks(redactEvent({ type: "prompt-open", prompt: prompt(detail, "confirm/sandbox-apply") }, full))).toBe(false);
  });

  it.each(SPLITS)("a key split by %s never reaches a frame (command card command, cwd and why)", (_label, text) => {
    const detail = commandDetail(text);
    expect(leaks(promptWire(prompt(detail, "permission/command"), redactor))).toBe(false);
    expect(leaks(redactEvent({ type: "prompt-open", prompt: prompt(detail, "permission/command") }, full))).toBe(false);
  });

  it.each(SPLITS)("a key split by %s never leaves the routes that send as is (wireText, revealForWire)", (_label, text) => {
    expect(leaks(wireText(`src/${text}.js`, redactor))).toBe(false);
    expect(leaks(revealForWire(`src/${text}.js`, redactor))).toBe(false);
  });

  it("a plain bidi path is still revealed, and a plain path leaves unchanged", () => {
    expect(revealForWire(`spoof${RLO}txt.js`, redactor)).toBe("spoof⟨U+202E⟩txt.js");
    expect(wireText(`spoof${RLO}txt.js`, redactor)).toBe("spoof⟨U+202E⟩txt.js");
    expect(revealForWire("src/a.js", redactor)).toBe("src/a.js");
    expect(wireText(`src/${SECRET}.js`, redactor)).toBe("src/[oculto].js");
  });

  it("a terminal string sequence is never revealed: its payload is dropped, as the wire's strip does", () => {
    const sent = revealForWire(`a${ESC}]0;title${BEL}b${RLO}c`, redactor);
    expect(sent).not.toContain("title");
    expect(sent).toBe("abc");
  });
});
