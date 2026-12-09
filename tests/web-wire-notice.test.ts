/**
 * A core notice as it leaves the process (web spec §5.3 notice line, P72): the frame keeps the core event
 * as it is and adds the shared words (`noticeText`, the TUI's own copy) beside it, so the browser needs no
 * copy of its own; loop notices in a transcript page get the same words.
 */
import { describe, expect, it } from "vitest";
import { noticeText } from "../src/agent/service/copy-notices.js";
import type { SeqEvent } from "../src/agent/service/service-event.js";
import { transcriptWire, withNoticeText } from "../src/web/wire.js";

describe("notice words on the wire", () => {
  it("adds the TUI's words to an agent notice frame and leaves other frames alone", () => {
    const frame: SeqEvent = { seq: 4, at: 1, e: { type: "agent", event: { type: "notice", notice: { kind: "pruned", messages: 3 } } } };
    const out = withNoticeText(frame, "UTC");
    expect(out.e).toEqual({ ...frame.e, text: noticeText({ kind: "pruned", messages: 3 }, "UTC") });
    expect((out.e as unknown as { text: { es: string } }).text.es).toContain("3 mensajes");
    const plain: SeqEvent = { seq: 5, at: 1, e: { type: "text", text: "hola" } };
    expect(withNoticeText(plain, "UTC")).toBe(plain);
  });

  it("gives a stored loop notice the same words", () => {
    const notice = { kind: "loop-detected", detector: "repeat", summary: "x" } as const;
    const [item] = transcriptWire([{ id: "h1", kind: "notice", notice } as never], "UTC");
    expect(item).toMatchObject({ kind: "notice", text: noticeText(notice as never, "UTC") });
  });
});
