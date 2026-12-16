---
status: accepted, partly superseded by ADR-0003 (what the Card shows of an Antigravity Session)
---

# Antigravity Sessions come from the daemon files, the CLI log and the local API, not from hooks

A Card needs, for each `agy` process in a terminal, the conversation it shows and whether it works or waits. Each `agy` process writes `~/.gemini/antigravity-cli/daemon/cli_<port>.json` (pid, local port, CSRF token) while it runs, and serves `ConversationService` on that port: `GetConversation` gives the title, the summary and the run state. The conversation store is shared by every `agy` process, so the API cannot say which conversation runs in which terminal. The log of each process (`log/cli-<time>.log`) can: its first line names the pid, a "Streaming conversation <id>" line is written each time the screen shows a conversation, and a "Propagating selected model override" line names the model at start and at each change. We read the daemon files, the new lines of the log, and `GetConversation` once per tick for each process of the window.

We did not use Antigravity hooks (`~/.gemini/config/hooks.json`), which receive the conversation id and the transcript path. A hook must be installed in the person's global configuration, runs on every model call, and changes the agent's own loop; reading files and a local API that `agy` already exposes needs no setup.

## Consequences

- The daemon files, the log lines and the API are not a documented contract for other programs. If `agy` changes them, the Card shows less (no conversation: the folder and "waiting"); it must never break.
- The run state has only working and idle. A Session that waits for a permission shows as "waiting for you", not "needs permission".
- There is no last request, current step or context percentage for Antigravity: the conversation (`conversations/<id>.db`) is SQLite with protobuf blobs, without a public schema.
- `agy -p` (print mode) writes no daemon file: it is not a Session and has no Card.
- The CSRF token never leaves the machine: the extension sends it only to `127.0.0.1`.
