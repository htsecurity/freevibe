# Design decisions

- The terminal agent uses the same loopback gateway as editor integrations. The interactive app runs its own instance with a temporary local token.
- Free routes use catalog entries with documented free access. A request can move to another eligible provider before streaming begins. The app shows provider limits when they are known.
- File tools work inside the selected project. The terminal asks for approval before edits by default. Approved shell commands run with the current user's permissions on the host. The preview does not expose isolated sessions or unattended jobs.
- Local mode sends model requests to Ollama on the same machine. Tool-capable local models can work with the agent without a cloud key.
- The source repository includes permission, catalog and provider tests that run without paid accounts.
