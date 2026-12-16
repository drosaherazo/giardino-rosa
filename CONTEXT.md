# Giardino Rosa

A VS Code sidebar that shows one card per live agent session in the window (Claude Code or the Antigravity CLI), so the person can see at a glance which session needs them and what it is about.

## Language

**Session**:
One agent CLI process that runs in a terminal of the current window, with the conversation it shows: a Claude Code process with its transcript, or an Antigravity CLI (`agy`) process with its conversation.
_Avoid_: Conversation, chat, agent

**Service**:
The agent CLI that runs a Session: Claude Code or Antigravity. Each Service has its own data sources and its own menu actions.
_Avoid_: Provider, vendor, backend

**Card**:
The view of one Session in the sidebar.
_Avoid_: Tile, item

**Topic**:
The short title that the Service gives a Session from its content: the `ai-title` of Claude Code, the conversation summary of Antigravity.
_Avoid_: AI title, subject

**Recap**:
The short text that Claude Code writes about a Session (goal, state, next step) when the person comes back after an absence.
_Avoid_: Away summary, summary

**Fresh Recap**:
A Recap written after the last request of the Session. A Recap older than the last request describes a past state.
_Avoid_: Current recap, valid recap

**Compact text**:
Text shown on a Card with grammar given up for density: no articles, fillers or courtesy phrases; paths, identifiers and numbers kept as they are.
_Avoid_: Summary, short text

**Stalled**:
A Session that has waited for the person, for a reply or for a permission, longer than a set time. The Session itself works; it is the person who has not come back.
_Avoid_: Stuck, idle, forgotten
