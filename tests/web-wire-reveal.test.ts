/**
 * S9a-R1-04 (SPEC A8, SC-9): the paths and addresses a sandbox or web-address card shows keep their bidi
 * and isolate characters on the wire, spelled as ⟨U+…⟩ the way the TUI shows them, instead of being
 * deleted by the wire's terminal strip (a deleted U+202E shows a name that does not exist). A secret an
 * invisible character splits is still redacted: the redacted form wins whenever the redactor finds one.
 * Text without such characters leaves unchanged.
 */
import { describe, expect, it } from "vitest";
import type { PendingPrompt } from "../src/agent/service/prompt-broker.js";
import { redactEvent } from "../src/agent/service/event-redact.js";
import { promptWire } from "../src/web/wire.js";

const SECRET = "fv-secret-0123456789abcdef";
const redactor = { redact: (text: string): string => text.split(SECRET).join("[oculto]") };

const RLO = "\u202E";
const LRI = "\u2066";
const PDI = "\u2069";

function prompt(detail: PendingPrompt["detail"], kind: PendingPrompt["kind"] = "confirm/sandbox-apply"): PendingPrompt {
  const card = { title: { es: "t", en: "t" }, body: [], tone: "normal", options: [{ value: "cancel", label: { es: "Cancelar", en: "Cancel" } }], defaultValue: "cancel", cancelValue: "cancel", keyGuardMs: 0 } as const;
  return { id: "p1", kind, scope: { kind: "project", pid: "p" }, lifetime: "ui", card, ...(detail !== undefined ? { detail } : {}), createdAt: 1 };
}

const entry = (index: number, path: string, extra: Record<string, unknown> = {}) => ({
  index, path, kind: "added", bytes: 1, sha256: "a".repeat(64), group: "normal", flags: [], riskyLines: [], reasons: [], ...extra,
});

