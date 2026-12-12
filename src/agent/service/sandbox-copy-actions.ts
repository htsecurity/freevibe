/**
 * The sandbox copy's two questions (web spec §7.1, §7.2): `confirm/sandbox-resume` when entering finds a
 * previous copy (Seguir con la copia anterior / Empezar de cero, se pierden {n} cambios / Cancelar), and
 * `confirm/sandbox-reset` before the copy is deleted (the first 10 unapplied files in the detail, Cancel
 * the default). The unapplied count is the copy's diff against the project, open or parked, exactly as the
 * TUI's `/sandbox reset` counts it; a copy with nothing unapplied is reset without asking, as there. A reset
 * of an open copy leaves the sandbox first (the host mode rules apply) and never deletes a copy another
 * window holds (RF-5). Both are refused while an activity runs or after close.
 */
import { diffSandboxWorkspace, existingSandboxCopy, resetProjectSandbox, type SandboxDiffEntry } from "../sandbox/manager.js";
import { fill, type CardSpec, type Localized } from "./card-spec.js";
import { sandboxResetCard, type ResetCount } from "./cards-confirm.js";
import { COMMON_COPY } from "./copy.js";
import type { OpenPrompt, PromptResolution, PromptScope } from "./prompt-broker.js";
import type { ExitOutcome } from "./sandbox-switch.js";

export const SANDBOX_COPY_ACTIONS_COPY = {
  resumeTitle: { es: "Hay una copia anterior del sandbox", en: "There is a previous sandbox copy" },
  resumeUnapplied: { es: "Tiene {n} cambios sin aplicar a tu proyecto.", en: "It has {n} changes not applied to your project." },
  resumeKeep: { es: "Seguir con la copia anterior", en: "Continue with the previous copy" },
  resumeFresh: { es: "Empezar de cero", en: "Start from scratch" },
  resumeFreshLosing: { es: "Empezar de cero (se pierden {n} cambios)", en: "Start from scratch ({n} changes are lost)" },
  resetDone: { es: "Copia de trabajo del sandbox reiniciada.", en: "Sandbox workspace copy reset." },
  resetKept: { es: "Copia del sandbox conservada.", en: "Sandbox copy kept." },
  inUse: { es: "El sandbox de este proyecto lo está usando otra ventana de freevibe.", en: "This project's sandbox is in use by another freevibe window." },
} as const satisfies Record<string, Localized>;

export const RESUME_VALUES = { keep: "keep", fresh: "fresh", cancel: "cancel" } as const;

/** How many unapplied files the reset card names (the rest are "+{n} más"). */
export const RESET_PREVIEW = 10;

export type CopyActionRefusal = "busy" | "closed";

export type ResumeQuestion =
  | { readonly status: "none" }
  | { readonly status: "refused"; readonly reason: CopyActionRefusal }
  /** `done` is whether to start fresh, or undefined when the user cancelled. */
  | { readonly status: "awaiting-consent"; readonly promptId: string; readonly done: Promise<{ readonly fresh: boolean } | undefined> };

export type ResetOutcome = "reset" | "kept" | "in-use" | "not-left";

export type ResetStart =
  | { readonly status: "none" }
  | { readonly status: "refused"; readonly reason: CopyActionRefusal }
  | { readonly status: "started"; readonly promptId?: string; readonly done: Promise<ResetOutcome> };

export interface SandboxCopyActionsDeps {
  readonly root: string;
  readonly scope: PromptScope;
  readonly open: (request: OpenPrompt) => { readonly id: string; readonly resolution: Promise<PromptResolution> };
  readonly info: (tone: "ok" | "warn" | "error", text: Localized) => void;
  readonly busy: () => boolean;
  readonly closed: () => boolean;
  /** The open copy's root, when the sandbox is on. */
  readonly openCopy: () => string | undefined;
  readonly exit: () => Promise<ExitOutcome>;
  readonly existingCopy?: typeof existingSandboxCopy;
  readonly diff?: typeof diffSandboxWorkspace;
  readonly reset?: typeof resetProjectSandbox;
}

export function sandboxResumeCard(changes: number): CardSpec {
  const fresh = changes > 0 ? fill(SANDBOX_COPY_ACTIONS_COPY.resumeFreshLosing, { n: changes }) : SANDBOX_COPY_ACTIONS_COPY.resumeFresh;
  return {
    title: SANDBOX_COPY_ACTIONS_COPY.resumeTitle,
    body: changes > 0 ? [fill(SANDBOX_COPY_ACTIONS_COPY.resumeUnapplied, { n: changes })] : [],
    tone: changes > 0 ? "careful" : "normal",
    options: [
      { value: RESUME_VALUES.keep, label: SANDBOX_COPY_ACTIONS_COPY.resumeKeep },
      { value: RESUME_VALUES.fresh, label: fresh, ...(changes > 0 ? { tone: "danger" as const } : {}) },
      { value: RESUME_VALUES.cancel, label: COMMON_COPY.cancel },
    ],
    defaultValue: RESUME_VALUES.keep,
    cancelValue: RESUME_VALUES.cancel,
    keyGuardMs: 0,
  };
}

