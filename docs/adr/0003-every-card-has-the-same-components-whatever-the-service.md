# Every Card has the same components, whatever the Service

The person reads Cards of different Services side by side, so a Card must show the same Card components, in the same place, for every Service. A Required component (Topic, state and time in it, last request, Activity, context use, model, folder, branch, process age, Service logo) is always shown: when the Service cannot give it, or the Session has none yet, the Card shows it as an Unavailable component, with the reason in the tooltip, and never hides it. A Conditional component (active subagents, Recap) shows only when it has something to show, by the same rule for every Service. The branch, the folder and the process age come from one source for every Service (git on the Session folder, the process), not from the Service's own records.

## Considered Options

- **Only what every Service gives.** Rejected: it takes the last request, the Activity and the context use away from Claude Code Cards to match the weakest Service.
- **Hide what a Service does not give.** This was the behaviour up to 0.7.0. Rejected: Cards of different Services take different shapes, and the person cannot tell a missing value from a zero.

## Consequences

- A Service is a Supported Service only when it gives every Required component. A new Service can have Cards before that, with Unavailable components, but it is not announced as fully supported.
- "Copy context" follows the same Required components in the same order. Markdown has no tooltip, so an unavailable value is written "—" with the reason in brackets. The resume command and the request history stay as extras of that output.
- A Session whose process is down keeps its last known values. Only the time in its state is empty.
- When a Service can say only that subagents run and not how many, the subagents component shows its icon without a number.
- For Antigravity, this replaces the "no last request, current step or context percentage" consequence of ADR 0002. Those come from more read-only calls to the same local API (`GetCascadeTrajectorySteps`, `GetCascadeTrajectory`, `GetConversationMetadata`), still with no setup: no hooks and no `statusLine` command. Its Topic is the conversation's automatic title (`annotations.title`). The `summary` of `GetConversation` is the last request, not a Topic.
