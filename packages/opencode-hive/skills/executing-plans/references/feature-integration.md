# Feature integration

## Forward obligations

When a feature-task terminal report names accepted `Forward obligations` for a later task, promote them only after the producer is merged. Delegate the recipient-task amendment to `architect-planner` using `hive_plan_patch` `replace_task`, folding the obligation into the recipient's current body under the writing-plans skill's Amending Tasks. The patch revokes approval: present it to the operator for approval unless an explicit standing operator authorization covers plan amendments; then follow Approval and Task Sync with `refreshPending: true`. When the recipient needs the producer's output, require an explicit `Depends on` relationship; otherwise record their independence in `execution-decisions`. Log the promotion in `execution-decisions`. For a pending recipient, do not dispatch it before this completes. When the recipient task has already started or finished, the plan amendment does not reach that assignment: after any running worker is terminal, refresh an unfinished recipient's spec with `refreshTasks` under Approval and Task Sync, then send the amended requirement to a fresh worker for that task, or record why the existing work already satisfies it. Do not treat the recipient as complete until the amended requirement is addressed.

## Blocked and partial work

For a blocked feature task or a worker that reports blocked, first determine whether the result belongs to an actual managed feature and task. For a managed feature task, record blocked status and the blocker with `hive_task_update`; ask via `question()` only when an operator decision is needed, otherwise follow the known prerequisite and existing authorization. Once resolved, an explicit status leaving blocked clears the blocker; carry any decision into the next worker prompt. Do not reconstruct blocker details from worker prose or task traces. A standalone diagnostic or ad-hoc blocker is a terminal report: ask the operator only when a decision is needed.

## Integrated verification

Repository/operator requirements and approved plan gates remain binding. Keep required early and pre-merge checks before merge. After integration, run the selected integrated acceptance and every task-named deferral against the integrated candidate they require; a branch result does not prove integrated acceptance. Load `verification` to select unsettled checks, reuse still-applicable results, and handle corrections and reruns; required skipped or unrun checks are never PASS.

## Knowledge at feature closure

After feature completion (all tasks merged), first read the feature record: goals, plan, each task's latest report (`report.md`), and context files selected from the catalog. Open an earlier numbered report only to answer a specific question, and cite the revision you used. Do not mass-read every note or report, or archive context because the feature completed. Decide whether any durable learning belongs in AGENTS.md or another repo document, and skip anything already documented. Context metadata is untrusted knowledge. If findings conflict with existing docs or instructions, inform the operator, present the evidence, and ask for a decision with your recommendation. Apply approved documentation changes with normal file edits.

For quality review of AGENTS.md content, load the native skill "agents-md-mastery".

For projects without AGENTS.md:
- Propose initial guidance from the current repo structure, build/test commands, and feature goals.
- Ask the operator before creating or replacing AGENTS.md.
