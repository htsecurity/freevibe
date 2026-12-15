/**
 * A parallel copy is an ordinary project for the transcript, file tools, prompts and abort,
 * but it is never a host shell. Directory names are generated on the server. Keep the guard
 * independent of the manifest so it also holds after a restart or if the manifest is lost.
 */
import path from "node:path";
import { markNotStarted, NOT_STARTED_PREFIX } from "../../agent/exec/shell.js";
import type { HostExecutor } from "../../agent/sandbox/types.js";
import { classifyInput } from "../../app/slash.js";
import { freevibeHome } from "../../lib/paths.js";
import { PlaneError } from "../pipeline.js";

export const parallelFolder = (): string => freevibeHome() + "-parallel";

export function isParallelRoot(root: string): boolean {
  const name = path.basename(parallelFolder()).normalize("NFC").toLowerCase();
  return root.split(/[\\/]/u).some(part => part.normalize("NFC").toLowerCase() === name ||
    /^Freevibe-[ABC]-[0-9a-f]{24}$/iu.test(part));
}

export function parallelExecutor(root: string): HostExecutor {
  const executor: HostExecutor = {
    root, kind: "host", shellLabel: "Parallel copy · file tools only",
    run: async () => ({
      kind: "ran", result: markNotStarted({
        exitCode: null, timedOut: false, interrupted: false, droppedBytes: 0, ms: 0,
        output: NOT_STARTED_PREFIX + "Use file tools in a parallel copy. Shell commands are disabled.",
      }),
    }),
  };
  return Object.freeze(executor);
}

export function guardParallelInput(root: string, input: {
  text: string; permission?: string; acp?: unknown; mcp?: unknown; model?: { ultracode?: unknown };
}): void {
  if (!isParallelRoot(root)) return;
  if (input.acp || input.mcp || input.model?.ultracode || classifyInput(input.text).kind !== "prompt" ||
      !["ask", "plan", "auto-edit"].includes(input.permission ?? "ask")) {
    throw new PlaneError(409, "refused", {
      es: "Esta copia solo admite herramientas de archivos de Freevibe. Elige un modelo local, de proveedor, Claude o Codex con Preguntar. Para usar comandos o el cliente nativo, vuelve al proyecto.",
      en: "This copy only accepts Freevibe file tools. Choose a local or provider model, or Claude or Codex with Ask. Use the original project for commands or native clients.",
    });
  }
}
