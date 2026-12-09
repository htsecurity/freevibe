import { beforeEach, describe, expect, it } from "vitest";
import { hostModeAfterSandbox } from "../src/app/app-state.js";
import { sandboxCommand, type SandboxApp, type SandboxDeps } from "../src/app/commands/sandbox.js";
import type { SandboxDiffEntry } from "../src/agent/sandbox/manager.js";
import type { ApplyReviewOutcome } from "../src/agent/service/sandbox-apply.js";
import { setLang } from "../src/lib/lang.js";
import type { SafeText } from "../src/lib/safe-text.js";
import type { ChoicePrompt } from "../src/tui/screen.js";
import { plain } from "./app-views-fixtures.js";

interface Log {
  readonly committed: string[];
  readonly prompts: ChoicePrompt<unknown>[];
  readonly calls: string[];
}

type Answer = "default" | "yes" | "esc";

function fakeApp(options: { readonly open: boolean; readonly answer?: Answer; readonly busy?: boolean; readonly review?: ApplyReviewOutcome }): { app: SandboxApp; log: Log } {
  const log: Log = { committed: [], prompts: [], calls: [] };
  const answer = options.answer ?? "default";
  const busy = options.busy ?? false;
  const executor = {
    root: "/sandbox/ws",
    whileQuiescent: async <T>(work: () => Promise<T>) => {
      log.calls.push(busy ? "hold refused" : "hold");
      return busy ? ({ ok: false } as const) : ({ ok: true, value: await work() } as const);
    },
  };
  const app: SandboxApp = {
    root: "/project",
    state: { sandboxNetwork: "online" },
    sandboxSession: options.open ? { executor } : undefined,
    lastSandboxCommand: undefined,
    commit: (...rows: readonly SafeText[]) => { log.committed.push(...plain(rows)); },
    enterSandbox: async () => { log.calls.push("enter"); return true; },
    exitSandbox: async () => { log.calls.push("exit"); },
    shell: async (command: string) => { log.calls.push(`shell ${command}`); },
    noteProjectChanged: () => { log.calls.push("project changed"); },
    reviewSandboxApply: async () => options.review ?? { status: "empty" },
    sandboxState: () => (options.open ? "online" : undefined),
    screen: {
      choose: async <T>(prompt: ChoicePrompt<T>): Promise<T> => {
        log.prompts.push(prompt as ChoicePrompt<unknown>);
        if (answer === "esc") return prompt.cancelValue;
        const row = answer === "yes" ? prompt.options[0] : prompt.options[prompt.initialIndex];
        return row ? row.value : prompt.cancelValue;
      },
    },
  };
  return { app, log };
}

const changed = (n: number): SandboxDiffEntry[] => Array.from({ length: n }, (_, i) => ({ path: `src/f${i}.ts`, kind: "modified" as const, bytes: 10 }));

function deps(log: Log, diffs: readonly SandboxDiffEntry[], copy: string | null = "/sandbox/ws"): SandboxDeps {
  return {
    saveNetwork: async (network) => { log.calls.push(`save ${network}`); },
    diff: async (project, sandbox) => { log.calls.push(`diff ${project} ${sandbox}`); return [...diffs]; },
    existingCopy: async () => copy ?? undefined,
    reset: async (project) => { log.calls.push(`reset ${project}`); return { ok: true }; },
    vmStatus: async () => ({ colimaHome: "/h/colima", status: "running", workRoot: "/w" }),
    stopVm: async () => { log.calls.push("stop-vm"); return true; },
  };
}

beforeEach(() => setLang("es"));

