import { beforeEach, describe, expect, it } from "vitest";
import { hostModeAfterSandbox } from "../src/app/app-state.js";
import { sandboxCommand, type SandboxApp, type SandboxDeps } from "../src/app/commands/sandbox.js";
import type { SandboxDiffEntry } from "../src/agent/sandbox/manager.js";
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

function fakeApp(options: { readonly open: boolean; readonly answer?: Answer }): { app: SandboxApp; log: Log } {
  const log: Log = { committed: [], prompts: [], calls: [] };
  const answer = options.answer ?? "default";
  const app: SandboxApp = {
    root: "/project",
    state: { sandboxNetwork: "online" },
    sandboxSession: options.open ? { executor: { root: "/sandbox/ws" } } : undefined,
    lastSandboxCommand: undefined,
    commit: (...rows: readonly SafeText[]) => { log.committed.push(...plain(rows)); },
    enterSandbox: async () => { log.calls.push("enter"); return true; },
    exitSandbox: async () => { log.calls.push("exit"); },
    shell: async (command: string) => { log.calls.push(`shell ${command}`); },
    noteProjectChanged: () => { log.calls.push("project changed"); },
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

function deps(log: Log, diffs: readonly SandboxDiffEntry[], copy: string | null = "/sandbox/ws", apply: SandboxDeps["apply"] = async () => ({ applied: [], skipped: [] })): SandboxDeps {
  return {
    saveNetwork: async (network) => { log.calls.push(`save ${network}`); },
    diff: async (project, sandbox) => { log.calls.push(`diff ${project} ${sandbox}`); return [...diffs]; },
    existingCopy: async () => copy ?? undefined,
    reset: async (project) => { log.calls.push(`reset ${project}`); },
    apply,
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

describe("/sandbox apply marks the host project changed (Auto asks before the next test)", () => {
  const applied = (n: number): SandboxDeps["apply"] => async () => ({ applied: changed(n).map((entry) => entry.path), skipped: [] });

  it("notes the change once AI-written files reached the project", async () => {
    const { app, log } = fakeApp({ open: true, answer: "yes" });
    await sandboxCommand(app, "aplicar", deps(log, changed(2), "/sandbox/ws", applied(2)));
    expect(log.calls).toContain("project changed");
    expect(log.committed.at(-1)).toBe("Aplicados: 2 · omitidos: 0");
  });

  it("notes nothing when the user cancels or nothing was copied", async () => {
    const cancelled = fakeApp({ open: true, answer: "esc" });
    await sandboxCommand(cancelled.app, "aplicar", deps(cancelled.log, changed(2), "/sandbox/ws", applied(2)));
    expect(cancelled.log.calls).not.toContain("project changed");
    const skipped = fakeApp({ open: true, answer: "yes" });
    await sandboxCommand(skipped.app, "aplicar", deps(skipped.log, changed(2), "/sandbox/ws", applied(0)));
    expect(skipped.log.calls).not.toContain("project changed");
  });

  it("notes the change when the copy fails half way (some files may be on the host)", async () => {
    const { app, log } = fakeApp({ open: true, answer: "yes" });
    const failing: SandboxDeps["apply"] = async () => { throw new Error("disk full"); };
    await expect(sandboxCommand(app, "aplicar", deps(log, changed(2), "/sandbox/ws", failing))).rejects.toThrow("disk full");
    expect(log.calls).toContain("project changed");
  });
});
