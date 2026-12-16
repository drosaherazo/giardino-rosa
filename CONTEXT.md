# Giardino Rosa

A VS Code sidebar that shows one card per live Claude Code session in the window, so the person can see at a glance which session needs them and what it is about.

## Language

**Session**:
One Claude Code process that runs in a terminal of the current window, with its transcript.
_Avoid_: Conversation, chat, agent

**Card**:
The view of one Session in the sidebar.
_Avoid_: Tile, item

**Topic**:
The short title that Claude Code gives a Session from its content.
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