describe("/sandbox reset", () => {
  it("asks with Cancel preselected when the copy has unapplied changes, and Enter keeps the copy", async () => {
    const { app, log } = fakeApp({ open: true });
    await sandboxCommand(app, "reset", deps(log, changed(3)));
    expect(log.calls).toEqual(["diff /project /sandbox/ws"]);
    const prompt = log.prompts[0];
    expect(prompt).toBeDefined();
    if (!prompt) return;
    expect(plain([prompt.title])).toEqual(["¿Reiniciar la copia del sandbox? Se perderán 3 archivos sin aplicar."]);
    expect(plain([prompt.options[prompt.initialIndex]?.label ?? prompt.title])).toEqual(["Cancelar"]);
    expect(plain(prompt.body).join("\n")).toContain("src/f0.ts");
    expect(log.committed).toEqual(["Copia del sandbox conservada."]);
  });

  it("one file is singular; a deletion is named apart and never gets the apply-first advice (S9a-R1-09)", async () => {
    const one = fakeApp({ open: true });
    await sandboxCommand(one.app, "reset", deps(one.log, changed(1)));
    const title = one.log.prompts[0]?.title;
    if (title === undefined) throw new Error("expected a card");
    expect(plain([title])).toEqual(["¿Reiniciar la copia del sandbox? Se perderá 1 archivo sin aplicar."]);
    const gone = fakeApp({ open: true });
    await sandboxCommand(gone.app, "reset", deps(gone.log, [{ path: "src/viejo.ts", kind: "deleted", bytes: 0 }]));
    const body = plain(gone.log.prompts[0]?.body ?? []).join("\n");
    expect(body).toContain("src/viejo.ts");
    expect(body).toContain("Borrados en la copia (1): un borrado no se aplica nunca, se pierde igualmente.");
    expect(body).not.toContain("Aplícalos antes");
  });

  it("with both, the apply-first advice follows the files it is for, and the deletions come after their own line (S9a-R1-09)", async () => {
    const mixed = fakeApp({ open: true });
    const diff: SandboxDiffEntry[] = [{ path: "src/viejo.ts", kind: "deleted", bytes: 0 }, { path: "nuevo.ts", kind: "added", bytes: 3 }];
    await sandboxCommand(mixed.app, "reset", deps(mixed.log, diff));
    const lines = plain(mixed.log.prompts[0]?.body ?? []).map((line) => line.trim());
    const at = (text: string): number => lines.findIndex((line) => line.includes(text));
    expect(at("nuevo.ts")).toBeGreaterThanOrEqual(0);
    expect(at("nuevo.ts")).toBeLessThan(at("Aplícalos antes"));
    expect(at("Aplícalos antes")).toBeLessThan(at("Borrados en la copia (1)"));
    expect(at("Borrados en la copia (1)")).toBeLessThan(at("src/viejo.ts"));
  });

  it("Esc keeps the copy too", async () => {
    const { app, log } = fakeApp({ open: true, answer: "esc" });
    await sandboxCommand(app, "reiniciar", deps(log, changed(1)));
    expect(log.calls).not.toContain("reset /project");
    expect(log.calls).not.toContain("exit");
  });

  it("resets after an explicit yes", async () => {
    const { app, log } = fakeApp({ open: true, answer: "yes" });
    await sandboxCommand(app, "reset", deps(log, changed(2)));
    expect(log.calls).toEqual(["diff /project /sandbox/ws", "exit", "reset /project"]);
    expect(log.committed).toEqual(["Copia de trabajo del sandbox reiniciada."]);
  });

  it("checks the copy on disk when no sandbox is open", async () => {
    const { app, log } = fakeApp({ open: false });
    await sandboxCommand(app, "reset", deps(log, changed(4), "/parked/ws"));
    expect(log.calls).toEqual(["diff /project /parked/ws"]);
    expect(log.prompts).toHaveLength(1);
  });

  it("does not ask when nothing would be lost", async () => {
    const { app, log } = fakeApp({ open: false });
    await sandboxCommand(app, "reset", deps(log, [], null));
    expect(log.prompts).toEqual([]);
    expect(log.calls).toEqual(["exit", "reset /project"]);
  });

  it("lists only the first files and says how many more", async () => {
    const { app, log } = fakeApp({ open: true });
    await sandboxCommand(app, "reset", deps(log, changed(14)));
    const body = plain(log.prompts[0]?.body ?? []);
    expect(body.filter((line) => line.includes("src/f"))).toHaveLength(10);
    expect(body).toContain("  +4 más");
  });
});

describe("/sandbox subcommands", () => {
  it("accepts the Spanish names", async () => {
    const { app, log } = fakeApp({ open: true });
    await sandboxCommand(app, "cambios", deps(log, changed(1)));
    expect(log.committed).toEqual(["  modified src/f0.ts (10 B)"]);
    await sandboxCommand(app, "parar-vm", deps(log, []));
    expect(log.calls).toContain("stop-vm");
  });

  it("prints the usage for an unknown subcommand instead of opening the picker", async () => {
    const { app, log } = fakeApp({ open: false });
    await sandboxCommand(app, "borrar", deps(log, []));
    await sandboxCommand(app, "constructor", deps(log, []));
    expect(log.prompts).toEqual([]);
    expect(log.committed.filter((line) => line.includes("Uso: /sandbox"))).toHaveLength(2);
  });

  it("still opens the picker without a subcommand", async () => {
    const { app, log } = fakeApp({ open: false, answer: "esc" });
    await sandboxCommand(app, "", deps(log, []));
    expect(log.prompts).toHaveLength(1);
  });

  it("only says it went back to host mode when a sandbox was open", async () => {
    const closed = fakeApp({ open: false });
    await sandboxCommand(closed.app, "salir", deps(closed.log, []));
    expect(closed.log.calls).toEqual([]);
    expect(closed.log.committed.join(" ")).not.toContain("Vuelto al modo host");
    const open = fakeApp({ open: true });
    await sandboxCommand(open.app, "exit", deps(open.log, []));
    expect(open.log.calls).toEqual(["exit"]);
    expect(open.log.committed.join(" ")).toContain("Vuelto al modo host");
  });
});

