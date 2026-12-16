## Agent skills

### Issue tracker

Issues are tracked in GitHub Issues on Daniel's personal GitHub account `drosaherazo` (not the Modelical organization), using the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Branches after a merge

Once a PR is merged, its branch goes. GitHub deletes the remote branch on merge (repo setting `delete_branch_on_merge`); delete the local one too, with `git fetch --prune` and `git branch -D <branch>`. PRs land squashed or rebased, so `git branch --merged` does not list them: check that the PR shows as merged (`gh pr list --state merged`) before deleting.

### Triage labels

The five default labels: needs-triage, needs-info, ready-for-agent, ready-for-human, wontfix. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `CONTEXT.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.
