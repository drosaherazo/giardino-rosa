# Giardino Rosa

A VS Code sidebar that shows one card per live agent session in the window (Claude Code or the Antigravity CLI), so the person can see at a glance which session needs them and what it is about.

## Language

**Session**:
One agent CLI process that runs in a terminal of the current window, with the conversation it shows: a Claude Code process with its transcript, or an Antigravity CLI (`agy`) process with its conversation.
_Avoid_: Conversation, chat, agent

**Service**:
The agent CLI that runs a Session: Claude Code or Antigravity. Each Service has its own data sources and its own menu actions.
_Avoid_: Provider, vendor, backend, client

**Supported Service**:
A Service that gives every Required component. A Service that misses one can still have Cards, but it is not announced as fully supported.
_Avoid_: Integrated service, compatible client

**Card**:
The view of one Session in the sidebar. Every Card has the same Card components, in the same place, whatever the Service.
_Avoid_: Tile, item

**Card component**:
One piece of information on a Card, with one meaning for every Service.
_Avoid_: Field, widget, chip

**Required component**:
A Card component that every Card shows: Topic, state and time in it, last request, Activity, context use, model, folder, branch, process age and Service logo. When the Service cannot give it, the Card marks it as not available; it never hides it.
_Avoid_: Mandatory field, core field

**Unavailable component**:
A Required component shown without a value, with the reason in its tooltip: either the Service cannot give it, or the Session has none yet (no git repository, no request yet). A Session whose process is down keeps its last known values instead.
_Avoid_: Empty field, missing field, hidden field

**Session folder**:
The folder that a Session works in now. It can differ from the folder the Session started in: the agent can move into a subfolder, such as one repository of a workspace. The folder and branch components show the Session folder, and the branch comes from git on it.
_Avoid_: Start folder, launch folder, project folder, cwd

**Conditional component**:
A Card component that shows only when it has something to show, for every Service alike: the active subagents (none when zero) and the Recap (only a Fresh Recap).
_Avoid_: Optional field, extra

**Activity**:
What the Session does now (the step in progress), or, while it waits, the end of its last reply or the tool that asks for permission.
_Avoid_: Status, current step, output

**Topic**:
The short title that the Service gives a Session from its content: the `ai-title` of Claude Code, the automatic conversation title of Antigravity.
_Avoid_: AI title, subject

**Recap**:
A short text that the Service writes about a Session (goal, state, next step), such as the text Claude Code writes when the person comes back after an absence.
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
