/**
 * `freevibe "task"` (a1#3): what the shell words after `freevibe` mean when the first one is not a command.
 * Only the quoted form is a task: the first shell word itself holds whitespace, as in
 * `freevibe "add a contact form"`. Bare words never are, however many: a guessed command such as
 * `freevibe login openrouter <key>` must end as an unknown command, not be sent to a model. A quoted
 * text that starts like a slash command, a shell line or a flag is not a task either.
 */

/** The task the words spell, or undefined when they are not one (see the file comment). */
export function taskFromWords(words: readonly string[]): string | undefined {
  const first = words[0]?.trim() ?? "";
  if (!/\s/u.test(first)) return undefined;
  const text = words.join(" ").trim();
  return /^[/!-]/u.test(text) ? undefined : text;
}