describe("the permission mode after the sandbox closes", () => {
  it("drops the auto-edit the sandbox chose by itself back to the saved mode", () => {
    expect(hostModeAfterSandbox("auto-edit", { sandboxDefault: true, saved: "ask" })).toBe("ask");
  });

  it("keeps a mode the user picked", () => {
    expect(hostModeAfterSandbox("auto-edit", { sandboxDefault: false, saved: "ask" })).toBe("auto-edit");
    expect(hostModeAfterSandbox("plan", { sandboxDefault: true, saved: "ask" })).toBe("plan");
  });
});

/**
 * /sandbox aplicar is the service's review card now (web spec §7.5, F5): the hashes, the F2 note, the
 * skip lines and the busy refusals are the service's (tests/service-sandbox-apply.test.ts), and the real
 * TUI draws the card (tests/controller-sandbox-apply-review.test.ts). Here: what the command prints for
 * each review outcome, and that it waits for the answer to be handled.
 */
describe("/sandbox aplicar hands the review to the service (F5)", () => {
  const BUSY = "No se pudo confirmar que no hay nada ejecutándose en el sandbox. Espera a que termine el comando en curso (o detenlo) y vuelve a intentarlo.";

  it("prints why nothing was reviewed: not open, nothing changed, the sandbox busy, an activity running", async () => {
    const cases: ReadonlyArray<readonly [ApplyReviewOutcome, string]> = [
      [{ status: "not-open" }, "Entra primero en el sandbox con /sandbox entrar."],
      [{ status: "empty" }, "No hay cambios que aplicar."],
      [{ status: "sandbox-busy" }, BUSY],
      [{ status: "refused", reason: "busy" }, BUSY],
    ];
    for (const [outcome, line] of cases) {
      const { app, log } = fakeApp({ open: true, review: outcome });
      await sandboxCommand(app, "aplicar", deps(log, changed(2)));
      expect(log.committed).toEqual([line]);
      expect(log.prompts).toEqual([]);
    }
  });

  it("waits until the answer to the review card was handled", async () => {
    let handled = false;
    const done = new Promise<undefined>((resolve) => { setTimeout(() => { handled = true; resolve(undefined); }, 5); });
    const { app, log } = fakeApp({ open: true, review: { status: "awaiting-consent", promptId: "p", done } });
    await sandboxCommand(app, "apply", deps(log, changed(2)));
    expect(handled).toBe(true);
    expect(log.calls).not.toContain("hold");
  });
});

describe("/sandbox reads the copy only while nothing runs in the sandbox (S1-R2-01)", () => {
  const BUSY = "No se pudo confirmar que no hay nada ejecutándose en el sandbox. Espera a que termine el comando en curso (o detenlo) y vuelve a intentarlo.";

  it("/sandbox cambios reads the diff inside the hold, and not at all when it is refused", async () => {
    const quiet = fakeApp({ open: true });
    await sandboxCommand(quiet.app, "cambios", deps(quiet.log, changed(1)));
    expect(quiet.log.calls).toEqual(["hold", "diff /project /sandbox/ws"]);

    const busy = fakeApp({ open: true, busy: true });
    await sandboxCommand(busy.app, "cambios", deps(busy.log, changed(1)));
    expect(busy.log.calls).toEqual(["hold refused"]);
    expect(busy.log.committed).toEqual([BUSY]);
  });
});

describe("/sandbox reset when another window has the copy open (S1-R1-06)", () => {
  it("prints the in-use line instead of saying the copy was reset", async () => {
    const { app, log } = fakeApp({ open: false, answer: "yes" });
    const inUse: SandboxDeps = { ...deps(log, []), reset: async () => ({ ok: false, inUse: { pid: 4242 } }) };
    await sandboxCommand(app, "reiniciar", inUse);
    expect(log.committed.at(-1)).toBe("El sandbox de este proyecto lo está usando otra ventana de freevibe.");
  });
});
