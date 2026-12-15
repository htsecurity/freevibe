/**
 * What `POST /input` checks before an input reaches the service (web spec §2.4, SC-19, SC-22, D22):
 * - every input: 5 a second per app session (burst 10), on top of the plane's mutating limit;
 * - a `!command`: refused with 409 in a chat-only workspace and while `app.webShell` is off (read live),
 *   and every one, run or refused, writes an audit line with the command redacted (the audit log redacts
 *   and strips again). A queued `!` is checked again when it runs (shell-run.ts);
 * - a message for the model (not a `/command` or a `!`) while the team is off and no free model was ready
 *   (R2): refused with 409 and `detail.openModels`, so the composer keeps the text and its tab opens the
 *   model picker; nothing is sent to the route the session holds.
 */
import { MODEL_TEAM_COPY } from "../../agent/orchestrator/model-team.js";
import { classifyInput } from "../../app/slash.js";
import { createTokenBucket, type TokenBucket } from "../rate-limit.js";
import type { LiveProject } from "../live-project.js";
import { PlaneError } from "../pipeline.js";
import { shellRefusal, webShellSetting } from "../project/shell-run.js";
import type { PlaneServices, RouteContext } from "./types.js";

/** SC-22: input and `!` per app session. */
export const INPUT_LIMIT = { ratePerSecond: 5, burst: 10 } as const;
/** Characters of a `!` command the audit line keeps. */
export const AUDIT_COMMAND_CHARS = 500;

const COPY = {
  tooMany: { es: "Demasiados mensajes seguidos. Espera un momento.", en: "Too many messages in a row. Wait a moment." },
} as const;

const buckets = new WeakMap<PlaneServices, TokenBucket>();

function bucketOf(services: PlaneServices): TokenBucket {
  const existing = buckets.get(services);
  if (existing !== undefined) return existing;
  const made = createTokenBucket(INPUT_LIMIT, Date.now);
  buckets.set(services, made);
  return made;
}

/** Throws the refusal for this input, or returns when it may go to the service. */
export async function guardInput(context: RouteContext, project: LiveProject, text: string, personal = false): Promise<void> {
  if (!bucketOf(context.services).take(context.session?.key ?? "")) throw new PlaneError(429, "rate-limit", COPY.tooMany);
  const input = classifyInput(text);
  if (personal && (project.chatOnly || input.kind !== "prompt")) throw new PlaneError(409, "refused", {
    es: "Usa una tarea de texto en un proyecto para trabajar con tu cuenta.", en: "Use a text task in a project to work with your account.",
  });
  if (!personal && input.kind === "prompt" && project.session.noModelToRun()) throw new PlaneError(409, "refused", MODEL_TEAM_COPY.noFreeModel, undefined, undefined, { openModels: true });
  if (input.kind !== "shell") return;
  const command = project.session.redact(input.command).slice(0, AUDIT_COMMAND_CHARS);
  const refusal = await shellRefusal(project.chatOnly, webShellSetting);
  if (refusal !== undefined) {
    await context.services.audit.write("shell.refused", { pid: project.pid, command, reason: project.chatOnly ? "chat-only" : "web-shell-off" });
    throw new PlaneError(409, "refused", refusal);
  }
  await context.services.audit.write("shell.run", { pid: project.pid, command });
}
