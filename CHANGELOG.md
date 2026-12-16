# Changelog

## Unreleased

- **Every card has the same components, whatever the service** (ADR 0003): topic, state and time, last request, activity, context used, model, folder, branch, process age and service logo. A component without a value is no longer hidden: it shows dimmed, with "—", and the tooltip tells why (for example "Antigravity does not give this", "Not a git repository", "No request yet"). Screen readers read it as "not available".
- Antigravity cards now show the last request, the activity (the step in progress, or the end of the last reply), the context used (an estimate), and an indicator without a number when subagents run. Their topic is the automatic conversation title.
- The branch comes from git in the session folder, for every service, not from the Claude Code transcript.
- A session whose process is down keeps its last values. An Antigravity card now stays, as "process down", when `agy` exits.
- **Copy compact context** lists the same components in the same order for every service; an unavailable value is "— (reason)".
- An Antigravity card shows **needs permission**, and the tool that asks, when the session waits for an approval. The notification, the stalled state and the card menu treat it as for Claude Code.
- The README defines a **supported service**: one that gives every required component. Claude Code and Antigravity are both fully supported.
- **Antigravity CLI** sessions (`agy`) show as cards, next to the Claude Code ones. A card shows the state (working, waiting for you, stalled, process down), the conversation title or the summary that Antigravity writes, the model, the folder and the age. The logo of the service (Claude Code or Antigravity) is next to the name of each card.
- The card menu of an Antigravity session copies its conversation ID and its resume command (`agy --conversation <id>`), and resumes it when the process is down. **Open transcript** and **Send /compact** are for Claude Code only.
- The launcher finds the Antigravity CLI on `PATH`: new session, or continue the last one (`antigravity` and `antigravity-continue` for `giardinoRosa.defaultAgent`).
- The rose of the empty view is the new rose of the activity bar.
- A Claude Code card shows the model from the start of the session, and the new model right after `/model`. This needs the new `scripts/statusline-snippet.js` in your status line script: paste it again if you have the old one.

## 0.7.0

- New state **Stalled**: a session that waits for your reply or for a permission for 10 minutes or more. Its card gets its own color and dims; the label tells if it waits for a permission. The `giardinoRosa.stalledAfterMinutes` setting changes the minutes; `0` turns it off. There is no notification when a session becomes stalled.
- **Changed default**: the cards now stay in the order in which the sessions started, and a resumed session keeps its place. To get the old order by state back, set `giardinoRosa.cardOrder` to `dynamic`; stalled sessions then show first.
- The cards show compact text: articles, fillers and courtesy phrases are removed, and "done" and "next step" become ✓ and →, in Spanish and in English. Paths, identifiers, numbers and code stay as they are. The tooltip shows the original text.
- When a session waits for you and Claude Code wrote a recap after your last request, the card shows that recap (goal, state, next step) instead of the last request and reply.
- If the session has no name, the card shows the topic that Claude Code gives it, not the folder.
- **Copy compact context** adds the topic and the recap.
- The last request uses one line; the end of the reply uses two.

## 0.6.0

- The `giardinoRosa.sessionLocation` setting selects where **New agent session** opens the terminal: `panel`, `split`, `editor` or `editorBeside`.
- The `giardinoRosa.defaultAgent` setting selects the agent that **New agent session** starts without asking.
- If the workspace has only one folder, **New agent session** uses it and does not ask.
- New command **New agent session…**: always asks for the agent and the folder.

## 0.5.0

- Right-click a card, or press Shift+F10 on it, to open a native VS Code menu: go to the terminal, copy a compact context of the session (Markdown), copy the session ID or the resume command, open the transcript, reveal the folder, send `/compact`, resume a session whose process is down, and close the session or its terminal. The menu shows only the actions that apply to the state of the session.
- Right-click the empty part of the view for **New agent session** and **Refresh sessions**.
- The **×** button of the cards is gone: close a session from the card menu.
- The cards have a glass look, with a glow of the state color on the left edge. High contrast themes keep flat cards with solid borders.
- When a killed session is resumed, its card shows once.

## 0.4.0

- Notifications when a session finishes a turn and waits for you, or needs permission, with a button to go to its terminal. The `giardinoRosa.notifications` setting selects `all`, `permission` or `off`.
- The time in the current state shows seconds only during the first minute (`42s`), then minutes (`5m`, `1h 05m`).

## 0.3.0

- Each card has a **×** button to close the session. A dialog asks you to confirm. You can keep the terminal open or close it too.
- New command **New agent session** (the **+** in the view title and the button in the empty view): starts Claude Code, Gemini CLI, Codex CLI or another agent CLI found on `PATH`, in the folder you select. The `giardinoRosa.agents` setting adds more CLIs.

## 0.2.0

- The view shows one card per session instead of one line. Each card adds the last request, the current step or the end of the last reply, a context bar, the model, the folder, the git branch and the session age.
- The card of the active terminal has a stronger border. You can focus a card with the keyboard and press Enter.

## 0.1.0

- First version: one line per live Claude Code session in the terminals of this window, with state, context used, waiting time, active subagents and process health. Click a line to focus its terminal.
