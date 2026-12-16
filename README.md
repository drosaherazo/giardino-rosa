# Giardino Rosa

A VS Code sidebar view that shows one card for each Claude Code session that runs in a terminal of the current window.

Each card shows:

- **State and time in that state** (seconds only during the first minute, then minutes): working, waiting for you, needs permission, or process down. A colored bar and dot mark the state.
- **Last request**: the start of the last message you wrote to the session.
- **Current step**: when the session works, the tool it runs and its target. When it waits for you, the end of its last reply. When it needs permission, the tool that asks.
- **Context used**: a bar with the percentage of the context window that the session uses. The bar turns yellow at 50% and red at 80%.
- **Active subagents**: the number of subagents that wrote to their transcript in the last 30 seconds.
- **Model, folder, git branch and session age.**

Sessions that need you show first. Click a card, or press Enter on it, to focus the terminal of that session. The card of the active terminal has a stronger border. The rose icon in the activity bar shows how many sessions wait for you. Colors come from the active theme.

## Notifications

When a session finishes a turn and waits for you, or needs permission, VS Code shows a notification with the end of the last reply or the tool that asks. Click **Go to terminal** to open the session. There is no notification when the window has focus and the session's terminal is the active one. The `giardinoRosa.notifications` setting selects `all`, `permission` or `off`.

## Close a session

Move the pointer on a card and click **×**. A dialog asks you to confirm, with two options:

- **Close session**: stops the Claude Code process and the commands it started. The terminal stays open. The dialog shows the `claude --resume <id>` command to open the session again.
- **Close session and terminal**: also closes the terminal.

If the session works on a task, the dialog tells you that the task stops. If the process is already down, **×** closes the terminal.

## Start a new agent session

Click **+** in the view title, or run **Giardino Rosa: New agent session** from the Command Palette. Select the agent, then the folder. The session starts in a new terminal.

The launcher shows only the agent CLIs that it finds on `PATH`: Claude Code (new session, or continue the last one), Gemini CLI, Codex CLI, Copilot CLI, Cursor Agent, OpenCode, Qwen Code, Aider, Amp and Goose. To add another CLI, use the `giardinoRosa.agents` setting:

```json
"giardinoRosa.agents": [
  { "label": "Claude Code (Sonnet)", "command": "claude --model sonnet", "description": "Anthropic" }
]
```

Only Claude Code sessions show as cards. The other agents run in their terminal, but the view cannot read their state.

## Install

```sh
npx @vscode/vsce package
code --install-extension giardino-rosa-0.4.0.vsix
```

## Exact context percentage

Claude Code gives the exact context percentage only to the status line command. To show the same number, paste `scripts/statusline-snippet.js` into your status line script, after the line that parses the JSON input into `j`. The snippet writes `~/.claude/state/giardino-rosa/<session_id>.json`.

If this file is not there, the view estimates the percentage from the transcript and shows it with a `~` prefix.

## Data it reads

- `~/.claude/sessions/<pid>.json`: the live sessions, their state and their names.
- `~/.claude/state/giardino-rosa/<session_id>.json`: the exact context percentage.
- `~/.claude/projects/<project>/<session_id>.jsonl`: the transcript, for the last request, the current step, the model, the branch and the context estimate.
- The process tree, to find the terminal of each session.

The extension does not send data to any network service.

## Limits

- Only sessions in the integrated terminal show. Sessions in the graphical panel of the official extension do not show.
- The rose icon shows its count after you open the view once in the window. VS Code creates the view only then.
- Notifications show inside VS Code only. If the window is minimized or behind other windows, you see them when you come back.
- The session registry and transcript formats are internal to Claude Code. A new version of Claude Code can change it.

## License

MIT
