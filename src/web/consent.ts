/**
 * Consent from a click on the app plane (web spec §2.9, §1.5): a route opens a hub-scope `ui` prompt on
 * the PromptBroker, bound to `{action, target}`, and the bound action runs on the server only after a
 * client answers it with the confirming value. No consent token reaches the client; the prompt id is a
 * single-use capability that only an app session can answer. The answer route waits for the action, so
 * the page can reload what it changed.
 *
 * The opening route also returns the pending prompt (with its card) in its own answer (S4); since S5 the
 * desk's broker is the hub broker, so every prompt also reaches `/app/api/events` as `prompt-open` and
 * `prompt-closed` (the folder gate's cards open on the same broker).
 */
import type { ServiceEvent } from "../agent/service/service-event.js";
import { createPromptBroker, type AnswerResult, type ClientRef, type PendingPrompt, type PromptBinding, type PromptBroker, type PromptKind } from "../agent/service/prompt-broker.js";
import type { CardSpec } from "../agent/service/card-spec.js";
import { PlaneError } from "./pipeline.js";

/** A confirmed action that failed: the answer says so (500) instead of "closed", with no error text. */
const ACTION_FAILED = { es: "No se ha podido hacer. Mira el registro de freevibe.", en: "It could not be done. See freevibe's log." } as const;

export interface ConsentRequest {
  readonly kind: PromptKind;
  readonly card: CardSpec;
  readonly binding: PromptBinding;
  /** The option value that runs the action (every other value, Esc and the 10 min expiry cancel it). */
  readonly confirmValue: string;
}

export interface ConsentDesk {
  readonly broker: PromptBroker;
  /** Opens the prompt; `action` runs once it is confirmed. */
  ask(request: ConsentRequest, action: () => Promise<void>): PendingPrompt;
  /** Answers a prompt; on success, resolves after its bound action (if confirmed) has finished, and throws a PlaneError if that action failed. */
  answer(id: string, answer: unknown, by: ClientRef): Promise<AnswerResult>;
  close(): void;
}

export interface ConsentDeskOptions {
  readonly clock?: () => number;
  /** A failed action, already redacted by the caller's logger. */
  readonly onActionError?: (error: unknown) => void;
  /** A hub prompt opened (raw: the hub stream redacts it). */
  readonly onOpen?: (prompt: PendingPrompt) => void;
  /** A hub prompt closed. */
  readonly emit?: (event: Extract<ServiceEvent, { readonly type: "prompt-closed" }>) => void;
}

export function createConsentDesk(options: ConsentDeskOptions = {}): ConsentDesk {
  const broker = createPromptBroker({
    ...(options.clock ? { clock: options.clock } : {}),
    ...(options.onOpen ? { onOpen: options.onOpen } : {}),
    ...(options.emit ? { emit: options.emit } : {}),
  });
  /** Resolves with the bound action's failure, if it ran and failed. */
  let pending = new Map<string, Promise<{ readonly failed: unknown } | undefined>>();

  function settle(id: string, done: Promise<{ readonly failed: unknown } | undefined>): void {
    pending = new Map([...pending, [id, done]]);
    void done.finally(() => {
      pending = new Map([...pending].filter(([key]) => key !== id));
    });
  }

  return {
    broker,
    ask(request, action) {
      const { prompt, result } = broker.open({ kind: request.kind, scope: { kind: "hub" }, lifetime: "ui", card: request.card, binding: request.binding });
      const done = result.then(async (resolution) => {
        if (resolution.by !== "client" || resolution.value !== request.confirmValue) return undefined;
        try {
          await action();
          return undefined;
        } catch (error: unknown) {
          options.onActionError?.(error);
          return { failed: error };
        }
      });
      settle(prompt.id, done);
      return prompt;
    },
    async answer(id, answer, by) {
      const done = pending.get(id);
      const result = broker.answer(id, answer, by);
      const outcome = result.ok && done !== undefined ? await done : undefined;
      if (outcome !== undefined) throw outcome.failed instanceof PlaneError ? outcome.failed : new PlaneError(500, "internal", ACTION_FAILED);
      return result;
    },
    close: () => broker.close(),
  };
}
