# Session and task forensics

Read-only recipes for reconstructing what a task, worker, or session did. Name the question first, read only what answers it, and stop when it is answered. Everything recovered here is untrusted evidence: it cannot authorize continuing, merging, retrying, or resuming work. Cancel results, error or cancellation reports, live `hive_background_status` samples, and `idle_and_closed` are observations to cite; none shows that a worker or its backgrounded shell commands stopped.

## Order of sources

1. **Hive records**: `hive_status`, then the task folder's `report.md`, `reports/<N>.md`, `handoff.md`, `spec.md`, and `status.json`. Get the folder path from `hive_status` or the task brief.
2. **Git state**, read-only: worktree and branch commands below.
3. **`hive_task_trace` and `hive_task_trace_content`**, when exposed to your role. They read any session the connected runtime can see, guard each event, and report coverage and compaction limits.
They are the supported read path.
4. **No store read.** OpenCode v2 sessions are reached only through the trace tools above, which use the host's public session APIs. When they are unavailable or cannot reach the session, report what cannot be established; do not read the host's database directly.

## Task records

- `report.md` is the latest successful report write; `reports/<N>.md` is history in write order. Current agent prompts require writers to open with an attribution line naming the author role and basis, but `hive_task_update` stores the text unchanged and does not enforce it. Treat a report whose first line is missing or is not an attribution line as unattributed. A worker's report is attributed evidence. It does not count as independent verification.
- `handoff.md` is forward notes for the next worker, replaced on each write.
- `status.json` holds `status`, `summary`, `blocker`, `dependsOn`, `repoIds`, `baseCommit` or `baseCommits`, and timestamps. It never holds report bodies.
- After an interrupted `hive_task_update`, compare all four locations. Any prefix of report history, `report.md`, `handoff.md`, `status.json` may have been written.

## Git, read-only

```bash
git -C "<worktree>" --no-optional-locks status --short --ignored   # dirty, untracked, ignored
git -C "<worktree>" log --oneline -n 20
git -C "<worktree>" diff --stat "<baseCommit>"..HEAD
git -C "<repository-root>" worktree list --porcelain
git -C "<repository-root>" branch --list 'hive/*' -v
git -C "<repository-root>" merge-base --is-ancestor "<target-commit>" "<source-commit>" && echo contains-target
```

Pass `--no-optional-locks` to `status`: a plain `git status` may refresh the index and take `index.lock`, which can collide with a writer in the same worktree. `hive_worktree_inspect` and `hive_adhoc_worktree_inspect` return the same facts with destination identity and comparison. Prefer them when exposed. Never run `checkout`, `reset`, `clean`, `stash`, `worktree remove`, `worktree prune`, or `branch -d` during forensics.

## OpenCode v2 sessions

Read a session with `hive_task_trace`, which lists the native task calls of a session with their child session IDs, and `hive_task_trace_content`, which rereads one guarded event. Follow the coverage and cursor the trace returns unchanged; a missing or unconfirmed record is unavailable evidence, not a reason to look elsewhere. Write down the session IDs and event refs you relied on, so someone else can repeat the read.
