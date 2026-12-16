# Giardino Rosa

A VS Code sidebar view that shows one card for each agent session that runs in a terminal of the current window. It knows two services: **Claude Code** and the **Antigravity CLI** (`agy`). Sessions of both services show in the same list. The logo of the service is next to the name of each card; hover it to see the name of the service.

Every card has the same components, in the same place, for every service. So you can compare the sessions of two services side by side.

## Card components

**Required components** are always on the card:

- **Topic**: the short title that the service gives the session (the `ai-title` of Claude Code, the automatic conversation title of Antigravity). It is the name of the card, unless you named the session with `/rename`. If there is no topic yet, the name is the folder.
- **State and time in that state** (seconds only during the first minute, then minutes): working, waiting for you, needs permission, stalled, or process down. A colored bar and dot mark the state. A session that waits for your reply or for a permission for 10 minutes or more is **stalled**: its card gets its own color and dims, so you see that it has waited there for a while. The `giardinoRosa.stalledAfterMinutes` setting changes the minutes; `0` turns it off.
- **Last request**: one line with the last message you wrote to the session.
- **Activity**: when the session works, the step in progress and its target. When it waits for you, the end of its last reply. When it needs permission, the tool that asks.
- **Context used**: a bar with the percentage of the context window that the session uses. The bar turns yellow at 50% and red at 80%. An estimate has a `~` prefix.
- **Model, folder, git branch and process age.** The branch comes from git in the session folder, for every service.
- **Service logo**: hover it to see the name of the service.

When a component has no value, the card does not hide it: it shows the icon dimmed, with "—", and the tooltip tells why: the service does not give it, the session has no request or reply yet, or the folder is not a git repository. A screen reader reads it as "not available" with the reason. A session whose process is down keeps its last values; only the time in its state is empty.

**Conditional components** show only when they have something to show:

- **Active subagents**: the number of subagents that run. When the service tells only that subagents run, the icon shows without a number.
- **Recap**: when the session waits for you and the service wrote a recap after your last request, the card shows only that recap (the goal, the state and the next step), in the place of the last request and the activity. Claude Code writes a recap when you come back after some time away (turn recaps on or off in `/config`).

The card shows the recap, the request and the reply as compact text: it removes articles, fillers and courtesy phrases, and writes ✓ for "done" and → for "next step", in Spanish and in English. Paths, identifiers, numbers and code stay as they are. Hover the text to see the original.

## Supported services

A service is **fully supported** only when it gives every Required component. A service that misses one still has cards, with that component unavailable. A new service must give this checklist: Topic, state and time in it (with "needs permission" told apart from "waiting for you"), last request, activity, context used, model, folder, branch, process age, and its logo; and, if it has them, its active subagents and a recap.

| Component | Claude Code | Antigravity CLI |
| --- | --- | --- |
| Topic | `ai-title` of the transcript | automatic conversation title |
| State and time | yes | yes, "needs permission" from the step that waits for an approval (local API) |
| Last request | transcript | the conversation summary, which is the last request |
| Activity | transcript | the steps of the conversation (local API) |
| Context used | exact with the status line snippet, else an estimate | an estimate (local API) |
| Model | status line snippet or transcript | the `agy` log |
| Folder, branch, process age | process and git | process and git |
| Active subagents | a count | the icon without a number |
| Recap | yes | no (Antigravity does not write one) |

**Claude Code** and **Antigravity CLI** are fully supported. Antigravity asks for a permission only in its `default` and `accept-edits` modes; in `auto` mode it approves safe commands itself, so its card never shows "needs permission". See [docs/adr/0002](docs/adr/0002-antigravity-sessions-from-daemon-files-logs-and-local-api.md) and [docs/adr/0003](docs/adr/0003-every-card-has-the-same-components-whatever-the-service.md).

## Order and focus

