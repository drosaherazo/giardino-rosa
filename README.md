# Giardino Rosa

A VS Code sidebar view that shows one line for each Claude Code session that runs in a terminal of the current window.

Each line shows:

- **State**: working, waiting for you, needs permission, or process down.
- **Time in that state**: how long Claude has worked on the current turn, or how long it has waited for you.
- **Context used**: the percentage of the context window that the session uses.
- **Active subagents**: the number of subagents that wrote to their transcript in the last 30 seconds.

Click a line to focus the terminal of that session. The rose icon in the activity bar shows how many sessions wait for you. Colors and icons come from the active theme.

## Install

```sh
npx @vscode/vsce package
code --install-extension giardino-rosa-0.1.0.vsix
```

## Exact context percentage

Claude Code gives the exact context percentage only to the status line command. To show the same number, paste `scripts/statusline-snippet.js` into your status line script, after the line that parses the JSON input into `j`. The snippet writes `~/.claude/state/giardino-rosa/<session_id>.json`.

If this file is not there, the view estimates the percentage from the transcript and shows it with a `~` prefix.

## Data it reads

- `~/.claude/sessions/<pid>.json`: the live sessions, their state and their names.
- `~/.claude/state/giardino-rosa/<session_id>.json`: the exact context percentage.
- `~/.claude/projects/<project>/<session_id>.jsonl`: the transcript, used for the estimate.
- The process tree, to find the terminal of each session.

The extension does not send data to any network service.

## Limits

- Only sessions in the integrated terminal show. Sessions in the graphical panel of the official extension do not show.
- The session registry format is internal to Claude Code. A new version of Claude Code can change it.

## License

MIT