describe("prompt detail paths on the wire (S9a-R1-04)", () => {
  it("an apply review entry's path, risky lines and collision keep their bidi characters, spelled out", () => {
    const detail = {
      applyReview: {
        entries: [
          entry(0, `spoof${RLO}txt.js`),
          entry(1, `line${LRI}iso${PDI}.ts`, { group: "flagged", riskyLines: [`"prepare": "x${RLO}y"`], collidesWith: `otro${RLO}.ts` }),
          entry(2, "plain/file.ts"),
        ],
        counts: { blocked: 0, flagged: 1, normal: 2, deleted: 0 },
        selectable: true,
      },
    } as unknown as PendingPrompt["detail"];
    const wire = promptWire(prompt(detail), redactor);
    const entries = (wire.detail as { applyReview: { entries: Array<{ path: string; riskyLines: string[]; collidesWith?: string }> } }).applyReview.entries;
    expect(entries.map((item) => item.path)).toEqual(["spoof⟨U+202E⟩txt.js", "line⟨U+2066⟩iso⟨U+2069⟩.ts", "plain/file.ts"]);
    expect(entries[1]?.riskyLines).toEqual(['"prepare": "x⟨U+202E⟩y"']);
    expect(entries[1]?.collidesWith).toBe("otro⟨U+202E⟩.ts");
  });

  it("the reset lists and a web address keep them too", () => {
    const reset = promptWire(prompt({ resetFiles: [`a${RLO}b.md`], resetDeleted: [`c${RLO}d.md`] }, "confirm/sandbox-reset"), redactor);
    expect(reset.detail).toMatchObject({ resetFiles: ["a⟨U+202E⟩b.md"], resetDeleted: ["c⟨U+202E⟩d.md"] });
    const request = { kind: "web", url: `https://example.com/${RLO}fdp.exe`, host: "example.com", redirectFrom: `https://a.example/${RLO}x` };
    const web = promptWire(prompt({ request } as unknown as PendingPrompt["detail"], "permission/web"), redactor);
    expect(web.detail).toMatchObject({ request: { url: "https://example.com/⟨U+202E⟩fdp.exe", host: "example.com", redirectFrom: "https://a.example/⟨U+202E⟩x" } });
  });

  it("the service's prompt-open frames reveal them as well (the stream's path, before /state's)", () => {
    const full = { ...redactor, redactCommandOutput: redactor.redact };
    const frame = redactEvent({ type: "prompt-open", prompt: prompt({ resetFiles: [`a${RLO}b.md`, `${SECRET}.md`] }, "confirm/sandbox-reset") }, full);
    expect(frame.type === "prompt-open" ? frame.prompt.detail?.resetFiles : undefined).toEqual(["a⟨U+202E⟩b.md", "[oculto].md"]);
  });

  it("a command card's command, folder and reason keep them too, in both wire paths (S9a-R2-04, SC-9)", () => {
    const request = { kind: "command", command: `cat notas.txt #${RLO} txt.sh && rm -rf ~`, cwd: `proyectos/a${LRI}b${PDI}`, why: `para${RLO}ver`, shell: "/bin/sh", timeoutSeconds: 60, classification: {}, requestedBy: "agent" };
    const expected = { command: "cat notas.txt #⟨U+202E⟩ txt.sh && rm -rf ~", cwd: "proyectos/a⟨U+2066⟩b⟨U+2069⟩", why: "para⟨U+202E⟩ver" };
    const detail = { request } as unknown as PendingPrompt["detail"];
    expect(promptWire(prompt(detail, "permission/command"), redactor).detail).toMatchObject({ request: expected });
    const full = { ...redactor, redactCommandOutput: redactor.redact };
    const frame = redactEvent({ type: "prompt-open", prompt: prompt(detail, "permission/command") }, full);
    expect(frame.type === "prompt-open" ? frame.prompt.detail : undefined).toMatchObject({ request: expected });
    // A plain command and one holding a secret leave as before: unchanged, and redacted.
    const plain = promptWire(prompt({ request: { ...request, command: "npm test", cwd: ".", why: "x" } } as unknown as PendingPrompt["detail"], "permission/command"), redactor);
    expect(plain.detail).toMatchObject({ request: { command: "npm test" } });
    const secret = promptWire(prompt({ request: { ...request, command: `echo ${SECRET.slice(0, 8)}${RLO}${SECRET.slice(8)}` } } as unknown as PendingPrompt["detail"], "permission/command"), redactor);
    expect(JSON.stringify(secret)).not.toContain(SECRET.slice(8));
  });

  it("a file card's path and diff lines keep them too, in both wire paths, as its own text promises (S9B-R2-03, SC-9)", () => {
    const line = `export const isAdmin = "user${RLO} ${LRI}// check later${PDI} ${LRI}";`;
    const diff = { path: `nue${RLO}vo.ts`, added: 2, removed: 0, isNewFile: true, lines: [{ kind: "add", line: 1, text: line }, { kind: "add", line: 2, text: "export const b = 1;" }] };
    const request = { kind: "file", tool: "write_file", diff, requestedBy: "agent" };
    const shown = 'export const isAdmin = "user⟨U+202E⟩ ⟨U+2066⟩// check later⟨U+2069⟩ ⟨U+2066⟩";';
    const expected = { path: "nue⟨U+202E⟩vo.ts", lines: [{ kind: "add", line: 1, text: shown }, { kind: "add", line: 2, text: "export const b = 1;" }] };
    const detail = { request } as unknown as PendingPrompt["detail"];
    expect(promptWire(prompt(detail, "permission/file"), redactor).detail).toMatchObject({ request: { diff: expected } });
    const full = { ...redactor, redactCommandOutput: redactor.redact };
    const frame = redactEvent({ type: "prompt-open", prompt: prompt(detail, "permission/file") }, full);
    expect(frame.type === "prompt-open" ? frame.prompt.detail : undefined).toMatchObject({ request: { diff: expected } });
    // A key a bidi character splits inside a written line still leaves redacted.
    const secret = { ...request, diff: { ...diff, lines: [{ kind: "add", line: 1, text: `const k = "${SECRET.slice(0, 8)}${RLO}${SECRET.slice(8)}";` }] } };
    expect(JSON.stringify(promptWire(prompt({ request: secret } as unknown as PendingPrompt["detail"], "permission/file"), redactor))).not.toContain(SECRET.slice(8));
  });

  it("a secret a bidi character splits is still redacted, never revealed", () => {
    const split = `${SECRET.slice(0, 8)}${RLO}${SECRET.slice(8)}`;
    const wire = promptWire(prompt({ resetFiles: [`${split}.txt`] }, "confirm/sandbox-reset"), redactor);
    const files = (wire.detail as { resetFiles: string[] }).resetFiles;
    expect(files).toEqual(["[oculto].txt"]);
    expect(JSON.stringify(wire)).not.toContain(SECRET.slice(8));
  });
});