The cards stay in the order in which the sessions started, and a resumed session keeps its place. With the `giardinoRosa.cardOrder` setting at `dynamic`, the cards move by state: stalled sessions first, then the ones that need permission, wait for you, work, and have the process down. Click a card, or press Enter on it, to focus the terminal of that session. Right-click it for more actions (see [Card menu](#card-menu)). The card of the active terminal has a stronger border. The rose icon in the activity bar shows how many sessions wait for you. Colors come from the active theme.

## Notifications

When a session finishes a turn and waits for you, or needs permission, VS Code shows a notification with the end of the last reply or the tool that asks. Click **Go to terminal** to open the session. There is no notification when the window has focus and the session's terminal is the active one. The `giardinoRosa.notifications` setting selects `all`, `permission` or `off`.

## Card menu

Right-click a card to open its menu. On a card that has the keyboard focus, press Shift+F10 or the menu key. The menu is the native VS Code menu: it follows the theme and works with the keyboard like the other menus of VS Code. It shows only the actions that apply to the state of the session.

- **Go to terminal**: the same as a click on the card.
- **Copy compact context**: copies a Markdown summary of the session: name, topic, state, folder, branch, model, context used, the command to resume it, the recap, the last 3 requests and the last reply. The recap and the requests are the original text, not compact text. Paste it in another session, a chat or a ticket. The summary comes from the local transcript only.
- **Copy session ID** and **Copy resume command** (`claude --resume <id>`, or `agy --conversation <id>` for Antigravity). An Antigravity session with no conversation yet has nothing to copy.
- **Open transcript**: opens the session's `.jsonl` file in the editor. Claude Code only.
- **Reveal folder in file manager**: shows the session folder in the file manager of the operating system.
- **Send /compact**: types `/compact` in the session's terminal. Only when the session waits for you. Claude Code only.
- **Resume in this terminal**: types the resume command in the terminal. Only when the process is down.
- **Close session** and **Close session and terminal**: stop the Claude Code process and the commands it started. A dialog asks you to confirm and shows the command to resume the session. If the session works on a task, the dialog tells you that the task stops.
- **Close terminal**: only when the process is down.

Right-click the empty part of the view for **New agent session** and **Refresh sessions**.

## Start a new agent session

Click **+** in the view title, or run **Giardino Rosa: New agent session** from the Command Palette. Select the agent, then the folder. The session starts in a new terminal.

To start faster:

- If the workspace has only one folder, the launcher uses it and does not ask.
- The `giardinoRosa.defaultAgent` setting selects the agent that **+** starts without asking: a known id (`claude`, `claude-continue`, `gemini`, `codex`, …) or the label or command of an agent of `giardinoRosa.agents`. If that agent is not found, the launcher asks.
- **Giardino Rosa: New agent session…** (in the **…** menu of the view title and in the menu of the empty part of the view) always asks for the agent and the folder, also for a folder outside the workspace.

The `giardinoRosa.sessionLocation` setting selects where that terminal opens: `panel` (the terminal panel, default), `split` (split next to the active terminal), `editor` (a tab in the active editor group) or `editorBeside` (an editor group beside the active editor).

The launcher shows only the agent CLIs that it finds on `PATH`: Claude Code and Antigravity CLI (new session, or continue the last one), Gemini CLI, Codex CLI, Copilot CLI, Cursor Agent, OpenCode, Qwen Code, Aider, Amp and Goose. To add another CLI, use the `giardinoRosa.agents` setting:

```json
"giardinoRosa.agents": [
  { "label": "Claude Code (Sonnet)", "command": "claude --model sonnet", "description": "Anthropic" }
]
```

Only Claude Code and Antigravity CLI sessions show as cards. The other agents run in their terminal, but the view cannot read their state.

## Install

```sh
npm install
npx @vscode/vsce package
code --install-extension giardino-rosa-0.5.0.vsix
```

## Develop

The source is TypeScript, in `src/`; the build goes to `out/`.

- `src/extension.ts`: the extension host side (Node). It gathers a Session snapshot for each session and posts the cards.
- `src/card.ts`: turns a Session snapshot into the card and into the Copy context Markdown: every rule of the card components. No VS Code API.
- `src/git.ts`: the branch of a session folder, from git. No VS Code API.
- `src/antigravity.ts`: the Antigravity CLI sessions: daemon files, logs and the local API. No VS Code API.
- `src/webview/sessions.ts`: the script of the sessions view (browser), with its own `tsconfig.json`.
- `src/protocol.d.ts`: the messages between the two sides. Types only.

```sh
npm install
npm run compile    # build both sides
npm run typecheck  # check types without building
npm test           # build, then run the tests in src/test
```

Press F5 in VS Code to open an Extension Development Host with the extension.

## Exact context percentage and model

Claude Code gives the exact context percentage and the current model only to the status line command. To show them on the cards, paste `scripts/statusline-snippet.js` into your status line script, after the line that parses the JSON input into `j`. The snippet writes `~/.claude/state/giardino-rosa/<session_id>.json`. If you pasted an older version of the snippet, paste it again: the older one does not write the model.

If this file is not there, the view estimates the percentage from the transcript and shows it with a `~` prefix. The model then comes from the last reply in the transcript: a new session shows no model until its first reply, and after `/model` the card shows the old model until the next reply.

## Look

The cards have a glass look: a translucent gradient with a light rim on the top edge, a soft shadow and a tint of the state color. A glow on the left edge shows the state. In high contrast themes, and when the system asks for less transparency, the cards are flat with solid borders.

## Data it reads

- `~/.claude/sessions/<pid>.json`: the live sessions, their state and their names.
- `~/.claude/state/giardino-rosa/<session_id>.json`: the exact context percentage and the current model.
- `~/.claude/projects/<project>/<session_id>.jsonl`: the transcript, for the last request, the activity, the topic, the recap, the model and the context estimate. The topic and the recap are written by Claude Code: the extension does not call a model.
- `~/.gemini/antigravity-cli/daemon/cli_<port>.json`: the running Antigravity CLI processes, with the local port and the token of each.
- `~/.gemini/antigravity-cli/log/cli-<time>.log`: the log of each Antigravity CLI process, for its folder, its model and the conversation that it shows.
- The local server of each Antigravity CLI process (`http://127.0.0.1:<port>`), read-only calls: `GetConversation` for the title, the last request and the state of that conversation; `GetCascadeTrajectorySteps` for the activity and the last reply (only the new steps at each read); `GetCascadeTrajectory` for the context estimate (only when the number of steps changes); `GetAllCascadeTrajectories` for the running subagents (at most every 5 seconds).
- The `HEAD` file of the git repository of each session folder, for the branch.
- The process tree, to find the terminal of each session.

The extension does not send data to any network service. The calls to Antigravity go to `127.0.0.1` only.

## Limits

- Only sessions in the integrated terminal show. Sessions in the graphical panel of the official extension do not show.
- The rose icon shows its count after you open the view once in the window. VS Code creates the view only then.
- Notifications show inside VS Code only. If the window is minimized or behind other windows, you see them when you come back.
- The session registry and transcript formats are internal to Claude Code. A new version of Claude Code can change it.
- The daemon files, the log lines and the local API of the Antigravity CLI are internal too. A new version of `agy` can change them; then the components that the extension cannot read show as unavailable.
- Antigravity sessions in print mode (`agy -p`) and in the Antigravity app or IDE do not show.

## License

MIT