/**
 * What the reset card names (§7.2, S9a-R1-09): the files that could still be applied first, then the
 * deletions apart (a deletion is never applied), RESET_PREVIEW paths in all; the count covers every change.
 */
export function resetPreview(entries: readonly SandboxDiffEntry[]): { readonly files: readonly string[]; readonly deleted: readonly string[]; readonly count: ResetCount } {
  const files = entries.filter((entry) => entry.kind !== "deleted").map((entry) => entry.path);
  const deleted = entries.filter((entry) => entry.kind === "deleted").map((entry) => entry.path);
  const shownFiles = files.slice(0, RESET_PREVIEW);
  const shownDeleted = deleted.slice(0, RESET_PREVIEW - shownFiles.length);
  const hidden = entries.length - shownFiles.length - shownDeleted.length;
  return { files: shownFiles, deleted: shownDeleted, count: { total: entries.length, deleted: deleted.length, hidden } };
}

export function createSandboxCopyActions(deps: SandboxCopyActionsDeps) {
  const findCopy = deps.existingCopy ?? existingSandboxCopy;
  const diffOf = (copy: string): Promise<readonly SandboxDiffEntry[]> => (deps.diff ?? diffSandboxWorkspace)(deps.root, copy);
  const refusal = (): CopyActionRefusal | undefined => (deps.closed() ? "closed" : deps.busy() ? "busy" : undefined);
  const unreadable = (): { status: "refused"; reason: "busy" } => {
    deps.info("warn", {
      es: "No se pudieron comprobar los cambios. La copia sigue guardada. Vuelve a intentarlo.",
      en: "Could not check the changes. Your copy has been kept. Try again.",
    });
    return { status: "refused", reason: "busy" };
  };
  let asking = false;

  /** Runs one question at a time: a second click while a card is open is refused as busy. */
  const guarded = <T>(work: Promise<T>): Promise<T> => {
    asking = true;
    return work.finally(() => { asking = false; });
  };

  async function deleteCopy(): Promise<ResetOutcome> {
    // The answer can come after a turn started: nothing is deleted under a running activity.
    if (refusal() !== undefined) {
      deps.info("error", SANDBOX_COPY_ACTIONS_COPY.resetKept);
      return "not-left";
    }
    if (deps.openCopy() !== undefined) {
      const left = await deps.exit();
      if (left.status === "refused") {
        deps.info("error", SANDBOX_COPY_ACTIONS_COPY.resetKept);
        return "not-left";
      }
    }
    const result = await (deps.reset ?? resetProjectSandbox)(deps.root);
    if (!result.ok) {
      deps.info("error", SANDBOX_COPY_ACTIONS_COPY.inUse);
      return "in-use";
    }
    deps.info("ok", SANDBOX_COPY_ACTIONS_COPY.resetDone);
    return "reset";
  }

  return {
    /** Entering with no explicit `fresh`: asks about a previous copy, or answers `none` when there is none. */
    async askResume(): Promise<ResumeQuestion> {
      const refused = refusal() ?? (asking ? "busy" : undefined);
      if (refused !== undefined) return { status: "refused", reason: refused };
      const copy = await findCopy(deps.root).catch(() => undefined);
      if (copy === undefined) return { status: "none" };
      const entries = await diffOf(copy).catch(() => undefined);
      if (entries === undefined) return unreadable();
      const changes = entries.length;
      const opened = deps.open({ kind: "confirm/sandbox-resume", scope: deps.scope, lifetime: "ui", card: sandboxResumeCard(changes) });
      const done = guarded(opened.resolution.then((resolution) => {
        if (resolution.by !== "client" || resolution.value === RESUME_VALUES.cancel) return undefined;
        return { fresh: resolution.value === RESUME_VALUES.fresh };
      }));
      return { status: "awaiting-consent", promptId: opened.id, done };
    },

    /** "Empezar de cero" (§7.2): asks when unapplied files would be lost, then deletes the copy. */
    async reset(): Promise<ResetStart> {
      const refused = refusal() ?? (asking ? "busy" : undefined);
      if (refused !== undefined) return { status: "refused", reason: refused };
      const copy = deps.openCopy() ?? await findCopy(deps.root).catch(() => undefined);
      if (copy === undefined) return { status: "none" };
      const entries = await diffOf(copy).catch(() => undefined);
      if (entries === undefined) return unreadable();
      if (entries.length === 0) return { status: "started", done: deleteCopy() };
      const preview = resetPreview(entries);
      const opened = deps.open({
        kind: "confirm/sandbox-reset", scope: deps.scope, lifetime: "ui", card: sandboxResetCard(preview.count),
        detail: { resetFiles: preview.files, resetDeleted: preview.deleted },
      });
      const done = guarded(opened.resolution.then(async (resolution): Promise<ResetOutcome> => {
        if (resolution.by !== "client" || resolution.value !== "yes") {
          deps.info("ok", SANDBOX_COPY_ACTIONS_COPY.resetKept);
          return "kept";
        }
        return deleteCopy();
      }));
      return { status: "started", promptId: opened.id, done };
    },
  };
}

export type SandboxCopyActions = ReturnType<typeof createSandboxCopyActions>;
