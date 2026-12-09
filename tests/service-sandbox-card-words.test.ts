/**
 * The words of the sandbox review and reset cards (S9a-R1-09), shared by both clients:
 *  - one file is singular ("Aplicar 1 archivo", "Aplicar también 1 señalado", "Se perderá 1
 *    archivo sin aplicar"), more are plural;
 *  - a reset never tells the user to apply a file deleted in the copy (deletions are never applied): the
 *    deleted ones are listed apart ("Borrados en la copia") with their own line, and the "apply them
 *    first" advice only shows when some file could be applied; the count still names every change lost,
 *    and a copy holding only deletions still asks.
 */
import { describe, expect, it } from "vitest";
import type { SandboxDiffEntry } from "../src/agent/sandbox/manager.js";
import { sandboxApplyReviewCard } from "../src/agent/service/cards-sandbox.js";
import { sandboxResetCard } from "../src/agent/service/cards-confirm.js";
import { createPromptBroker } from "../src/agent/service/prompt-broker.js";
import { createSandboxCopyActions } from "../src/agent/service/sandbox-copy-actions.js";

const labels = (counts: { code: number; flagged: number }): readonly string[] =>
  sandboxApplyReviewCard({ blocked: 0, deleted: 0, media: 0, ...counts }).options.map((option) => option.label.es);

describe("the review card's options", () => {
  it("are singular for one file and plural for more, in both languages", () => {
    expect(labels({ code: 1, flagged: 1 })).toEqual(["Cancelar", "Aplicar 1 archivo", "Aplicar también 1 señalado"]);
    expect(labels({ code: 2, flagged: 3 })).toEqual(["Cancelar", "Aplicar 2 archivos", "Aplicar también 3 señalados"]);
    const en = sandboxApplyReviewCard({ blocked: 0, deleted: 0, media: 0, code: 1, flagged: 1 }).options.map((option) => option.label.en);
    expect(en).toEqual(["Cancel", "Apply 1 file", "Also apply 1 flagged file"]);
  });
});

describe("the reset card", () => {
  it("is singular for one file", () => {
    expect(sandboxResetCard({ total: 1, deleted: 0, hidden: 0 }).title.es).toBe("¿Reiniciar la copia del sandbox? Se perderá 1 archivo sin aplicar.");
    expect(sandboxResetCard({ total: 1, deleted: 0, hidden: 0 }).title.en).toBe("Reset the sandbox copy? 1 unapplied file will be lost.");
    expect(sandboxResetCard({ total: 6, deleted: 0, hidden: 0 }).title.es).toBe("¿Reiniciar la copia del sandbox? Se perderán 6 archivos sin aplicar.");
  });

  it("names deletions apart and gives the apply-first advice only when a file can be applied", () => {
    const mixed = sandboxResetCard({ total: 6, deleted: 1, hidden: 0 }).body.map((line) => line.es);
    expect(mixed).toContain("Aplícalos antes para conservarlos: «Revisar y aplicar» en la web, /sandbox aplicar en la terminal.");
    expect(mixed).toContain("Borrados en la copia (1): un borrado no se aplica nunca, se pierde igualmente.");
    const onlyDeleted = sandboxResetCard({ total: 2, deleted: 2, hidden: 0 }).body.map((line) => line.es);
    expect(onlyDeleted).not.toContain("Aplícalos antes para conservarlos: «Revisar y aplicar» en la web, /sandbox aplicar en la terminal.");
    expect(onlyDeleted).toContain("Borrados en la copia (2): un borrado no se aplica nunca, se pierde igualmente.");
  });

  it("the service lists the files to apply apart from the deletions, and a copy with only deletions still asks", async () => {
    const diff: SandboxDiffEntry[] = [
      { path: "src/viejo.ts", kind: "deleted", bytes: 0 },
      { path: "nuevo.ts", kind: "added", bytes: 3, sha256: "a".repeat(64) },
    ];
    const ask = async (entries: SandboxDiffEntry[]) => {
      const broker = createPromptBroker();
      const actions = createSandboxCopyActions({
        root: "/project", scope: { kind: "project", pid: "p1" }, busy: () => false, closed: () => false,
        open: (request) => {
          const opened = broker.open(request);
          return { id: opened.prompt.id, resolution: opened.result };
        },
        info: () => undefined, openCopy: () => undefined, exit: async () => ({ status: "not-open" }),
        existingCopy: async () => "/copies/p1", diff: async () => entries, reset: async () => ({ ok: true }),
      });
      await actions.reset();
      return broker.pending()[0];
    };
    const mixed = await ask(diff);
    expect(mixed?.detail?.resetFiles).toEqual(["nuevo.ts"]);
    expect(mixed?.detail?.resetDeleted).toEqual(["src/viejo.ts"]);
    expect(mixed?.card.title.es).toContain("Se perderán 2 archivos");
    const onlyDeleted = await ask([diff[0] as SandboxDiffEntry]);
    expect(onlyDeleted?.kind).toBe("confirm/sandbox-reset");
    expect(onlyDeleted?.detail?.resetFiles).toEqual([]);
    expect(onlyDeleted?.detail?.resetDeleted).toEqual(["src/viejo.ts"]);
  });
});
