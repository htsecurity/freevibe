/**
 * The sidebar's conversation rows (web spec §5.2, P17, S6-R1-01): newest first, one line per first prompt
 * with invisible characters spelled out, the shown conversation always listed and marked, "Ver todas" past
 * five rows, and the short relative time.
 */
import { describe, expect, it } from "vitest";
import type { SessionSummaryWire } from "../src/web/protocol.js";
import { translate } from "../web/i18n-strings.js";
import { promptLine, relativeWhen, requestsText, SIDE_SESSION_ROWS, sideRowName, sideSessionList } from "../web/project/side-sessions-model.js";

const session = (id: string, updatedAt: number, firstPrompt = `tarea ${id}`): SessionSummaryWire => ({ id, createdAt: updatedAt, updatedAt, firstPrompt, requests: 1 });

describe("sidebar conversation rows", () => {
  it("lists newest first and marks the shown conversation", () => {
    const list = sideSessionList([session("a", 1), session("c", 3), session("b", 2)], "b", false);
    expect(list.rows.map((row) => row.id)).toEqual(["c", "b", "a"]);
    expect(list.rows.map((row) => row.current)).toEqual([false, true, false]);
    expect(list.hidden).toBe(0);
  });

  it("shows five rows until «Ver todas», and keeps the shown conversation among them", () => {
    const many = Array.from({ length: 8 }, (_, index) => session(`s${index}`, index));
    const short = sideSessionList(many, undefined, false);
    expect(short.rows).toHaveLength(SIDE_SESSION_ROWS);
    expect(short.hidden).toBe(3);
    expect(short.rows[0]?.id).toBe("s7");
    const withOld = sideSessionList(many, "s0", false);
    expect(withOld.rows).toHaveLength(SIDE_SESSION_ROWS);
    expect(withOld.rows.at(-1)).toMatchObject({ id: "s0", current: true });
    expect(withOld.hidden).toBe(3);
    expect(sideSessionList(many, undefined, true)).toMatchObject({ hidden: 0 });
    expect(sideSessionList(many, undefined, true).rows).toHaveLength(8);
  });

  it("puts a first prompt on one line, spells invisible characters and has no label for an empty one", () => {
    expect(promptLine("  arregla\n\tel   formulario ")).toBe("arregla el formulario");
    expect(promptLine("factura‮fdp.js")).toBe("factura⟨U+202E⟩fdp.js");
    expect(promptLine(" \n ")).toBeUndefined();
    expect(sideSessionList([session("x", 1, "")], undefined, false).rows[0]?.label).toBeUndefined();
  });

  it("says now, minutes, hours, days, then the date", () => {
    const now = Date.UTC(2026, 11, 8, 12);
    expect(relativeWhen(now - 30_000, now)).toEqual({ kind: "now" });
    expect(relativeWhen(now + 5_000, now)).toEqual({ kind: "now" });
    expect(relativeWhen(now - 5 * 60_000, now)).toEqual({ kind: "ago", value: 5, unit: "minute" });
    expect(relativeWhen(now - 3 * 3_600_000, now)).toEqual({ kind: "ago", value: 3, unit: "hour" });
    expect(relativeWhen(now - 2 * 86_400_000, now)).toEqual({ kind: "ago", value: 2, unit: "day" });
    expect(relativeWhen(now - 9 * 86_400_000, now)).toEqual({ kind: "date", at: now - 9 * 86_400_000 });
  });
});

describe("a row's request count (P17, S6-R2-06)", () => {
  const es = (key: Parameters<typeof translate>[1], vars?: Readonly<Record<string, string | number>>): string => translate("es", key, vars);
  const en = (key: Parameters<typeof translate>[1], vars?: Readonly<Record<string, string | number>>): string => translate("en", key, vars);

  it("carries the requests of each conversation", () => {
    const list = sideSessionList([{ ...session("a", 1), requests: 3 }], undefined, false);
    expect(list.rows[0]?.requests).toBe(3);
  });

  it("says one request in the singular", () => {
    expect(requestsText(1, es)).toBe("1 petición");
    expect(requestsText(3, es)).toBe("3 peticiones");
    expect(requestsText(1, en)).toBe("1 request");
    expect(requestsText(0, en)).toBe("0 requests");
  });

  it("names the row with the prompt, the requests and the time, so alike prompts can be told apart", () => {
    const row = sideSessionList([{ ...session("a", 1, "Responde solo con la palabra hola"), requests: 2 }], undefined, false).rows[0];
    expect(row && sideRowName(row, "hace 5 min", es)).toBe("Responde solo con la palabra hola — 2 peticiones · hace 5 min");
    const empty = sideSessionList([{ ...session("b", 1, ""), requests: 0 }], undefined, false).rows[0];
    expect(empty && sideRowName(empty, "now", en)).toBe("(no messages) — 0 requests · now");
  });
});
