# Card summary comes from Claude Code's own Topic and Recap, not from an LLM call

The Card must tell the person what a Session is about without opening it. We take the Topic (`ai-title` records) and the Recap (`system` records with subtype `away_summary`) that Claude Code already writes to the transcript, instead of calling a model ourselves. This costs no AI use, keeps the extension on local data only, and adds no credentials or latency. When there is no Fresh Recap, the Card shows the last request and the end of the last reply as Compact text, made by local rules.

## Consequences

- These records are not documented. If Claude Code renames or removes them, the Card falls back to Compact text only; it must never break.
- The person can turn Recaps off in Claude Code (`/config`). Then the Card always shows the fallback.
