/**
 * The <orchestration> note of the system prompt, built from the extra tools a session really has: a tool
 * that is not registered is never named (headless `-p` used to be told to call run_subtask and ask_advisor
 * while it only had the web tools, and the model said so in its answer).
 */
const HINTS: readonly { readonly tools: readonly string[]; readonly text: string }[] = [
  { tools: ["run_subtask"], text: "Use run_subtask (role: explore/implement/test/review) to offload codebase scanning or subtasks to fast worker models." },
  { tools: ["ask_advisor"], text: "Use ask_advisor for quick architecture/debugging sanity checks." },
  { tools: ["web_search", "web_fetch"], text: "Use web_search/web_fetch for live docs." },
];

/** The note for the tools named in `toolNames`; undefined when none of them has a hint. */
export function orchestrationNote(toolNames: readonly string[]): string | undefined {
  const present = new Set(toolNames);
  const lines = HINTS.filter((hint) => hint.tools.every((name) => present.has(name))).map((hint) => hint.text);
  return lines.length === 0 ? undefined : `<orchestration>\n${lines.join(" ")}\n</orchestration>`;
}
