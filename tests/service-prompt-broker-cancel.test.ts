/**
 * Esc from a web card (web spec §5.4 rule 2, F3): a client may always answer a prompt's cancel value, even
 * when the card does not list it as an option (an ordinary command or file card offers Sí / Sí en esta
 * sesión / No y explicar, and Esc means "deny"), and even inside the key guard: it is the safe answer, as
 * the TUI's Esc on an unarmed prompt is. A cancel value with a note or field, any other value not offered,
 * and a second answer are still refused.
 */
import { describe, expect, it } from "vitest";
import { permissionCard } from "../src/agent/service/cards.js";
import { createPromptBroker } from "../src/agent/service/prompt-broker.js";
import type { PermissionRequest } from "../src/agent/types.js";

const WEB = { id: "tab-1", kind: "web" } as const;
const PROJECT = { kind: "project", pid: "p1" } as const;
const fileRequest: PermissionRequest = {
  kind: "file", tool: "write_file", requestedBy: { provider: "kilo", model: "m" },
  diff: { path: "a.ts", isNewFile: false, added: 1, removed: 0, lines: [] },
};

function open() {
  const now = 1_000_000;
  const broker = createPromptBroker({ clock: () => now });
  const card = permissionCard(fileRequest);
  const opened = broker.open({ kind: "permission/file", scope: PROJECT, lifetime: "turn", card });
  return { broker, card, ...opened };
}

describe("the cancel value from a web client", () => {
  it("is accepted although the card does not offer it, inside the key guard too", async () => {
    const { broker, card, prompt, result } = open();
    expect(card.options.map((option) => option.value)).not.toContain(card.cancelValue);
    expect(broker.answer(prompt.id, { value: card.cancelValue }, WEB)).toEqual({ ok: true });
    await expect(result).resolves.toMatchObject({ value: "deny", by: "client" });
    expect(broker.answer(prompt.id, { value: card.cancelValue }, WEB)).toMatchObject({ status: 409 });
  });

  it("still refuses a note or field with it, and any other value that was not offered", () => {
    const { broker, card, prompt } = open();
    expect(broker.answer(prompt.id, { value: card.cancelValue, note: "x" }, WEB)).toMatchObject({ status: 422 });
    expect(broker.answer(prompt.id, { value: "allow-always" }, WEB)).toMatchObject({ status: 422, code: "not-offered" });
    expect(broker.pending().map((pending) => pending.id)).toEqual([prompt.id]);
  });
});
