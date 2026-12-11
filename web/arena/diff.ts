/**
 * A lane's diff viewer: one button per changed text file, then that file's lines with their numbers and
 * +/− marks. Every text goes in with textContent (the lines are model-written).
 */
import { el } from "../dom.js";
import { t } from "../i18n.js";
import type { FileDiffWire } from "../../src/web/protocol.js";

/** Lines drawn per file (the engine keeps at most 2,000 per file). */
const MAX_LINES = 2_000;
const MARK = { add: "+", remove: "−", context: " " } as const;

function fileLines(diff: FileDiffWire): HTMLElement {
  const rows = diff.lines.slice(0, MAX_LINES).map((line) =>
    el("div", { className: "ar-dl", dataset: { kind: line.kind } }, [
      el("span", { className: "ar-dl-no", text: String(line.line), "aria-hidden": "true" }),
      el("span", { className: "ar-dl-mark", text: MARK[line.kind] }),
      el("span", { className: "ar-dl-text", text: line.text }),
    ]));
  return el("div", { className: "ar-diff-lines", tabindex: "0", role: "region", "aria-label": diff.path }, rows);
}

export function diffViewer(files: readonly FileDiffWire[]): HTMLElement {
  if (files.length === 0) return el("p", { className: "ar-muted", text: t("arDiffEmpty") });
  const body = el("div", { className: "ar-diff-body" });
  const buttons = files.map((file, index) => {
    const button = el("button", { type: "button", className: "ar-diff-tab", "aria-pressed": index === 0 ? "true" : "false" }, [
      el("span", { className: "ar-path", text: file.path }),
      el("span", { className: "ar-plus", text: `+${file.added}` }),
      el("span", { className: "ar-minus", text: `−${file.removed}` }),
    ]);
    button.addEventListener("click", () => {
      for (const other of buttons) other.setAttribute("aria-pressed", other === button ? "true" : "false");
      body.replaceChildren(fileLines(file));
    });
    return button;
  });
  const first = files[0];
  if (first !== undefined) body.replaceChildren(fileLines(first));
  return el("div", { className: "ar-diff" }, [el("div", { className: "ar-diff-tabs" }, buttons), body]);
}
