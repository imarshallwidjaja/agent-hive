# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [8.0.0] - 2026-12-18

`oc-arkive` 8.0.0 supports OpenCode v2 only and is qualified on OpenCode 2.5.1. The OpenCode v1 entry is removed: a v1 host stays on `oc-arkive@7.0.0`, and so does a v2 host that stays on 2.4.2. The release also adds `/hill-climb` and `/complexity-audit`, removes `/interview` and the `complexity-audit` skill, requires an explicit source pin on every merge, limits a Forager's `hive_task_update` to its own report and handoff, empties every default `autoLoadSkills` list except `hive-helper`'s, and lets execution primaries carry out remote repository operations the operator asks for. The OpenCode v2 entry registers 50 Hive tools and 19 commands, compared with 50 and 18 in 7.0.0. See [v8.0.0 release notes](docs/releases/v8.0.0.md).

### Breaking

- **OpenCode v1 is no longer supported.** The v1 plugin entry, its runtime adapter and trace source, the `@opencode-ai/plugin` peer dependency and the `@opencode-ai/sdk` development dependency are removed. A v1 host keeps `oc-arkive@7.0.0`, the last release with a v1 entry (floor 1.18.30). A v1 configuration that names `oc-arkive@latest` now resolves to 8.0.0, which has no v1 entry, so pin it to `oc-arkive@7.0.0`. To move a project to v2, follow [Moving a project from OpenCode v1](docs/OPERATOR-GUIDE.md#moving-a-project-from-opencode-v1). The `.hive/sessions.json` records that v1 hosts wrote stay readable in VS Code; the plugin does not read or write them.
- **OpenCode v2 is qualified on 2.5.1 only.** The package depends on `@opencode/plugin` and `@opencode/client` 2.5.1 and builds against `@opencode/schema` 2.5.1. 8.0.0 is not qualified on 2.4.2; a v2 host that stays on 2.4.2 keeps `oc-arkive@7.0.0`. Starting 2.4.2 on a home that 2.5.1 has opened has not been tested, so keep a copy of the 2.4.2 native home before the first 2.5.1 start ([Upgrading OpenCode v2](docs/OPERATOR-GUIDE.md#upgrading-opencode-v2)). `effect` stays the only peer dependency, with the same `>=4.1.0 <5` range.
- **Merges require the worker's source pin.** `hive_worktree_merge` and `hive_adhoc_worktree_merge` refuse a call that omits `sourceCommit` or `sourceCommits`, before any mutation; the runtime no longer fills an omitted pin from its own inspection. Pass `sourceCommit` for a legacy single-root workspace or a targeted worker, and the complete `sourceCommits` map keyed by repository ID for an untargeted composite workspace. A singleton composite also accepts a matching scalar `sourceCommit`. The merge also refuses, before any mutation, a pin that differs from the inspected candidate, both pin forms together, and a form that does not match the workspace topology.
- **A Forager's `hive_task_update` covers only its own report and handoff.** A caller whose base role is `forager-worker`, including a custom agent derived from it, may supply only `report` and `handoff`, for the feature and task its dispatch bound the session to. The operation refuses `status`, `summary` or `blocker` (including `blocker: null`), another task or feature, and a session with no feature-task binding, before any write. Primaries keep full update authority.
- **Default `autoLoadSkills` are empty except for `hive-helper`.** `autoLoadSkills` adds a prompt instruction to load the named skills before work they cover. The built-in defaults no longer name `parallel-exploration` for `hive-master`, `architect-planner` and `swarm-orchestrator`, `verification` for `forager-worker` and `forager-investigator`, or both for `hive-builder`. The built-in `hive-helper` keeps `hive-config` and ignores skills added to its own `autoLoadSkills`. Hive also no longer asks every role to load `unslop`: primaries get a conditional pointer, and workers and reviewers load it only for applicable writing or explicit instructions. Agents load these skills from their triggers. To restore the instruction for a role, list the skill under that role's `autoLoadSkills` in `~/.config/opencode/agent_hive.json`; values you already set there still apply.
- **`/interview` is removed.** `/grill` now covers ideas as well as supplied context. There is no alias.
- **The `complexity-audit` skill is removed.** Its audit method is now the codebase audit mode of `complexity-review`, run by the new `/complexity-audit` command.
- **Exploration files use schema version 2.** Frontier settlements, their `basis` and `raisedBy` links to observations, one prior settlement kept across reopening, and when each item entered its state are stored in `schemaVersion: 2`. Version 1 files are migrated when read, and every write stores version 2. `oc-arkive@7.0.0` and its VS Code extension refuse a version 2 file with `unsupported_schema` and write nothing, so upgrade every host and VS Code instance that shares a project's `.hive/`, or stop the ones that stay on 7.0.0, before any 8.0.0 host writes an exploration.

### Added

- **`/hill-climb` and the `hill-climbing` skill.** `/hill-climb [steering]` binds no agent and runs a hill climb as ad-hoc work: one change at a time toward an agreed measurable goal, kept only when the agreed check measures it better. Review Routing gains the hill-climb case, and the plan-first command exception in Architect and unified Hive now covers `/hill-climb`. See [Hill climbing](docs/OPERATOR-GUIDE.md#hill-climbing) in the Operator Guide.
- **`/complexity-audit`.** `/complexity-audit [paths or natural-language scope]` binds `dash-reviewer`, loads `complexity-review` in its codebase audit mode (`references/codebase-audit.md`), and lists only `simplicity-reviewer` candidates. The audit maps entry points and high-consequence flows, uses current behavior as its baseline, reports numbered findings with separate unnumbered Structural Proposals and sampled or uninspected areas, and edits nothing.
- **Unlinked hypotheses in exploration counts.** Exploration `counts` (list, brief and full views and the update receipt) gain `unlinkedHypotheses`: hypotheses that no observation supersedes and no frontier item names in `raisedBy` or `basis`. It is computed at read time, is advisory, and never blocks closing an exploration.
- **Exploration settlements and staleness.** `hive-core` derives stale coverage (a target settled on an observation that was later superseded, refuted or changed) and graph edges from the version 2 records. The VS Code exploration tab leads with a state strip whose bar segments are proportional to their counts, groups frontier targets by state, marks stale targets, and shows basis, raised-by and prior-settlement links in the details pane. The tree groups are labelled **Active explorations** and **Closed explorations**.
- **Wide mode for Scout fan-out.** The `parallel-exploration` skill gains a wide mode for explicit requests and exhaustive-coverage deliverables: Scouts return bounded coverage manifests against stated boundaries and completion criteria, and the synthesis reports gaps.

### Changed

- **Execution primaries perform requested remote repository operations.** Implementation and integration alone still authorize no remote repository change, publication or deployment. When you ask Hive, Swarm or Hive Builder for a remote repository outcome, directly or through a plan you approved, such as pushing a branch or opening or merging a pull request, the primary makes the changes it needs within repository rules and verifies the result. A pull request's commits go to its head branch, never directly to its base. Any other remote repository change, including rewriting pushed history, needs a question first. Workers keep their narrower no-push boundary.
- **Small ad-hoc changes can stay with the primary.** Hive Builder and unified Hive may edit, verify and commit a small, self-contained ad-hoc change directly in the temporary Hive worktree when its effects are understood and locally verifiable. Nontrivial changes still get independent review, scaled to their risk.
- **Shorter prompts and tool descriptions.** Role prompts, request guidance and tool descriptions are shorter. Detailed procedures moved into on-demand skill references, and several bundled skill descriptions have narrower triggers so that routine code fixes no longer load them.
- **New single-repository checkout IDs use the repository name.** Without a repository manifest, a new retained checkout ID uses the normalized repository directory name that `hive_repositories_status` reports, such as `agent-hive/<slug>`, instead of `root/<slug>`. Existing `root/<slug>` records and bindings keep resolving, including after a manifest is adopted. `oc-arkive@7.0.0` cannot resolve the new IDs; see [Rolling back to 7.0.0](docs/OPERATOR-GUIDE.md#rolling-back-to-700).
- **`/grill` covers ideas and checks evidence between questions.** `/grill` now takes an idea as well as supplied context, and the subject decides whether it ends in an answer, a decision, or work to hand on; acceptance criteria are settled only when the subject is work to build or change. The `grilling` skill schedules evidence work by dependency instead of finishing it before the first question: it researches what the subject depends on, checks the factual premises in your answers, and splits slow work into non-overlapping slices, each owned by a direct read or check, an experiment, or one bounded child when useful and permitted, never duplicated and with no fixed schedule or lane count. The `/grill` command body grants local, disposable experiments for that invocation without a per-run question: anything that may write, including builds, installs, and test runs, runs only in the agent's own Hive ad-hoc experiment placement or a scratch copy outside your checkout, and only read-only probes run in your checkout. It allows no product patch, commit, merge, or durable Hive state, and anything paid, external, or non-disposable still needs your go-ahead. Loading the skill grants nothing. Unless you said not to work in the background, the agent keeps asking questions that do not depend on pending evidence, waits only when every remaining question does, and returns to an earlier answer when a result changes it. Before confirmation everything the agent started must have stopped and been cleaned up, whatever its outcome, with each result used or each failure stated as a gap; unknown settlement or a refused or partial cleanup is reported as an open blocker and alignment stays unconfirmed. After each answer the agent states what it settles, what it commits to or rules out, and which facts or pending evidence bear on it; a plain preference is only noted as settled. The skill alone now owns the alignment brief and the next-step recommendation.
- **Native Subagent Wait drops what the host already says.** The OpenCode v2 `## Native Subagent Wait` and `## Background Shell Commands` sections no longer repeat the stock subagent tool's background and polling explanation. They keep Hive's contracts: the report states; a child is settled only when no job, queued inbox input, or active execution remains in its session tree; new evidence or scope waits for the final report even though the launch receipt offers a follow-up; the resumable role set and its one or two bounded follow-ups; one-shot roles; the live child tools; one writer per worktree or resource; and, when told not to work in the background, waiting through interim reports for each final report while still allowing a status check or stop.
- **`/grill` explains each decision before asking it.** Before each material question the agent now writes, in ordinary chat text, what the previous answer settled or ruled out, why the next decision matters, what each option gains and costs with a concrete example where useful, and its recommendation; the question's options only summarize that explanation. A plain preference gets a brief acknowledgment while a short answer that changes a premise still gets its explanation, the first question invents no earlier answer, and a request for a simpler explanation is answered first, with the decision asked again only if it is still open. The `grilling` skill gains a worked example of such a turn in `references/question-turn-example.md`.
- **The closing readback is gone.** `/grill` no longer ends by reading back every question and answer, and the agent no longer echoes each exchange or prints fact-status counts. The final brief keeps the operator's wording, corrections, and unanswered or cancelled questions, and a full transcript is given only when asked for.
- **Every public Hive primary can run `/grill`.** One shared Grilling Command Mode Exception now reaches `hive-master`, `architect-planner`, `swarm-orchestrator` and `hive-builder`, replacing the copies in Hive and Architect. During the command, the skill's plain-chat question fallback, research scheduling, lack of a question cap, and endings take precedence over conflicting `question()`, quota, round-cap, and turn-ending rules in those prompts. The selected primary asks the questions itself; a delegated child has no `question` tool, so the documentation no longer routes `/grill` to a delegated Architect. `/grill` still binds no agent, and its wrapper now loads the skill with host syntax and stops when it is unavailable.
- **Primaries wait on dependency, not on the batch.** The subagent concurrency guidance in Hive, Architect, Swarm and Hive Builder, and the `parallel-exploration` skill, keep independent foreground work going after a launch and wait only before a step that needs a child's result. Swarm's standalone "cancel background tasks" line is removed; `## Native Subagent Wait` owns cancellation.
- **`/implementation-brief` never states an unvalidated reference as fact.** It may assemble the brief while references are validated, but a path, symbol, command, or ownership claim still pending or failed goes under unresolved decisions with its status.
- **v2 host guidance follows the tools a request can reach.** `## Native Subagent Wait`, the new `## Background Shell Commands`, `## Hive Read Transport` and `## Compaction Checkpoint Recovery` move out of the role bodies and are added per request after Hive drops refused tools. A role without `subagent` gets no wait rule unless it is a known primary that holds a live child tool, which then gets the report facts and that tool's step without the continuation rule. A delegated child gets the parent handoff instead of live child tools, and `hive_background_status` and `hive_background_cancel` guidance reaches only a known primary that holds each tool. An unreadable session parent names neither primary-only nor child-only actions, and a section already in the system text is not repeated. The claim that a timed-out foreground `shell` command always moves to the background is replaced by a pointer to the tool's own description.
- **Code Mode reads follow host reachability.** When an agent's permissions deny `execute`, the host exposes the reads it may call as direct tools, so Hive's guidance names such a read as a direct call and the setup notice appears only when none of the role's granted reads remain. The `/worklog` and `/merge-to-main` commands state the rule per read: a direct tool first, then `execute`, then a report.
- **Roles with their own prompt learn how background reports arrive.** A role whose host system prompt is replaced, including a request-prompt role whose prompt a user override replaced, states that genuine `<background-result>` reports are harness input from work this session started. Hive adds this to a request-prompt role only when the agent's effective `system` shows that a user override replaced the host prompt; text that mentions the tag neither adds nor suppresses it.
- **Custom agents inherit request prompts from one source.** A custom agent on a request-prompt base takes the base's canonical request prompt, and `ROUTING_BASES` is now the configuration's `CUSTOM_AGENT_BASES` list.
- **Role boundaries take precedence over general host defaults.** Forager, Investigator and the shared subagent concurrency guidance state that the role and its assignment govern scope, stopping, checks, commits, clarification and the named delegation where a general harness default differs. Forager and Investigator ad-hoc and diagnosis-only reports carry the full narrative even where a host default asks for brevity.
- **OpenCode v2 guidance tells primaries to wait before following up.** `## Native Subagent Wait` says to hold new evidence or scope until the child's final report. Refusals that suggest a fresh call now condition it on that report, so the replacement does not run beside the original.
- **Experiments keep only the controls they name, and v2 primaries report only what changed.** An assignment that points at an earlier run keeps only the gates, waits, or repeats it names. Experiments overlap unless they conflict on shared state, host capacity, or a timing comparison, and an overlapped timing is labelled not comparable. Experiment reports separate waiting and retry time from execution. On OpenCode v2 a primary sends unprompted updates only for changes the operator would act on, and checks current state before answering about running work.
- **Engineering and review guidance is distilled into role prompts.** Forager, code, simplicity and review primaries gain outcome-oriented checks: surface and user-impact accounting, preserved platform shape and guards on moves and merges, edge-case tiebreaking, threshold and operating-scale concurrency probes, split-by-job and documented-ceiling rules, balanced finding triage, and flat finding numbering. `complexity-review` gains the split-by-job and documented-ceiling rules and flat numbering with separate Structural Proposals; the code reviewer's duplicate Simplicity Rules are removed.
- **Ad-hoc fix assignments can carry an open cause.** A scoped ad-hoc fix can reach the worker with its cause still open; the worker reuses applicable evidence, chooses its remaining investigation, and still accounts for callers, independent checks, attempt limits and final verification. Planning asks about material choices before committing to them, and a review primary rechecks stale evidence before reusing a recorded review clearance.
- **`test-quality` audits check the runner.** When focus or skip markers, discovery or async handling raise doubt, a suite audit checks that the runner selects a test and would report its assertion failing. Mutation results are gap leads only, and a prune records each case's identity and skip status before editing and reconciles them at verify. The skill credits sorrycc's prune-tests (MIT).
- **Security audits account for outstanding evidence.** The `security-audit` skill records required reviews and challenges before dispatch, links each lead to its follow-ups, and reports incomplete work instead of closing the exploration. A later `/vuln-review` can resolve a brief prepared and confirmed earlier in the same chat.

### Removed

- **`/interview`.** `/grill` now covers ideas as well as supplied context, so `/interview` is removed with no alias. With `/complexity-audit` added, the OpenCode v2 entry registers 19 commands.
- **The `complexity-audit` skill.** Its audit method is now the codebase audit mode of `complexity-review`. Run `/complexity-audit` or ask for a complexity audit by name instead of `@complexity-audit`, and remove `complexity-audit` from `autoLoadSkills` and `disableSkills` in `agent_hive.json`.

### Fixed

- **Checkout ownership during manifest adoption and cleanup.** Manifest changes are coordinated with checkout publication, same-root worker bindings are kept, and branch deletion is refused when the managed checkout is gone. Record-only cleanup leaves Git registrations and branches intact.
- **Report publication for bound feature aliases.** Report publication stays tied to the resolved feature and task when a session is bound through a feature alias.
- **Review grounding with deleted or renamed files.** Review grounding checks that a directory exists before reading nested instruction files, and keeps base and destination instructions equivalent for deleted or renamed files.

### Upgrade

- **OpenCode v1 hosts.** Pin the plugin entry to `oc-arkive@7.0.0` instead of `@latest`, or move the project to v2 as in [Moving a project from OpenCode v1](docs/OPERATOR-GUIDE.md#moving-a-project-from-opencode-v1).
- **OpenCode v2 hosts.** Follow [Upgrade](docs/OPERATOR-GUIDE.md#upgrade) in the Operator Guide. Upgrade every host and VS Code instance that shares a project's `.hive/`, or stop the ones that stay on 7.0.0, before any 8.0.0 host writes an exploration. Keep a copy of the 2.4.2 native home, upgrade the host to 2.5.1, run `npm install oc-arkive@8.0.0` in the npm install root (for example `/absolute/install`), install the v8.0.0 VSIX, and restart the long-lived host process. The `plugins` entry keeps naming `/absolute/install/node_modules/oc-arkive/dist`. A host that stays on 2.4.2 keeps `oc-arkive@7.0.0`. From 6.0.0 or earlier, the same section covers legacy locks, native home copies and the intervening changes; that direct upgrade has not been tested.
- **Merge callers and Forager instructions.** Update custom instructions, commands and scripts that call `hive_worktree_merge` or `hive_adhoc_worktree_merge` to pass the worker's returned `sourceCommit` or `sourceCommits` pin unchanged. Update custom Forager instructions so a Forager publishes only its own report and handoff and the primary records status, summary and blocker.
- **Configuration.** Remove `complexity-audit` from `autoLoadSkills` and `disableSkills` in `agent_hive.json`. Add `autoLoadSkills` entries for roles that should keep the instruction to load `verification` or `parallel-exploration` before work they cover.
- **Commands.** Use `/grill` instead of `/interview`, and `/complexity-audit` or a request for a complexity audit by name instead of `@complexity-audit`.
- **Rolling back to 7.0.0.** Follow [Rolling back to 7.0.0](docs/OPERATOR-GUIDE.md#rolling-back-to-700) while 8.0.0 still runs. Settle or hold the checkouts, tasks and workers 7.0.0 cannot resolve, and copy out the exploration content you need, because 7.0.0 cannot read schema version 2 explorations even when they are closed. Keep a copy of the 2.5.1 home before restoring the 2.4.2 home, and install the v7.0.0 VSIX.

### Known limits

- The 2.5.1 evidence is wiring only: the instruction-contract harness wiring run on stock v2.5.1 with scripted model providers. That run predates `/complexity-audit` and listed 18 commands. It is not a support claim for other v2 releases.
- Rolling back from 8.0.0 to 7.0.0 has not been exercised end to end.
- Instruction and skill changes are checked by wording and delivery tests. Those tests do not measure whether a model follows the guidance.

## [7.0.0] - 2026-11-27

`oc-arkive` 7.0.0 moves its OpenCode v2 entry to OpenCode 2.4.2 and reduces what Hive sends into an agent's context: compact JSON results, shorter `hive_status` rows and plan outlines, Worklog reads without repeated briefings, compact receipts from exploration updates, and request tool lists without the tools Hive always refuses. On v2, the selected route and standing constraints now live in a session instruction entry that survives native compaction. The major version carries the breaking changes below: the results of nine tools change shape, every JSON result loses its indentation, unused `hive-core` APIs are removed, and the v2 entry is qualified on 2.4.2 only. The v1 entry keeps its 1.18.30 floor. Each host registers 50 Hive tools and 18 commands, compared with 50 and 17 in 6.0.0. See [v7.0.0 release notes](docs/releases/v7.0.0.md).

### Breaking

- **OpenCode v2 is qualified on 2.4.2 only.** The v2 entry builds against `@opencode/plugin`, `@opencode/client` and `@opencode/schema` 2.4.2 and waits for the `<background-result kind="subagent">` message that 2.4.2 posts when a child stops. 7.0.0 is not qualified on 2.3.2; a v2 host that stays on 2.3.2 keeps `oc-arkive@6.0.0`.
- **`hive_status` narrows finished rows by default.** A `done` or `cancelled` row now carries only `folder`, `status`, `hasHandoff`, `specStale` and `specStaleReason`. Pass `detail: 'full'` to get every field on those rows, including `dependsOn`, `name`, `summary` and `blocker`. Unfinished rows and `status: null` integrity entries keep every field, and `runnable` and `blocked` are computed from every task's full record whatever `detail` is. To find the tasks that depend on one, such as before cancelling a task and creating its replacement, call `hive_status({ detail: 'full' })`, because the default call omits `dependsOn` on finished rows.
- **Plan outline headings change shape and `taskList` is removed.** In `hive_plan_read({ mode: 'outline' })`, each `headings` entry is now `{ level, title, line }`, where `line` is the 1-based line in `plan.md`; the `path` array is gone. The result no longer has `taskList`, and the outline omits level-4 and deeper headings inside `## Tasks`; read the full plan for task subsections. The `status`, `comments`, `revision`, `contentHash` and `planSync` fields stay. A plan with more than one `## Tasks` section fails the outline read.
- **Every Hive JSON result is compact.** `serializeHiveJson` prints every `json` operation as `JSON.stringify(result)`, without indentation, on both hosts; 6.0.0 indented every result except Worklog and exploration results with two spaces. Named `hive_context_read` chunks measure `maxBytes` against the same compact text. A script that matched on indented output needs to parse the JSON instead.
- **Constraint tools return the register without its joined text.** `hive_constraints_read`, `hive_constraints_add`, `hive_constraints_edit` and `hive_constraints_clear` return `{ entries, revision, constraintsChars, maxChars }`. The `constraints` string is gone; read `entries` instead. The aggregate cap rises from 8,000 to 16,000 UTF-16 code units, and from 8,000 characters each result adds a `warning` asking the primary to remove entries for finished tasks or phases. The write still succeeds. New session records store `standingConstraintEntries` only; a record that holds only the flattened `standingConstraints` string from an earlier version is read as one `legacy` entry, and the next constraint write deletes the string.
- **`hive_feature_select` returns route metadata only.** The result is `{ sessionId, featureName, startedAt, lastActiveAt, standingConstraintsRevision }` instead of the whole session record. Read the constraints themselves with `hive_constraints_read`.
- **Worklog reads return each briefing once.** In the `brief` and `history` views, entries omit their `briefing` text, and an entry that set a briefing carries `briefingUpdated: true`. The brief view's `briefing` field is the only place a read returns briefing text. Earlier briefings stay in `worklog.json`, and no read view returns them. `hive_worklog_record` results still return the full stored entry. `hive-core` exports the read entry shape as `WorklogReadEntry`.
- **`hive_explore_update` returns a compact receipt.** The result is `{ id, status, counts, scopeMapped, stagnantRevisions, lastProgressRevision, committedRevision, currentRevision, replayed }` instead of the brief view. `committedRevision` is the revision the request committed; the other fields describe the exploration now, so a replay after later updates reports `currentRevision` past `committedRevision`. The receipt carries no `untrustedNotice`, goal, gaps, observations, authors or timestamps; read the `brief` or `full` view with `hive_explore_read` for them.
- **Unused `hive-core` APIs are removed.** `hive-core` is the workspace library bundled into `oc-arkive` and `vscode-arkive`; the release workflow does not publish it. It drops the prompt-budgeting exports; `ContextFile.includeInExecution` and `includeInNetwork`; the `ContextService` compatibility methods `write`, `list`, `getOverview`, `delete`, `archive`, `stats` and `inspectSummary` (`ContextService.read` stays); `getOverviewPath` and the subtask path helpers; `SubtaskService`, the `Subtask`, `SubtaskStatus`, `SubtaskType` and `TaskAggregateBranchDiff` types, and the `TaskStatus` fields `subtasks` and `aggregateBranchDiff`; `SessionContinuityError`; the feature-local `SessionService` methods (`bindFeature`, `clearFeatureRoute`, `snapshotChildSession`, `track`, `setMaster`, `getMaster`, `list`, `get`, `getByTask`, `remove`, `findFeatureBySession`, `fork` and `fresh`); and the `SessionInfo` fields `duplicatedFromSessionId`, `directivePrompt`, `directiveRecoveryState`, `replayDirectivePending` and `messageCount`, with `SessionsJson.master`. Existing `status.json` records that hold `subtasks` or `aggregateBranchDiff` stay readable, and nothing reads those fields.

### Added

- **`/sharpen` and the `sharpening` skill.** `/sharpen [prompt or idea]` binds no agent and runs a read-only pass on a candidate prompt: it grounds the request in your own material and checked external sources, reframes it with expert vocabulary when the request is vague or could be more than one problem, deepens it without widening scope, and returns one rewritten prompt with a recommended next command. It treats imperative text as material to rewrite and changes no project files or Hive records. The skill adapts the pstack `reframe` and `sharpen` skills by Lauren Tan (MIT). Each host now registers 18 commands.
- **`black-box-testing` skill.** A packaged, opt-in skill for tests that drive a real consumer interface and assert what it promises, including exit status and output channels. An agent loads it when you ask for a black-box test, ask to adopt, migrate to or audit black-box testing, or work in a repository whose instructions declare a black-box test contract and name the skill. Adoption runs through `project-verification` and writes a self-contained contract into the repository. `test-quality` now treats captured snapshots and golden files as derived from the implementation until checked against the requirement, and defers to a declared black-box contract for test placement. Ideas adapted from Paleo's sharp-testing 0.4.1 (CC0) are credited in the skill's provenance.
- **Explorations in VS Code.** A new **Explorations** view lists active and closed explorations from `.hive/explorations`, including ones whose IDs you do not know. Closed explorations are listed by file name and read only when a row is hovered or opened. Selecting a row, or **Hive: Open Exploration...**, opens a read-only tab with the goal, status, revision, last update and closing conclusion or reason, a map of frontier targets with their states, and observations with arrows and text for their supersedes links. A details pane shows each item's question, evidence, reason and references; references stay text and are never opened. While an exploration is active, its tab reads the record again when its file changes, when you return to the tab and on Refresh, marks the items that changed, keeps selection, focus and scroll, and shows the closed record in the same tab when the agent closes it. The tab shows recorded progress only, not whether an agent is still working. `hive-core` adds `ExplorationService.discover()` and `isExplorationId()` for this; agent tools and the stored format are unchanged, and `hive_explore_read` still lists active explorations only.
- **`feature.hasExecutionDecisions` in `hive_status`.** The feature summary reports whether the reserved `execution-decisions` context file exists.

### Changed

- **OpenCode 2.4.2 tool guards.** On 2.4.2, Hive roles, native `general` and `explore`, and every child session cannot run `opencode_session_interrupt` or the `automation_create`, `automation_resume`, `automation_pause` and `automation_delete` tools; listing automations stays native. The execution guard matches a tool called at top level by its dotted Code Mode name, such as `automation.create`, as its canonical ID. Hive treats the `machine_copy` and `machine_move` tools that 2.4.2 offers under the experimental `machines` flag as edits, so read-only roles and native `explore` cannot run them. Upgrading directly from 2.3.2 to 2.4.2 adds a `machine` table to the native database on first start (a home already opened by 2.4.1 runs no new migration), and starting 2.3.2 on a home that 2.4.2 has opened has not been tested, so keep a copy of the 2.3.2 home before you upgrade ([Switching OpenCode hosts and rollback](docs/OPERATOR-GUIDE.md#switching-opencode-hosts-and-rollback)).
- **v2 requests drop the tools Hive always refuses.** On ordinary turns and compactions, Hive removes from the request's tool list every tool it refuses the agent for any input: Hive tools the role or session lacks, the native worktree, session and automation tools it guards, and `edit`, `write`, `patch`, `question` or `subagent` when the role or a child session cannot use them. A broad `"*": "allow"` rule therefore no longer sends the schemas of refused tools to every child session. A tool refused only for some inputs stays, such as `subagent` for an agent with delegation targets, and a top-level agent Hive does not register keeps every tool. The execution checks are unchanged and still decide each call.
- **v2 compactions match the turns they summarize.** Hive applies the same system-part and tool-pruning policy to the `context` and `compaction` request drafts, including the child-session clarification rule and the Code Mode setup notice, so an ordinary compaction summarizes under the same rules and shares the turn's prompt prefix. When OpenCode itself shrinks an overflowing compaction, for example by dropping tools, the prefixes can still differ. Generate requests still get only the role instructions and skill guidance.
- **v2 keeps the route and standing constraints in a session instruction entry.** Hive writes the selected feature route and verbatim standing constraints to the session's `hive.session` instruction entry, for a primary when a prompt or fork arrives and after a route or constraint tool changes them, and for a child at dispatch, together with the child's bound `Task:` or `Ad-hoc run:` line. The entry survives native compaction and replaces the route footer that v2 dispatch prompts carried. v1 keeps its prompt footer.
- **v2 milestones continue in the same session.** On v2, the execution guidance sends each next milestone prompt and the final verification prompt in the same session by default, across native compaction. A new Compaction Checkpoint Recovery section tells a primary to rely on the `hive.session` entry for its route, re-read only the task, worktree and checkout state a decision depends on, treat an observed HEAD as unverified, and reload any required skill whose text was compacted away. The same section applies to feature and ad-hoc work. Each milestone prompt still carries its full scope, so a fresh session works as before.
- **v2 continuations reject placeholder session IDs.** A `subagent()` continuation whose `sessionID` is blank, contains whitespace or is a bare `ses` or `ses_` prefix is refused before Hive looks up the target.
- **Task briefs use paths relative to the feature directory.** A bound Forager's brief now names the feature directory once on a `Feature dir:` line, and the spec, plan, handoff, dependency handoff and execution-decisions paths after it are relative to that directory.
- **Task handoffs can hold 4096 bytes.** `hive_task_update` accepts a `handoff` of up to 4096 UTF-8 bytes, up from 2048. A longer handoff is still rejected, not truncated.
- **Feature-local session projections are gone.** Hive no longer writes or reads a feature-local `sessions.json` (or `runtime/opencode-v2/sessions.json` inside a feature directory). Session bindings stay in each host's project session index. Hive does not delete leftover files.
- **Finalization recovery travels with the result.** When a worktree or retained-checkout mutation reports a `finalization` fault, its result now carries the recovery rule as `finalization.note`, so the direct tool descriptions are shorter and the primary prompts no longer repeat that rule.
- **Constraint pruning and Worklog briefing guidance.** All primaries, Architect included, share one rule for the constraint `warning`: remove entries that applied only to finished tasks or phases, record each removal in the Worklog unless a standing constraint opts out of it, and ask the operator when unsure. Because a new Worklog briefing replaces the old one and reads no longer return earlier briefings, a primary that replaces a briefing carries forward every unresolved reminder that spans milestones, and in feature work it records a durable operational lesson or decision in `execution-decisions` context before dropping it from the briefing.
- **VS Code.** The standing-constraints inspector reports usage against 16,000 characters. Context tooltips no longer claim automatic execution or network inclusion, which no code applied.
- **Instruction-contract harness.** The repository-only harness pins `@opencode/cli` 2.4.2 for v2. It accepts an `--auth-file` exported read-only from a host database, exports per-turn token usage, compaction and prefix-parity digests and instruction entries, adds a v2 compact supervisor action, raises the exported instruction-entry text limit from 16 KiB to 48 KiB, and sends a message with every v2 permission rejection, because stock 2.4.1 and 2.4.2 treat a rejection without one as a shutdown interruption. None of it ships in the npm package.

### Fixed

- **Session index shape.** A project session index that parses as JSON but whose root is not an object with a `sessions` array, such as `{}` or `null`, is now treated like a corrupt index: the next recovery-capable read or update copies it to a `sessions.json.corrupt-<UTC timestamp>` sibling and starts a fresh index. Row lookups skip entries that are not session records.
- **Read-only VS Code constraints inspector.** The VS Code standing-constraints inspector only peeks at each session index. A malformed index is reported and left unchanged; opening the inspector no longer backs it up and resets it.

### Upgrade

- **OpenCode v2 hosts.** Quiesce the v2 host and keep a copy of its native home before the first 2.4.2 start ([host switching](docs/OPERATOR-GUIDE.md#switching-opencode-hosts-and-rollback)). Then upgrade the host to 2.4.2, run `npm install oc-arkive@7.0.0` in the npm install root (for example `/absolute/install`), and restart it. The `plugins` entry keeps naming `/absolute/install/node_modules/oc-arkive/dist`.
- **Rolling back to 6.0.0.** This has not been exercised end to end, for a v1 plugin downgrade or for a v2 host. 6.0.0 cannot read a session or feature constraint register over 8,000 UTF-16 code units, so it can neither edit nor clear one, while 7.0.0 accepts up to 16,000. The registers live in the project's `.hive/` directory, which stays in place. Before you stop 7.0.0, follow the [rollback procedure](docs/OPERATOR-GUIDE.md#rolling-back-to-600): settle live writers, save every directive's exact text, and check every session and feature register, including those child sessions captured. With the operator's approval, remove only directives that no longer apply, through guarded constraint edits, and do not continue a child whose captured register is over the limit; a saved copy does not keep a directive active. If the directives that must stay in force do not fit in 8,000, postpone the rollback. Then stop the host. Set a v1 plugin entry to `oc-arkive@6.0.0`, or restore the 2.3.2 home, run `npm install oc-arkive@6.0.0` in the npm install root and start 2.3.2.
- **OpenCode v1 hosts.** Update the plugin entry to `oc-arkive@7.0.0` (or refresh the cached `@latest` package), restart the long-lived process that loads the plugin, and send a new message in each session before using Hive tools. The v1 floor stays 1.18.30.
- **Tool result consumers.** Update custom instructions, commands and scripts that read the changed fields: finished-row fields and `dependsOn` from `hive_status` (add `detail: 'full'`), `path` or `taskList` from plan outlines, the `constraints` string from constraint tools, constraint or session fields from `hive_feature_select`, entry `briefing` text from Worklog reads, and exploration content from `hive_explore_update`. Parse JSON results instead of matching their indentation.
- **`hive-core` callers.** Code built on the workspace `hive-core` library replaces the removed APIs: read and write context through `ContextService.read` and the guarded `create`, `replace`, `edit`, `append` and `archiveSelected` methods, and read session bindings from the project session index through `SessionService`'s global methods.
- **VS Code.** Install the matching `vscode-arkive.vsix` from the v7.0.0 GitHub Release.

### Known limits

- The v2.4.2 evidence is wiring only: the harness wiring run and the credential-free preparation of a supervised exercise, with 64 of 64 qualification checks, passed on stock v2.4.2 with scripted model providers. The one live supervised exercise with a real model ran on stock v2.4.1, on commit `81e850f3` before the 2.4.2 move. Neither is a support claim for other v2 releases, and neither measures whether other models or providers follow the guidance.
- Rolling back from 7.0.0 to 6.0.0 has not been exercised end to end on either host.
- Instruction and skill changes are checked by wording and delivery tests. Those tests do not measure whether a model follows the guidance.

## [6.0.0] - 2026-11-22

`oc-arkive` 6.0.0 moves its OpenCode v2 entry to OpenCode 2.3.2 and replaces the persisted background board with live child status and cancellation on v2. It adds councils resolved through `hive_councils_list`, Exploration frontiers, and nine v2 Code Mode reads grouped under one `hive` namespace. The major version carries the breaking changes below: two tools and one command are removed, council configuration drops its cap and exclusion settings, and the v2 entry no longer supports OpenCode 2.0.26. The v1 entry keeps its 1.18.30 floor. Each host now registers 50 Hive tools and 17 commands, compared with 49 and 18 in 5.3.0. See [v6.0.0 release notes](docs/releases/v6.0.0.md).

### Breaking

- **Council resolution runs every listed seat and has no fallback.** `council.maxMembers`, `council.groups.<name>.maxMembers` and `council.excludedAgents` are ignored. Files that still set them load and validate, and the JSON schema marks them deprecated. Every usable seat a group lists now runs. An unknown council, or one with no usable seat, is an error and launches nobody; resolution no longer falls back to the default group. `council.defaultGroup` still selects the council when none is named, `council.groups` still replaces a whole group by name, and the four built-in groups (`design`, `decision`, `minimal-change`, `documents`) keep their rosters.
- **The persisted background board is removed.** `hive_background_reconcile` and `hive_background_reconcile_batch` are gone, and Hive no longer writes `.hive/background-jobs.json` or `.hive/runtime/opencode-v2/background-jobs.json`; files left by earlier releases are unread. Each host now registers 50 Hive tools. On v2, `hive_background_status` and `hive_background_cancel` read and interrupt the calling session's direct children live and record nothing: status lists the children that still have work running, or reads whether one child's whole session tree has settled, and cancel interrupts one child's active execution, which does not stop shell commands or descendant jobs it already moved to the background. On v1 both return `unsupported_on_host`, because `task()` calls block. The `OPENCODE_EXPERIMENTAL_BACKGROUND_SUBAGENTS` gate, the v1 background appendix, the `background-delegation` skill and the VS Code **Background Jobs** view are removed; the VS Code **Repositories & Work** view shows each worker's recorded sessions instead.
- **`/council-directive` is removed.** Ask in prose for a draft directive instead. Each host now registers 17 commands, down from 18.
- **OpenCode v2 is qualified on 2.3.2 instead of 2.0.26.** The v2 entry now builds against `@opencode/plugin` and `@opencode/client` 2.3.2 and Effect 4.1.0, the releases the 2.3.2 plugin SDK depends on, and takes tool errors, model references and provider IDs from the host's own `@opencode/plugin/effect`. `oc-arkive@5.3.0` failed to activate on 2.3.2 (`Schema.isStartsWith is not a function` while loading the v2 adapter), and this version does not support 2.0.26. The `effect` peer range is now `>=4.1.0 <5`. v1 keeps its 1.18.30 floor.

### Added

- **`hive_councils_list({ name? })`.** A read tool resolves one council: the named one, or the configured default when no name is given. Its result carries a `notice`, the configured `councils` with their names and descriptions, the `selected` council, and the `skipped` seats with a reason: `not_registered`, `not_available`, `example_template`, `ineligible_base` or `duplicate`. It then has either `ok: true` with the seat `members` (name, base role and description) or `ok: false` with a `reason`: `unknown_council` for a blank or unmatched name, or `no_usable_seats`. It dispatches nobody. Among Hive roles, six hold it: `hive-master`, `swarm-orchestrator`, `hive-builder`, `architect-planner`, `dash-reviewer` and `vulnerability-review-primary`. It is refused in every child session, so a subagent, including a delegated Architect, returns a council request to its parent instead. An unmanaged top-level agent, such as native `build`, keeps whatever its native permissions allow, as for other Hive tools. It adds one tool to each host.
- **`council` skill.** A packaged skill owns the council procedure: draft a directive, decide who can convene, resolve the council, brief the seats read-only, and synthesize. An agent loads it when you ask for a council, when a condition in your instruction or standing constraint to use a council is met (for example "use council if you get stuck"), or when you ask for a draft directive. Being stuck is a trigger only under such an instruction or constraint. The stuck worker then returns a council request, the primary decides whether to convene, and it continues with a fresh worker only when the council resolved the blocker.
- **Exploration frontiers.** `hive_explore_read` and `hive_explore_update` record one investigation in any domain, such as debugging a failure, auditing a surface or researching a question, under `.hive/explorations/{active,closed}/`. An exploration holds a goal, an optional `subject`, a keyed frontier of targets (`open`, `covered`, `blocked` or `dropped`) and keyed observations (`confirmed`, `hypothesis` or `refuted`). Updates require `expectedRevision`, and an optional `operationId` makes a retry return `replayed: true` instead of applying twice. Closing an exploration as `concluded` or `abandoned` is final; a follow-up starts a new exploration that names the closed one in `priorExplorationId`. Every Hive role can read explorations. Only primary sessions can update them, and the executor also checks the role and live parent. Exploration entries are agent-recorded notes, not verified results. The VS Code watcher ignores these files. These two tools are counted in the 50 tools per host.
- **`security-audit` skill and the `/vuln-review` audit method.** The vulnerability review primary and its `vulnerability-reviewer` specialists load the packaged `security-audit` skill. A review maps entry points, trust boundaries and the shared defenses that guard them, then sends specialists in waves and keeps a broad audit's progress in an Exploration frontier. Each material candidate is challenged in a fresh reviewer session that did not propose it, and each surviving root cause is swept for the same pattern elsewhere in the repository. Reports list confirmed findings, unresolved leads and coverage. The review stays source-first and read-only. A local simulated pentest runs only when you ask for one, as a runtime exercise against a disposable local instance bound to loopback. The disclosure limit on external research now also applies to the Investigators and Helpers a review dispatches.
- **Configurable review primaries.** `dash-reviewer` and `vulnerability-review-primary` accept `model`, `variant` and `autoLoadSkills` in `~/.config/opencode/agent_hive.json`, and `model` and `variant` in `.hive/agent-hive.override.json`. Without these settings both roles behave as before. Both names stay reserved against custom agents and refuse description overrides.

### Changed

- **v2 Code Mode reads share the `hive` namespace.** Under the default `readTransport: "codemode"`, nine reads run inside Code Mode: `hive_repositories_status`, `hive_repositories_discover`, `hive_git_snapshot`, `hive_task_trace_content`, `hive_worklog_list`, `hive_worklog_read`, `hive_checkouts_list`, `hive_checkout_brief` and `hive_explore_read`. 5.3.0 ran three of them in Code Mode. The registrar groups the nine in one Code Mode namespace, `hive`, so code calls `tools.hive.worklog_read`, and one script can chain reads such as `hive_checkouts_list` and then `hive_checkout_brief`. The host joins the namespace and the local name back into the same `hive_*` tool ID, so permissions, role grants and the execution guard see the usual names. A read that the catalog folds away is found with `search({ namespace: "hive", query: "checkout brief" })`. Every other Hive tool, including `hive_worklog_record`, `hive_explore_update`, `hive_background_status` and `hive_background_cancel`, stays a direct call. Role grants and permissions are unchanged. `readTransport: "direct"` still makes all 50 tools direct calls outside any namespace. A Hive role agent whose permissions deny `execute` gets a notice naming the Code Mode reads its role is granted. The `/worklog` and `/merge-to-main` commands name the transport of the reads they use in their own text, because they can run in an agent that has no Hive system prompt. v1 is unchanged.
- **`/council` is a thin entry to the `council` skill.** It accepts ordinary prose, binds no agent, and runs under whichever agent is selected. A council can also start from a prose request or instruction without the command.
- **Council seat eligibility.** A seat must derive from one of six base roles: `scout-researcher`, `plan-reviewer`, `code-reviewer`, `simplicity-reviewer`, `approach-advisor`, and now `vulnerability-reviewer`. Foragers, Investigators, Hive Helper and primaries are refused. The starter example-template agents are still skipped. The convenor and every seat work read-only by instruction. The host does not sandbox them. Reviewer seats hold context-write tools and shell, and Scout seats hold shell.
- **Implementing workers leave a recorded break and a contract-caller record.** When an implementing worker adds or changes a behavior test, the `test-quality` skill now asks it to run one edit that breaks the behavior the requirement names, record the failing assertion, and reverse the edit, or to state the observed red run, exemption or obstruction that took its place. When a change removes, renames or narrows a contract that existing callers can observe, the task report (or the ad-hoc terminal return) lists the caller search and each caller's check: run, not run but runnable in the lane, deferred to a named later gate when it cannot run in the lane, or unresolved. Reviewers check the break record without running anything. The merging primary checks the caller record and holds the merge on each caller check that has not run until it runs or, when it cannot run in the lane, a later gate that will run it is confirmed; an unresolved check keeps the lane unmerged. When an operator asks for an independent Investigator check of an implemented task, it gets the requirement, binding decisions, candidate and verification guidance without the author's report or diff, and writes its expected outcomes before reading the candidate's implementation, tests, or the author's reports. Nothing triggers such a check automatically.
- **Wider Architect delegation.** The task permission of `architect-planner` now allows every council seat base on primary and child sessions, adding `code-reviewer`, `simplicity-reviewer`, `vulnerability-reviewer` and agents derived from them to Scout, Investigator, plan-reviewer, approach-advisor and Hive Helper. Its instructions use the three added reviewers only as seats of a council that a primary Architect convenes; that limit is instruction-bound, not a permission. A delegated Architect does not dispatch them and returns a council request to its parent. Architect still cannot dispatch implementation Foragers. On v2, a delegated Architect's helpers still need `experimental.subagent_depth` 2.

- **v2 subagent calls follow the 2.3.2 host, where every call runs in the background.** The call has no `background` field and returns a launch receipt, `running` with the child's `sessionID`. The host then posts a `<subagent>` report each time the child stops. A `state="running"` report is interim, because the child's own background work continues, and `completed`, `error` and `cancelled` are terminal. A v2 system prompt section maps instructions that call a `subagent()` call blocking onto waiting for the matching terminal report, and forbids lifecycle decisions from a receipt or an interim report. Hive records nothing per launch; agents wait for the final report and read `hive_background_status` only when a child's liveness is uncertain.
- **v2 continuations are limited to settled children of resumable roles.** A `sessionID` continuation is allowed only for `forager-worker`, `forager-investigator`, `architect-planner`, custom agents derived from them, native `general` and unmanaged agents, on the agent the child already runs; Scouts, reviewers, advisors, `hive-helper` and native `explore` are one-shot. The child's binding must fit the parent's current route, and a follow-up marker that Hive cannot resolve or that names another task or run is refused; a follow-up without a marker keeps the child's task or run, and a Forager gets that task's brief. Agent prompts and skills now allow one or two bounded follow-ups to a settled resumable child, such as review fixes in the same lane, and keep a fresh child for a new task, an independent review, or a retry. Hive refuses a `sessionID` continuation while the host still lists a job for the child or a descendant (running, or settled with a report not yet delivered), while any session in the child's tree has a queued inbox item or an active execution, or while one of those signals cannot be read. The tree comes from the session list, so a descendant that no job names is still checked. It reads them through Hive's verified reader before the host runs, and again at the progress barrier after any permission prompt, so a continuation without a working reader is refused. The reader uses the `server` option when it is set. Without `server`, it uses the managed local service, but only when the service registration names the OpenCode process that loaded the plugin and a numeric loopback URL, as with `opencode serve --service`.
- **v2 automations are left to the operator.** OpenCode 2.3.2 offers automation tools when automations are enabled. An automation can later prompt a session or start a subagent child outside the `subagent` call Hive checks, and pausing or deleting one changes the project's schedule. Hive roles, native `general` and `explore`, and every child session are refused `opencode_automation_create`, `opencode_automation_resume`, `opencode_automation_pause` and `opencode_automation_delete`; listing automations stays native. Hive registers the same tools as default permission denies for its agents and for `general` and `explore`. A top-level agent Hive does not register keeps native automation authority, and existing automations stay the operator's to manage.
- **Engineering guidance.** The shared Engineering Judgment block, `simplicity-reviewer`, `code-design-principles` and the complexity review and audit skills limit test seams to natural boundaries or deterministic failure-mode proof, reshape a shared internal helper together with its callers when it forces glue or flags and every affected caller is in scope, keep coherent functions and files intact instead of splitting them for length, and preserve existing determinism. The wording checks confirm the text is present; they do not measure whether a model follows it.
- **Exercise observations.** A supervised installed-host exercise now keeps the identifier of each loaded skill and, for the plugin's Hive tools, the result and error text up to 4000 characters. Native tool results stay out, and the trace and Git snapshot tools export an omission marker. The credential scan over exported evidence also checks JSON-unescaped forms of the text.

### Fixed

- **Variants after a model change.** Hive resolves an agent's model and variant as a pair at each configuration layer, so a layer that changes the model no longer keeps a variant chosen for a different model. This covers both OpenCode registration paths.
- **Council agreement.** The council synthesis counts agreement and dissent only among seats that gave a recommendation, states how many that is, and cites an evidence-only seat as evidence.

- **Disabled agents on OpenCode v1.** Hive now keeps `agent.<name>.disable: true` from your OpenCode configuration for the agents it registers with mode `subagent`; its registration previously overwrote it. On `architect-planner` and the primaries, Hive's registration still overwrites it. A disabled seat is reported as `not_available` and drops out of councils, and a disabled reviewer drops out of the v1 `/dash-review` and `/vuln-review` rosters. On v2, council seats are checked against the host's agent list when `hive_councils_list` is called, and a Hive subagent you changed to `mode: primary` is also reported as `not_available`.

### Upgrade

- **Council members.** Every usable eligible seat is now selected, including seats that a cap or `excludedAgents` used to keep out. An eligible seat derives from one of the six seat base roles, and resolution still skips one that is `not_available`, an `example_template` agent or a `duplicate`. Entries in `excludedAgents` for ineligible agents, such as orchestration and worker agents, need no action, because resolution still skips those agents. The reported reason is `ineligible_base` or the reason of an earlier check, such as `not_registered`. To keep an eligible seat out of a group you declared in `~/.config/opencode/agent_hive.json`, remove it from that group's `members`. A file with `excludedAgents` and no entry for a group inherits that built-in group, so there is no `members` list to edit: add an override for the group under `council.groups.<name>` with the members you want, as in the [README example](packages/opencode-hive/README.md#council-config). Before the first council after upgrading, ask a primary agent to call `hive_councils_list` and check the resolved roster.
- **Disabled agents on v1.** A Hive subagent you disabled in OpenCode configuration now stays disabled. Remove `disable: true` from any Hive subagent you still want to use.
- **OpenCode v2 hosts.** Quiesce the v2 host and keep a copy of its native home before the first 2.3.2 start, because 2.3.2 migrates the native database in a way 2.0.26 cannot read back ([rollback](docs/OPERATOR-GUIDE.md#switching-opencode-hosts-and-rollback)). Then upgrade it to 2.3.2, install this version into the directory its `plugins` entry points at, and restart it. Keep the entry pointed at the installed `dist` directory; 2.3.2 refuses a file path there. To stay on 2.0.26, keep `oc-arkive@5.3.0`. If agents continue children with `sessionID`, they need a working reader. Without `server`, Hive uses the managed local service, with no reader settings, when the service registration names the OpenCode process that loaded the plugin and a numeric loopback URL, as with `opencode serve --service`. Any other host process, such as a separately started server, needs the `server` option, and when `server` is set Hive reads only that server.
- **OpenCode v1 hosts.** Update the plugin entry to `oc-arkive@6.0.0` (or refresh the cached `@latest` package), restart the long-lived process that loads the plugin, and send a new message in each session before using Hive tools. The v1 floor stays 1.18.30.
- **Removed tools and command.** Remove `hive_background_reconcile` and `hive_background_reconcile_batch` from custom instructions and scripts. Where you used `/council-directive`, ask in prose for a draft directive. Hive does not read or delete the `background-jobs.json` files earlier releases left.
- **VS Code.** Install the matching `vscode-arkive.vsix` from the v6.0.0 GitHub Release. The **Background Jobs** view is gone; worker sessions appear under **Repositories & Work**.

### Known limits

- Host qualification ran on stock v1.18.30 and v2.3.2 with scripted model providers. It establishes wiring, not real-model judgment, and is not a support claim for other v2 releases.
- On v2, a native allow rule that applies after Hive's default permission rules, such as a global `"*": "allow"`, makes more Hive tools visible to an agent, including a grouped `hive` read its role is not granted, such as `hive_repositories_discover` for an Investigator. The Code Mode catalog and `search({ namespace: "hive" })` then list that read, and Hive's role guard still refuses the call. With stock permissions, or with an exact native deny for that agent, the restricted read stays hidden.
- Instruction and skill changes are checked by wording and delivery tests. Those tests do not measure whether a model follows the guidance.

## [5.3.0] - 2026-11-19

`oc-arkive` 5.3.0 adds retained checkouts: named, long-lived branch checkouts, such as a release line beside `main`, that task and ad-hoc workers integrate into when a caller names one as their target. Merges that apply a commit now write an integration receipt, and `hive_checkout_brief` uses those receipts to report which Hive work one checkout holds relative to another. The VS Code companion replaces its Tracked Repositories view with Repositories & Work and can remove the record of a retained checkout whose directory is gone. Each host now registers 49 Hive tools and 18 commands, up from 42 and 13 in 5.2.0. Host support is unchanged: OpenCode v1 has a floor of 1.18.30, and v2 is qualified on 2.0.26 only. See [v5.3.0 release notes](docs/releases/v5.3.0.md).

### Added

- **Retained checkouts.** Seven tools manage a retained checkout `<repoId>/<slug>`; a project without `.hive/repositories.json` has the one repository `root`. `hive_checkout_create` makes a managed linked worktree at `.hive/checkouts/<repoId>/<slug>/` on a new branch from `baseRef`, or on an existing branch checked out nowhere else. `hive_checkout_register` records a checkout the project already configures at its current branch; Hive never creates, moves or removes a registered checkout or its branch. `hive_checkouts_list` lists every repository with its retained checkouts and its task and ad-hoc workers, and `hive_checkout_inspect` reads one checkout, optionally with its local paths and a cleanup proposal. `hive_checkout_readiness` declares or clears a primary's readiness statement pinned to the checkout's current commit; Hive runs no verification of it and gates nothing with it, and inspection reports `headMoved` once the checkout moves past that commit. `hive_checkout_cleanup` removes an unreferenced checkout at the identity its cleanup proposal returned; it refuses while an unfinished task, a targeted worker or another checkout's next-target declaration names the checkout, while a source that could name it cannot be read, or while an interrupted worktree operation guards its repository. It keeps the branch unless `deleteBranch` proves containment in another retained checkout or discards it at an exact commit. Each checkout has a record at `.hive/checkouts/<repoId>/<slug>.json`, and `.hive/repositories.json` does not change. Only Hive, Swarm and Hive Builder primary sessions change retained checkouts; every Hive role can list them.
- **Explicit worker targets.** A worker binds to a retained checkout only when the caller names it: `target` on `hive_task_create`, a plan task's `**Hive target**: <repoId>/<slug>` line, or `target` on `hive_adhoc_worktree_create`, which also accepts a `baseRef` so a run can start from another checkout's tip. Hive never picks a target from the current checkout. A targeted worker is one worktree in the target's repository on branch `hive-targeted/task/{feature}/{task}` or `hive-targeted/adhoc/{runId}`. Its inspection reports the retained checkout as its `target` and adds `targetBinding`, it merges with the scalar `sourceCommit` and `expectedTarget`, and a binding whose checkout changed branch or whose record changed or is gone returns `TARGET_MISMATCH`, while one whose checkout cannot be read returns `GIT_OPERATION_FAILED`, both without mutation. Untargeted workers, their paths, branches and pins are unchanged. Agent guidance records one repository and one immediate target for new tracked-write tasks, and announces or asks about target choices instead of assuming the project root.
- **Integration receipts.** Every task or ad-hoc merge that applies a commit writes a write-once receipt at `.hive/provenance/integrations/<sha>.json` for the resulting commit. It links that commit to the feature task or ad-hoc run. An ad-hoc receipt also names the run's Worklog when the host recorded one at create, and a receipt names the session and agent that called merge when the host knows them. A squash or rebase receipt lists the receipts of the commits it rewrote. The host stamps the Worklog and the caller, so no tool gains an argument. A Worklog reference is a pointer, and the checkout brief reports a named log it cannot read as a gap. No-op merges write no receipt. Receipts are advisory and gate nothing; when `provenance.status` is `failed`, the Git result stays and the source placement is retained for inspection.
- **Checkout brief.** `hive_checkout_brief({ id, against? })` compares a retained checkout with a destination checkout, which is `against` or the source's declared readiness `nextTarget`. It returns ahead and behind counts, commits and changed files, the receipts the source brings that the destination does not hold with their task records or Worklog headers, receipts the destination already holds, unattributed commits and the gaps it could not establish. Every list has a fixed cap. It writes no Hive state and runs no fetch command; a Git build that predates `GIT_NO_LAZY_FETCH` can still lazy-fetch a missing object in a partial clone.
- **Child session association.** A dispatch whose first non-empty line is `Hive task: <task-folder>` or `Hive run: <runId>` records that task or ad-hoc run on the child's session record once the host reports the actual child, for any agent. A task line needs a feature the parent explicitly selected that has that task, and a run line needs an ad-hoc run with a worktree in this project. A line Hive cannot resolve associates nothing, and each later dispatch to the same child replaces or clears the association. The association does not change routing or continuation rules.
- **Repositories & Work in VS Code.** The Tracked Repositories view is replaced by one tree per configured repository showing the repository checkout, retained checkouts with their recorded readiness and next destination, temporary workers nested under the checkout they are bound to, and, on expansion, local branches no Hive record represents. Workers without a resolvable target appear under **Other workers / unresolved**, and unreadable records stay visible with their problem. Session and background job activity appears only when a record names the exact task or run. Rows offer **Open in New Window**, **Open in Terminal**, **Copy Path**, **Copy Branch Name** and **Copy Commit SHA**; the view has no merge, rebase, push, branch deletion or worktree cleanup actions.
- **Stale checkout record removal in VS Code.** **Remove Stale Hive Record...** on a `Missing` managed retained checkout inspects it again, lists anything that still references it, and otherwise deletes only its record file after one confirmation. It reads Git without changing it, so the branch and Git worktree registrations stay.
- **Workflow commands.** `/investigate [problem]` diagnoses from evidence and proposes a fix with success criteria without changing product code. `/walkthrough [subsystem or change]` explains how a subsystem works now, or what a finished change did, through the `how` skill. `/merge-to-main [steering]` resolves the source, the intended main destination and dirty state, checks the selected agent's integration authority before acting, reviews the combined result against the destination and verifies it there. `/handoff [next job]` writes one copyable, self-contained assignment for another agent and records nothing. All four bind no agent or model and take plain-language steering, like `/implement`.
- **Reviewer-first test quality.** The packaged `test-quality` skill owns outcome/oracle and duplicate-coverage guidance formerly under TDD. Code and simplicity reviewers load it for relevant assertions, coverage claims, and duplicate tests. `/test-audit [paths or natural-language scope]` routes a report-only suite audit to `dash-reviewer`; remediation requires an explicit follow-up implementation request. Findings preserve unique coverage and state sampling limits. Guidance and delivery checks do not establish model compliance.
- **Test-quality prune mode.** An explicit imperative request or worker assignment to prune, rewrite or remove weak or redundant tests is itself the implementation request for `test-quality`'s prune mode. It works within the named scope, under the active role's own implementation lifecycle, and asks when no scope is settled. The method in `references/prune.md` establishes a baseline, classifies tests, probes doubtful deletions with a single fault and removes support code only inside the settled scope. Reviews, audits and read-only roles stay report-only. The mode is adapted from caldoai's `prune-tests` under MIT, recorded in the skill's `UPSTREAM.md`.
- **`modern-web-guidance`.** A bundled skill holds 208 guides adapted from GoogleChrome's modern-web-guidance v1.0.0 as local Markdown with category indexes and no CLI or network access, plus a codebase UI/UX audit and modernization workflow. The Engineering Judgment block names it as a conditional load for UI/UX audits, frontend modernization and browser-facing HTML, CSS, DOM, forms, client-side JavaScript, accessibility, Core Web Vitals and browser security work; backend, infrastructure, build-tool configuration and copy-only edits do not trigger it. `stop-design-slop` keeps visual composition and hierarchy. The Apache-2.0 and CC-BY 4.0 notices ship with the skill.

### Changed

- **Writing for the reader.** The writing baseline asks agents to preserve claim strength while making text understandable on the first read. It asks them to explain missing context for readers outside the conversation and separate packed conditions. The writing skills also clarify procedure order and limit rhythm repairs to the passages that need them. They do not impose sentence caps, a controlled dictionary, a modal ban, or a ban on contractions.
- **Directional prose rules in the `unslop` baseline.** Every role's writing baseline now asks for a non-human subject with a verb it can literally perform, literal verbs and adjectives, sentences that end on their fact, and headings that name their content. Each rule carries one before/after pair. A trailing contrast stays when it answers the reader's question or corrects a value they have seen, and guards, required limits, unrun checks, and unknowns stay as separate sentences. A limit on evidence is written as what was done and what was not, and the agent instructions that stated evidence limits as a contrast now use that form with the same guards. `writing-for-humans`, `stop-slop`, and `humanizer` carry the depth and examples. Report templates use the new labels "Rationale and Tradeoffs" (approach advisor), "Equivalence" (simplicity reviewer), "Failure mode" and "Vulnerability cause" (adversarial review), and "Mechanism" and "Key files" (`how` explanations). The wording checks confirm the text is present; they do not measure whether a model follows it.
- **Fit-based implementation choice and structural proposals.** The shared Engineering Judgment block now chooses implementations by fit, not presence: existing code is credited for proven behavior, integration, and avoided migration, and a replacement for the responsibility it takes over after adaptation, upkeep, and work left to callers. When code implements a general capability such as parsing, scheduling, locking, retries, or dates, or accumulates its edge cases, agents check whether a platform feature or maintained package could take it over, and stop once fit and tradeoffs are clear. A boundary stays, even with one caller, when deleting it would push its concept, invariants, ordering, or dependencies onto callers. A simpler design that makes unrequested behavior, contract, or external-dependency changes is stated with its delta and dependents for an operator decision before code or tests change; a test alone does not bar the proposal, and binding requirements hold until their owner changes them. The simplicity reviewer and the `complexity-review` and `complexity-audit` skills classify by the delta against behavior that predates the reviewed change (current behavior in an audit or a named scope without a diff), public contracts, and external dependencies: an alternative that changes one of them, or that reaches callers beyond the reviewed scope, is never a finding, even when a dependent relies on it, and is reported as a structural proposal that names those dependents, with delta, cost, and open evidence. Removing speculative behavior that the reviewed change itself added stays an ordinary finding. A structural proposal leaves the assessment label unchanged and authorizes no change by itself. Review follow-up reports each proposal with a disposition and reason; one that changes behavior, a contract, or external dependencies needs operator approval (and a plan amendment where a plan governs) before it is implemented, and an implemented proposal is verified and re-reviewed. A deferred or declined proposal does not block acceptance or reopen review. `/dash-review` reports structural proposals separately from findings as operator decisions; they skip the challenge step, their open evidence is not a review gap, and they do not block `No action`. Foragers add a new external dependency only when the assignment or plan explicitly authorizes it and otherwise return it for an operator decision, which a primary obtains before authorizing such a returned change, and the approach advisor asks for justification of custom machinery that rebuilds what a maintained option provides. The wording checks confirm the text is present; they do not measure whether a model follows it.
- **`/grill` next step.** `/grill` now pressure-tests supplied context until scope and acceptance criteria are agreed, then recommends the step the result warrants: a direct answer, `/implement`, `/hive-plan` or `/investigate`. When that step needs another agent, it names the agent instead of switching. `/grill` and `/interview` record each question-tool exchange in ordinary reply text and close with a complete chronological readback of the questions, offered options and answers.
- **Scoped verification.** `verification` finishes a scoped change with fresh, executed proof of what it changed and the consumers it reaches, plus required gates, without needing an earlier whole-product pass. A check counts as affected when an input it reads changed, and a focused pass is reported as proof of what it exercised. `project-verification` separates reusable agent-only controls from shared tooling and allows a small verified improvement to an existing verification recipe inside already-authorized work when a real gap blocked its proof. Integrated verification runs on the actual integration target after merge.
- **Writing guidance.** Writing skills route by the task and actual defects regardless of text length. The writing audit prioritizes comprehension, identifies quantities and comparisons without inventing missing facts, and grounds kept qualifications and exclusions in their consequence for the reader. Personal voice overlays are selected from the artifact. The `humanizer` check script adds eight counts, still only flags and exits 0, and lists the false alarms each count keeps. `stop-design-slop` adds product-derived direction, craft diagnostics and proportionate refinement adapted from heydamir/unslop with attribution.
- **Warm skill cache reuse.** The native skill materializer predicts the host-rendered skill tree digest in memory and reuses an existing generated directory before creating a temporary staging copy. A cache miss still stages the full copy.
- **Feature completion warnings.** `hive_feature_complete` adds a `remainingWorkers` warning listing the feature's task workers that remain in the checkout inventory, including a worker whose checkout is gone while its branch remains. Completion still changes only feature metadata.

### Fixed

- `/council` now accepts ordinary prose on both OpenCode hosts. It displays all configured, filtered rosters so the agent can select an explicitly requested group or use the configured default, with visible fallback and no-usable-seat errors. `/council-directive` recommends natural-language invocation.
- `/implement` now uses ordinary `$ARGUMENTS` command templates on OpenCode v1, like `/grill` and `/interview`, so clients that expand templates before sending supplemental context retain ordinary steering text. Native host substitution semantics apply; the former literal-text guarantee is removed. The command keeps the selected agent and model, and OpenCode v2 continues to pass arguments directly to the renderer.
- **Worker ownership and rollback.** Create, merge and cleanup check that a worker record describes the placement it sits at, and a placement without its own record cannot create, adopt, integrate or delete a branch that another record in its group names. Ad-hoc cleanup no longer removes a task's worker. Every create records `createUnconfirmed: true` until its own checkout is confirmed; merge refuses such a worker with `CREATE_UNCONFIRMED`, and cleanup keeps a checkout it cannot show is Hive's. A failed integration counts as restored only after the target's path, branch, commit, Git operation state and tracked tree are verified; otherwise it returns `ROLLBACK_FAILED` and keeps its pending markers. Merge preflight refuses stopped revert or squash state and checkout locks with `GIT_OPERATION_IN_PROGRESS`. Worker records stay while their branches remain, and `hive_checkouts_list` reports partial, unconfirmed or mismatched placements as errors.
- **Plan, task and feature publication.** Approval binds to validated plan content, archived lifecycle state is preserved, and sync and manual creation no longer leave phantom or partially published tasks. A task folder is published with its `status.json` and `spec.md` in one rename. Existing features resolve without interference from a corrupt sibling, metadata updates are serialized, and failures after publication say that the feature or task exists so it is not created twice.
- **Context guards.** Named reads present the exact `revision` and `contentHash` guards before document content, malformed and mismatched guard values are explained, an incomplete write guard is rejected, and BOM bytes are preserved in reads and appends. A live context writer is reported as retryable, and ambiguous or nonexistent feature mutations are rejected before any storage is created.
- **Trace evidence.** Session traces close complete user input steps, keep errors in chronological order with synthetic provenance, count compactions accurately, and distinguish authorized history failures from denied access.
- **Background observations.** The board reports unconfirmed launch recording and conflicting terminal evidence, keeps notices until they are acknowledged, and validates archive transitions under lock.
- **Work activity association.** Unresolved peer placements count when deciding whether a task association is unique, so the VS Code view shows ambiguous activity instead of assigning it to one worker.

### Upgrade

- **Before installing.** Finish or abandon live workers. Older binaries must not execute or recover newly targeted work, so stop them before using retained checkouts or worker targets.
- **From a release before 5.2.0.** Install 5.3.0 directly, without installing 5.2.0 first. Before installing or restarting, stop every older OpenCode process, its workers and Git children, and every VS Code instance that can write the same project or the shared global Hive configuration. With those writers confirmed stopped, remove only confirmed legacy state locks and `.plan-patch.lock` directories. Keep `.hive/.operation-locks/` entries and interrupted-operation markers for recovery, and keep the permanent `.hive/.locks/` and global `.hive-lock` anchors. After starting 5.3.0, recover retained operations with `hive_worktree_recover` before ordinary worktree mutations, using fresh digests and confirming the operation processes stopped, and supply `historyIntent` to merge callers. The 5.2.0 upgrade below and the Operator Guide give the full procedure.
- **OpenCode v1.** Update the plugin entry to `oc-arkive@5.3.0` (or refresh the cached `@latest` package), restart the long-lived process that loads the plugin, and send a new message in each session before using Hive tools.
- **OpenCode v2.** Install `oc-arkive@5.3.0` into the dedicated directory, keep `plugins` pointed at its `dist` directory, and restart the host after the installed package changes.
- **VS Code.** Install the matching `vscode-arkive.vsix` from the v5.3.0 GitHub Release to get Repositories & Work.
- **Existing state.** 5.3.0 reads existing untargeted state, and no migration flag is required.

### Known limits

- The qualification on stock v1.18.30 and v2.0.26 with scripted providers does not cover the seven retained checkout tools or the `/investigate`, `/walkthrough`, `/merge-to-main` and `/handoff` commands. The v2 qualification still covers 2.0.26 only.
- Readiness is a primary's statement, not a verification result. Receipts show that an integration happened, not that its change is still in effect or that checks ran.
- The cleanup reference scan and the VS Code stale-record scan are not transactional against task writes. Stop agents that could make a task name the checkout until the removal returns when that assurance matters.
- Instruction and skill changes are checked by wording and delivery tests. Those tests do not measure whether a model follows the guidance.

## [5.2.0] - 2026-10-31

`oc-arkive` 5.2.0 adds the Investigator role, crash-safe native locks and guarded worktree recovery. It also requires an explicit history intent for integration. This minor version intentionally carries the compatibility changes below. See [v5.2.0 release notes](docs/releases/v5.2.0.md).

### Breaking

- **Explicit integration intent.** `hive_worktree_merge` and `hive_adhoc_worktree_merge`, and their core service APIs, require `historyIntent` with no default. `preserve-source` permits only normal merge and preserves source ancestry and messages. `rewrite-private` attests that all selected source-only history is private and permits squash (the default) or rebase. Merge and squash commits require a subject, blank line and descriptive body; rebase refuses a nonblank message.
- **Native locking and coordinated upgrades.** Hive now depends on `koffi@2.16.3` for operating-system locks and refuses lock-dependent operations if the native backend cannot load. Older hosts do not participate in this protocol. Stop every older OpenCode process, worker, Git child and VS Code instance that can write the same project or shared global configuration before upgrading or restarting. Preserve current `.hive/.locks/` anchors and global-config `.hive-lock` anchors; handle legacy locks and interrupted operations through the documented upgrade and recovery procedure.
- **VS Code minimum.** The extension now requires VS Code 1.67.0 instead of 1.64.0 because Koffi requires Node 16. Its VSIX includes the native loader and prebuilt binaries. Runtime locking has been exercised on Linux x64 under Node and Bun; other packaged platforms are not claimed validated.

### Added

- **Investigator role.** `forager-investigator` is a built-in subagent and custom-agent base for standalone diagnosis, experiments, and verify-only checks. It can conclude from source and evidence alone, runs source-changing probes only in a primary-owned disposable placement, can exercise a runtime target such as a URL or environment without a Git placement, returns evidence and a conclusion, and commits nothing. Its Hive grants are reads and worktree inspection only; it gets the route snapshot but never a Forager task brief, report duty, or source pin, and it cannot delegate or ask questions. It loads `verification` by default and is not a council seat.
- **Shared experiment method.** Hive, Swarm, Hive Builder, Architect and the review primaries compose one Experiments method for authority, candidate, variants, placement, evidence destination, return and cleanup, including the guarded fallback to the original checkout for an unchanged candidate. An authorized implementation, debugging, investigation or feasibility mission covers its local disposable setup; planning or advice alone does not cover running code.
- **Guarded worktree recovery.** `hive_worktree_recover` lists and acknowledges interrupted operations and legacy operation locks. Recovery requires the exact operation ID, marker and observed-state digests, and an explicit `mutatorsStopped: true` attestation. It checks trusted workspace/repository linkage and open Git state, removes only the acknowledged records, and never replays an operation. Inspections expose `pendingOperations`.
- **Crash-safe locking and operation markers.** State and worktree operations use permanent native lock anchors. Worktree mutations lock the workspace and selected Git common directories, publish pending markers before effects, and retain markers after unknown outcomes. Durable marker publication and removal flush files and directories where supported; finalization failures report retained or unflushed bookkeeping without hiding the operation's result.

### Changed

- **Architect commissions experiments.** Architect, as primary or delegated planner (including under unified Hive), may dispatch Investigators but never implementation Foragers. A primary Architect may create and clean up ad-hoc experiment placements and never merges them; a delegated Architect returns those requests to its parent.
- **Review runtime exercises use Investigators.** `dash-reviewer` and `vulnerability-review-primary` dispatch Investigators for runtime exercises and can no longer dispatch `forager-worker` or its derivatives. Their review-only authorization rule is unchanged.
- **Integration outcomes and cleanup.** A source already contained in its destination returns `ALREADY_INTEGRATED` after identity, cleanliness and active-operation guards, before topology/local-data eligibility checks. Noncontained private content no-ops remain `NO_TRACKED_CHANGES`. Same-call cleanup rechecks source and target identity and proves source containment or verified private-rewrite completion as appropriate; a failed proof retains the placement.
- **Technical and product writing.** `writing-for-humans` adds audience-sensitive clarity checks and examples for actors, terminology, conditions, comparisons and evidence. Requested product-alignment notes use task-based sections with list-led ideas and brief commentary, with continuous prose where reasoning needs it.
- **Verification records.** `project-verification` keeps run-specific decisions and evidence in logs or untracked artifacts, while versioned guidance states shared current procedures, contracts and requirements. Explicitly required scientific provenance and reusable fixtures may remain versioned; required evidence survives cleanup. This includes commit `e592434f`.

### Fixed

- **Repository topology validation.** Legacy global `repositoryRoot`/`repositories` reads and migration no longer depend on unrelated agent settings being valid. Malformed JSON, non-object roots and invalid topology pairs still fail. Topology-only cleanup removes only the matching pair and preserves all other stored settings.
- **Lock-aware viewers.** The VS Code context view detects active native locks and legacy locks without writing during inspection, and ignores internal lock-file events to avoid refresh loops.
- **Durability fixture timing.** Durable-lock test fixtures allow bounded time for slower startup without changing production lock behavior.

### Upgrade

- Install `oc-arkive@5.2.0` and the matching VSIX after quiescing all older writers, including hosts sharing the global configuration. Restart the process that actually loaded the plugin and use fresh child sessions. Update custom merge callers with `historyIntent`. Existing plans, tasks, context and Worklogs need no wholesale format conversion. See the [Operator Guide](docs/OPERATOR-GUIDE.md#upgrade) for legacy-lock handling.
- OpenCode support remains v1 >= 1.18.30 and v2 qualified on 2.0.26 only. Packaged native binaries do not establish all-platform runtime validation.

## [5.1.0] - 2026-10-27

`oc-arkive` 5.1.0 adds Worklogs, exact-text context edits, plan sync status and a project-verification skill, and it changes how models are selected. This minor version number carries the breaking changes listed below, so read them before upgrading. The host support is unchanged: OpenCode v1 has a floor of 1.18.30, and v2 is qualified on 2.0.26 only. Each host now registers 41 Hive tools and 13 commands, up from 37 and 11 in 5.0.0. See [v5.1.0 release notes](docs/releases/v5.1.0.md).

### Breaking

- **Native model inheritance.** Hive ships no model for any role. `DEFAULT_HIVE_CONFIG` has no role models, the starter custom-agent templates name no model or variant, and `hive-core` no longer exports `DEFAULT_AGENT_MODELS`. A built-in role, custom agent or recovery summarizer without Hive `model` and `variant` uses the host's native model selection. Stored models, including values equal to the former generated defaults, are kept; delete a role's `model` and `variant` together to inherit.
- **Explicit model for every variant.** An effective `variant` needs an explicit Hive `provider/model-id` from the role's global entry, its project override, or a custom agent's Hive base role, and a supplied `model` or `variant` must be well formed. An invalid setting stops the plugin at startup with an error naming the file, property path and fix, instead of falling back to defaults; a native OpenCode model does not complete it. Hive's own writes check the global file on its own.
- **Temperature removed.** `temperature` is gone from `AgentModelConfig`, `CustomAgentConfig`, `TaskTraceSummarizerConfig`, the defaults and the schema. A legacy value of any type is ignored with one warning per read without invalidating the rest of the file, and Hive writes omit it. Hive sets no sampling options on either host.
- **Recovery summarizer selection.** Without `taskTraceSummarizer.model`, recovery uses the invoking caller session's model and variant. A v2 caller session without a model uses the host default with no variant only when that default names a provider package. A configured model alone uses that model's default variant, `variant` requires `model`, and a caller selection that cannot be established makes recovery unavailable, including a v2 caller session without a model whose catalog default names no provider package. `recovery.model.requested` adds `source`.
- **v2 subagent model control.** On OpenCode v2, a `subagent()` call that sets `model` for a built-in Hive role or custom agent is refused before the host runs it, including a value equal to the configured model or with a `#variant`. When the agent has an effective configured model, a same-agent continuation is refused unless the child's session model and variant equal it; an agent without one inherits and its continuations are not checked. An agent-switching continuation needs an idle child judged from the host's session agent as well as the Hive binding. Native `general`/`explore`, unmanaged agents and model-less inheritance are unchanged.
- **`writing-policy` is replaced by `unslop`.** The packaged `writing-policy` skill is removed with no alias, and the system prompt no longer carries a separate writing trigger. The bundled `unslop` skill is the shared philosophy and router for prose, messaging, and visual work, and every Hive role (all 14, including `dash-reviewer` and `vulnerability-review-primary`) and every custom agent is asked to load it before covered work. It is added where guidance is composed, not to `agents.<name>.autoLoadSkills`, so the schema and the shipped defaults are unchanged. An existing `~/.agents/skills/writing-policy/` is outside the package and not migrated, and anything of yours that names `writing-policy` (instructions, standing constraints, agent configuration) now finds only that personal copy. Add `unslop` to `disableSkills` to remove the bundled skill and its guidance, or provide a native skill named `unslop` to replace it. A personal `stop-design-slop` skill takes precedence over the bundled one until you remove it; moving to the bundled copy is a separate, manual step.

### Added

- **Worklogs.** Primary agents keep a short account of where work stands: a current briefing and append-only checkpoints recorded at milestones. A feature has one log that every primary session shares, and ad-hoc work keeps a log per native session under its host. `hive_worklog_list`, `hive_worklog_read` and `hive_worklog_record` are new, and `/worklog [request]` reads a log back under the active agent without recording or rewriting anything. Reads add recorded task facts computed from stored task records, which say nothing about worker liveness, verification or integration. Only primary sessions record, and the executor checks the caller's role and live parent. Workers and reviewers read. Log text is agent-written narrative: Hive never injects it into prompts, agents treat it as information to check, and a standing constraint such as "Do not keep a Worklog in this session" stops recording while reading stays available. Agent guidance now sends progress and revision narration to the Worklog. The storage and retry contract is in `docs/WORKLOG.md`.
- **Worklogs in VS Code.** A Worklogs view reads the log files directly, so logs from finished sessions, cleaned-up worktrees and completed or archived features stay readable without a running host. It shows the selected log, pinned logs and recent logs, and **Hive: Open Worklog...** opens any log from a paged list or a full key such as `feature:checkout`. A log opens as a read-only document with the briefing, a recorded-facts summary and the newest checkpoints, and history and facts page ten at a time. A recorded reference becomes a link only for a regular file inside the project or an `http(s)` URL.
- **Exact-text context edits.** `hive_context_edit` replaces one exact passage of an existing context file and keeps every other byte, including a BOM, CRLF and Unicode. It needs the revision and whole-file `contentHash` from a named read that shows the passage with enough surrounding text, and `oldText` must occur exactly once. A validation refusal before publication writes nothing; publication errors can leave the document or index uncertain. After an error or unknown result, read the document and confirm whether the edit applied before retrying. On `context_index_invalid` or `context_reconciliation_required`, stop managed mutations and report the error. It is granted to the roles that can write context; Scout stays read-only.
- **`project-verification` and `AGENTS.md` routing.** Setting up, auditing or maintaining a project's durable verification capability (its guide, the `AGENTS.md` entry that holds or points to it, a harness, or a formal check) has its own packaged skill; agents are instructed to load it when you or an assignment ask for that work. Ordinary feature tests, fixtures and diagnostic probes stay part of implementation or diagnosis. When the choice of checks is open, `verification` reads the candidate's applicable `AGENTS.md` for concise verification guidance or a scoped pointer to a detailed guide. Hive prescribes no location, filename, heading or format for that guide, and a pointer that is missing or does not cover its scope is reported as a guidance defect instead of being searched for. Guidance describes method and never adds or drops a required gate. An `AGENTS.md` change remains an instruction change you approve item by item. A verify-only assignment changes no candidate source, test, fixture, snapshot or gate and commits nothing. Formal verification lives in a reference the skill reads when you ask for it.
- **Plan sync status and selected task refresh.** `hive_plan_read`, `hive_plan_write`, `hive_plan_patch`, `hive_plan_approve`, `hive_tasks_sync` and `hive_status` carry an advisory `planSync` of `current`, `changed`, `incomplete` or `unknown`. It is computed on read from the new per-feature `task-sync.json` and the current task files, writes nothing, and never approves, syncs or blocks. `hive_plan_approve` returns the approved `contentHash` and binds its sync to that hash. A pre-write sync hash mismatch blocks task writes, but approval may already have persisted; if approval is superseded during sync, task writes may already have succeeded or partially applied. Before retrying, inspect the separate approval and sync outcomes, `approvalPersisted` and sync progress; see the [plan management contract](packages/opencode-hive/docs/HIVE-TOOLS.md#plan-management-4-tools). The tool accepts `refreshTasks` to apply an amended plan to started plan tasks after the primary confirms no assignment for them is running. A Forager's task brief gains a `Plan sync <state>: <hint>` line when the state is not `current`. A sync failure reports `stage`, `applied` and `interrupted`, and its applied changes are not rolled back.
- **Dual-host evaluation and supervised exercises (repository only).** `packages/opencode-hive/evals/instruction-contracts/` collects named scenarios from a packed candidate on stock v1.18.30 and v2.0.26 in disposable local Docker containers, and `exercise.mjs` drives one supervised live session turn by turn with bounded credentials, time budgets, sanitized exports and confirmed cleanup. The directory is not in the npm tarball. The tooling collects records for a person to assess. It does not decide whether instructions behaved well, and credential-free qualification shows only that its controls work.
- **`/implement` and `starting-ad-hoc-implementation`.** A thin command runs under the agent and model already selected on both OpenCode hosts, binds none and switches neither, keeps the chat, and passes everything typed after it, multiline prose included, to the agent unchanged as further context and steering. On OpenCode v1 that text never enters the host's command template, so `$` sequences arrive as typed and `` !`...` `` spans in it are not run as shell commands. The packaged skill owns the method: the invocation authorizes the agreed scope and the added instructions, the latest agreed scope is rebuilt from the conversation, approach advice is sought only when the approach is open, and the ad-hoc lifecycle takes over at handoff. An agent whose role cannot implement ad-hoc work, such as Architect, names that limit and stops, and selecting another agent is the operator's choice. It does not create a feature, plan, or task by itself; approved feature plans still run through `/start-execution`.
- **`stop-design-slop` visual foundation.** One bundled skill with composition, diagnostics, and refinement-versus-redesign references and a contrast checker, ported from the operator-maintained local skill. It carries accessibility, real-versus-sample content, working-state, and task-fit density rules and adds no scoring gate. Provenance, the anti-slop MIT notice for the contrast script and honesty checks, and the Apache 2.0 notice for the surface-mode and refinement wording adapted from `impeccable` are in its `UPSTREAM.md` and license files.
- **Review runtime exercises.** `dash-reviewer` and `vulnerability-review-primary` can dispatch the built-in Forager and its configured derivatives on a report-only diagnosis to run the candidate along its intended journeys or data outputs, on both OpenCode hosts. One shared `Runtime Exercise` method covers contextual operator authorization, exact candidate identity, disposable placement, assignment, return and cleanup. Foragers are never required reviewers, specialist reviewers stay non-executing, and a Forager assignment may name scratch and runtime effects, including a disposable copy of the candidate, without authorizing fixes or changes to the original source.

### Changed

- **Task sync protects task history.** `hive_tasks_sync` and approve-and-sync no longer delete a pending plan task that is missing from the plan when it has a recorded start, a report or a handoff. The sync is rejected instead; restore the heading, or cancel the task with `hive_task_update` to keep it as a retained record. Sync also never recreates a plan task folder whose `status.json` is missing, never creates a new folder for a heading number whose earlier folder holds started or finished work (which is what retitling that heading would do), and never renames folders. A concurrent `hive_task_update` is kept.
- **Task contracts.** Plan tasks state a Goal, the Responsibility they own, References with the reason for each, and Verify, in place of a predicted file list. Exact paths appear only where a sibling task or a public contract needs them, and source anchors in References are discovery leads, not a writable allowlist. Facts about where execution stands, such as the last returned source commit, belong in assignments, handoffs, reports and the Worklog, not in the task.
- **`/grill` and `/interview`.** Both research the supplied context before asking, explain evidence and tradeoffs, and keep your choices even when a recommendation is confident. `/grill` runs as one continuing question loop that tests material claims and asks for explicit confirmation of alignment, uses chat when the question tool is not exposed, and ends in plan-ready alignment that can go to `/hive-plan`. `/interview` has a flexible endpoint and leaves the follow-on step to you.
- **Workflow skills.** Examples and milestone procedures for `background-delegation`, `context-engineering`, `dispatching-parallel-agents`, `executing-plans`, `parallel-exploration`, `systematic-debugging` and `writing-plans` moved from `SKILL.md` into packaged `references/` files, with launch, scope and context-integrity safeguards kept inline. `adversarial-review` is a posture compatible with the role using it, and `systematic-debugging` selects techniques from the unresolved causal question.
- **Evidence in reports.** A Forager counts work its assignment limits (attempts, retries, external calls) by execution, including runs inside broader checks, and its handoff records the remaining allowance. A claim that a skill failed to load needs evidence.
- **Background delegation guidance.** The docs and skill separate foreground interruption from independent background lifetimes, distinguish child session IDs from board aliases, and describe host-specific promotion and restart observations. Always-on primary prompts no longer advertise board-only tools while the background gate is closed.
- **Reference documentation.** The tool references describe worktree identity, source observation, publication ordering and context guards beside their arguments. No behavior changed.
- **`humanizer` draft audit.** An agent's own draft before delivery is now in scope for a focused audit that repairs vocabulary, register, attribution, formatting, and chat residue in place, with no interview, fresh rewrite, or shorter option. A full rewrite now names its dependency on `stop-slop` explicitly, and the shorter option applies only to a writer's own long-form piece, not to ordinary technical answers, reports, docs, plans, or status updates.
- **Feature plan assessment.** A Hive feature plan needs `plan-reviewer` and `approach-advisor` assessments of the same plan `contentHash` before approval. Architect, Hive, Swarm, Hive Builder (for an accepted feature escalation), `/hive-plan` and `/approve-sync-plan` carry the rule from one shared fragment. Later changes reassess only the lens they affect, a missing tool or role is reported as an unmet obligation, and the approval tools stay unchanged.
- **Decisions and worker adaptation.** Plans state each consequential decision with its reason, accepted tradeoff and reconsideration observation, with binding decisions marked apart from illustrative sketches. Workers may adapt nonbinding details, report consequential adaptations and friction patterns even when checks pass, and return a conflict with a binding decision before the conflicting change.
- **Design, test and measurement guidance.** `code-design-principles` gains a partial-context lens, the test-quality reference replaces its undefined-result heuristic with two counterfactuals, and `verification` gains measured-number reasoning, each adapted from pstack 0.15.25. `brainstorming` loads `writing-plans` only for a feature plan route, and `executing-plans` pauses only for a material unresolved issue.

### Fixed

- **v1 variants.** The v1 `chat.message` hook sets the Hive variant on `message.model.variant`, as OpenCode 1.18.30 reads it, uses the message agent when the hook input names none, and only fills a missing variant when the message runs the agent's own Hive model.
- **v2 request options.** The v2 entry no longer adds a role temperature to ordinary, compaction and generate requests, and the recovery summarizer no longer forces temperature 0. A malformed configured model fails registration instead of being dropped.

### Upgrade

- **OpenCode v1.** Update the plugin entry to `oc-arkive@5.1.0` (or keep `@latest` and refresh the cached package), finish or abandon live workers, restart the long-lived process that loaded the plugin, and send a new message in each session before using Hive tools. The host floor stays 1.18.30.
- **OpenCode v2.** Install `oc-arkive@5.1.0` into a dedicated directory, point `plugins` at its `dist` directory, and restart the host after the installed package changes. v2 stays qualified on 2.0.26 only. Remove a `model` argument from any `subagent()` call that targets a Hive role or custom agent, because it is now refused.
- **Models.** Review `~/.config/opencode/agent_hive.json` before restarting. Stored models are kept, including values that equal the former generated defaults; delete a role's `model` and `variant` together to inherit the host's selection. Every `variant` needs an explicit Hive `model` for the same role, or the plugin stops at startup with an error that names the file, the property and the fix. Delete any `temperature`, which is now ignored with a warning.
- **Instructions that name `writing-policy`.** Point them at `unslop`, or keep your own personal `writing-policy` skill under its own path.
- **Plan sync.** Expect a rejected sync, not a deleted task folder, when a pending plan task with history is missing from the plan.
- **VS Code.** Install the matching `vscode-arkive.vsix` from the v5.1.0 GitHub Release to get the Worklogs view.

### Known limits

- The v2 qualification still covers 2.0.26 only and makes no claim about later v2 releases.
- The v2 managed-subagent model controls were exercised with credential-free probes on stock v2.0.26, and instruction changes were checked in bounded supervised exercises whose evidence collector clips oversized records. These establish wiring, recorded effects and the behavior of the named runs. They do not establish equivalent behavior across live models or providers.
- The limits listed for 5.0.0 still apply to v2, including that a top-level session uses the explicit CLI/session model or the native configured model rather than its agent's registered model.

## [5.0.0] - 2026-10-15

`oc-arkive` 5.0.0 is the first release that runs on both OpenCode hosts from one package: the existing v1 entry, with a host floor of 1.18.30, and a native v2 entry qualified on 2.0.26. Releases through 4.2.0 are v1-only. The v2 qualification covers 2.0.26 only and makes no claim about later v2 releases. See [v5.0.0 release notes](docs/releases/v5.0.0.md).

### Breaking

- `oc-arkive` now declares `@opencode/plugin` 2.0.26, `@opencode/client` 2.0.26 and `@types/json-schema` 7.0.15 as required dependencies, because its public type declarations import them, and adds `effect` (`>=4.0.0-rc.112 <5`) as a peer dependency next to `@opencode-ai/plugin`. A v1 host resolves the package's one eager `effect` import from that peer; a v2 host supplies its own copy. Installs that turn off peer installation, for example with npm's `--legacy-peer-deps`, must provide `effect` themselves.

### Added

- **OpenCode v2 entry.** The package loads through its `server` entry on v1 and a synchronous `effect` entry on v2. On v2 it registers all 37 Hive tools and 11 commands, dedicated and unified agent modes, custom agents, packaged skills, native dispatch and background observation, and the forensic trace and recovery tools.
- **Released v2 install path.** Operators install `oc-arkive@5.0.0` with npm into a dedicated directory and point the v2 `plugins` entry at the absolute installed `node_modules/oc-arkive/dist` directory. Contributors can pack a checkout and install the tarball the same way.
- **V2 plugin options.** The v2 entry reads `readTransport` and `server` from its `plugins` entry, documented by `schema/opencode-v2.options.schema.json`. Unknown keys, inline secrets and URLs with credentials fail activation. `readTransport: "codemode"` (the default) runs `hive_repositories_status`, `hive_git_snapshot` and `hive_task_trace_content` inside Code Mode, which needs the `execute` tool. `readTransport: "direct"` makes every Hive tool a direct call for configurations that deny `execute`. When `execute` is denied under Code Mode, Hive reports the unavailable reads and logs a setup warning instead of lifting the denial.
- **Verified session-history reader.** On v2, `server` names the running server's URL and the environment variable that holds its password. Hive creates its reader on first use and brackets every read with a check that the server answers with this activation's own identity for this directory, so results read across a restart, reload or port takeover are discarded. It never guesses a port or starts a server. The option configures only Hive's reader. Native server and CLI authentication still use `OPENCODE_PASSWORD` (or legacy `OPENCODE_SERVER_PASSWORD`).
- **Standalone reader entry.** `oc-arkive/dist/v2/client.js` is published with type declarations, and both public entries type-check after a plain install with `skipLibCheck` off under NodeNext and Bundler module resolution.
- **Host-aware prompts and skills.** One canonical policy is rendered for each host through a host profile that supplies the native subagent call (`task()` on v1, `subagent()` on v2), its agent and continuation fields, the skill call, the shell tool name, the Hive read transport, and whether background subagents need an experiment variable. Packaged skills mark host-specific sentences and examples with paired `hive-host` sections, and the materializer keeps only the loading host's sections before hashing, so each host gets its own generated skill directory.
- **Separate native stores per host.** OpenCode v1 keeps `.hive/sessions.json`, `.hive/background-jobs.json` and the feature-local `sessions.json`; OpenCode v2 uses `.hive/runtime/opencode-v2/sessions.json`, `.hive/runtime/opencode-v2/background-jobs.json` and `runtime/opencode-v2/sessions.json` inside the feature directory. A missing v2 store starts empty and never imports v1 records, so session routes, session constraints and background observations do not carry across hosts. Tools and scripts that read these files directly must name the host whose store they mean.
- **VS Code owner labels.** The Background Jobs view reads both hosts' boards and marks v2 rows `OpenCode v2`, and the constraints inspector reads both session registries. Every open and archive action targets its own host's store, the same ID can appear once per host, and an unreadable board or registry is reported without hiding the other.
- **Verification-efficiency planning.** When a request or plan states an explicit verification-efficiency outcome, `writing-plans` plans against the scope the outcome states. For a delivery-level outcome, it compares the existing and proposed schedules across initial validation, one representative correction and integration, counting preparation, queueing, execution, cleanup and repeated acceptance, and marks unmeasured costs unknown. An explicitly local outcome, such as faster local feedback, stays local: it keeps the integration gates, needs no whole-delivery comparison, and supports no end-to-end claim without evidence. The plan reviewer blocks a plan whose schedule leaves a stated outcome unsupported or contradicted. `verification` labels speed statements as a measured speedup, an observed elimination or a projected benefit, and `executing-plans` raises a mismatch before repeating expensive acceptance that contradicts a stated outcome. Plans without such an outcome are unaffected, and no numerical limit is introduced.

### Changed

- **MIT license.** Version 5.0.0 of `oc-arkive`, `hive-core`, `vscode-arkive` and the repository files is released under the MIT License. Earlier releases shipped under MIT with the Commons Clause, and the VS Code extension's `LICENSE` file carried CC BY-NC 4.0 text. Each earlier release keeps the terms it shipped with. The root and package `LICENSE` files keep the existing copyright lines (2024 tctinh, and 2025 tctinh for the VS Code extension). All four manifests declare `MIT`, `package-lock.json` records it for the three packages, and the `oc-arkive` tarball now includes a `LICENSE` file. The VSIX now includes the extension's license, which `vsce` stores as `extension/LICENSE.txt`. Skills imported from other projects keep their own upstream `LICENSE*` files and `UPSTREAM.md` source records.
- **Native precedence on v2.** Hive does not rewrite v2 configuration. User settings for the default agent, an agent's description, mode, hidden state, model and variant, step limits and permission rules take precedence over Hive's registrations. Role instructions are added at request time to ordinary turns and to compaction and generate requests, and an agent with its own system prompt keeps it, followed by the Hive instructions. A `temperature` from `agent_hive.json` is applied as a request option. Commands render against the live agent catalog, and skill guidance follows the live skill catalog, preferring a unique user skill over a bundled skill with the same name. The v1 config hook behaves as before.
- **Role authority on v2.** Every Hive executor and the native `execute.before` hook check the agent's base role and the session's actual parent before any effect. A user permission rule can make a tool visible, but it does not grant a role a Hive operation it lacks, a primary-only operation or `question` in a child session, edits for read-only roles, or delegation outside the role's targets. Native `general` and `explore` get no Hive tools, and Hive roles cannot run the native worktree and session-move tools, including from Code Mode.
- **Dispatch and continuation on v2.** Child routes are bound before prompt admission. Fresh dispatch and continuation of a proven-compatible parent-bound child need no reader. Adopting an existing native direct child whose Hive binding is missing or has no parent, or changing a continuation's route, constraints or agent, needs the `server` reader so Hive can check native parent ancestry and confirm native idle first. Activation-local reservations release on every exit but are not an atomic fence against external writers to the same child.
- **Background observation on v2.** Background tools and guidance are available wherever v2 supports native background subagents, without the v1 experiment variable. On v2.0.26, native completion carries no launching call ID, so every matching observation, including a single one, stays `unknown` with the native outcome as a diagnostic. Terminal reconciliation is refused, and the primary inspects the child and ignores the exact alias. A same-process reload makes old observations uncertain and a restart makes them stale. Board state never authorizes dispatch, a replacement writer or continuation.
- **Trace and recovery on v2.** `hive_task_trace` and `hive_task_trace_content` share their guarded forensic index and semantic recovery across both hosts, with verified paged v2 reads. Ordinary v2 trace reads stop with the calling invocation, recovery cancels with its caller on both hosts, and summarizer cleanup runs on independent bounded deadlines. A summarizer session created after the 10-second cleanup window can leave a known, unconfirmed ID with no later sweeper. V1 trace behavior is unchanged.
- **Project state location on v2.** Hive keeps state in the project checkout the host resolves for the session, so a session opened in a subdirectory shares the checkout's `.hive`, and a session in a Hive task worktree maps back to the main checkout and its feature.
- **Evidence reuse.** `verification` no longer treats a new commit identity alone as keeping or discarding a passing result. A later change counts only when it reaches the tested candidate or its inputs. Component results from a failed aggregate count only with their recorded result and established independence from the failure.
- **Internal structure.** Root-bound services, SDK-independent Zod schemas, the 31 ordinary Hive operations and role policy moved out of the v1 adapter into host-neutral modules under `src/runtime/`, with characterization tests for routing, partial outcomes, permission ordering and result presentation. V1 behavior is unchanged by this refactor, which lets both entries share one implementation.
- **Documentation.** The root README, Operator Guide, plugin README, Hive Tools reference, design and data-model docs cover installation and upgrade on both hosts, server reader versus CLI authentication, native precedence and Hive guards, host handover and rollback, and the separate native stores. `docs/DESIGN.md` replaces its read/mutation idempotency list with retry guidance per tool contract and states the repository ID rules the code enforces. `docs/DESIGN.md` embeds a diagram of the [dual-host architecture](docs/diagrams/dual-host-architecture.svg), and the Operator Guide embeds one of [which state is shared and which each host owns](docs/diagrams/native-state-ownership.svg). Both also ship as standalone HTML in `docs/diagrams/`.
- **Complexity skills.** The docs now describe `complexity-review` and `complexity-audit` as skills you ask for by name, with `@complexity-review <scope>` and `@complexity-audit <scope>` mentions on the v2 TUI. OpenCode v2.0.26 does not register skills as slash commands, and slash invocation is not verified on v1.18.30.

### Removed

- `packages/hive-core/templates/skills/hive.md`, an unused skill template. No loader has read it since `templates.ts` was deleted, and only tests did. The interrupted-worker recovery step order it carried is now pinned against the shared recovery prompt.

### Fixed

- `hive_git_snapshot` compares changed paths with `--numstat` and `diff.autoRefreshIndex=false`, so a snapshot no longer refreshes the index of the repository it inspects and no longer reports stale-stat false positives.
- Packaged skill text now matches the code it describes. These are instruction corrections only, and runtime behavior is unchanged. `context-engineering` names the `stale_context_cursor` code the runtime returns. `hive-config` attributes creation of a missing `agent_hive.json` to OpenCode v1 and says v2 reads it once at activation, falls back to the built-in defaults and never writes it. `background-delegation` names each host's own board file. `parallel-exploration` loses a malformed sentence, `brainstorming` and `systematic-debugging` lose escaped code spans, `writing-for-agents` states that `disableSkills` lives only in the global `agent_hive.json`, and `adversarial-review` suggests `git --no-optional-locks status --short`.
- `systematic-debugging` now ships the upstream MIT license (`LICENSE.superpowers`) and a source record in `UPSTREAM.md` for the text it keeps from obra/superpowers, naming the upstream revision that text matches.

### Upgrade

- **OpenCode v1.** Update the plugin entry to `oc-arkive@5.0.0` (or keep `@latest` and refresh the cached package), then restart the long-lived process that loaded the plugin. Finish or abandon live workers first and send a new message in each session before using Hive tools. The host floor stays 1.18.30.
- **OpenCode v2.** Install `oc-arkive@5.0.0` into a dedicated directory, point `plugins` at its `dist` directory, set `readTransport: "direct"` if `execute` is denied, add the `server` options for history reads and continuation checks, and set `experimental.subagent_depth: 2` for delegated Architect helpers. Restart the host after the installed package changes, because restarting first keeps the old version running.
- **Moving a project between hosts.** Quiesce writers in the old host and keep the checkout and `.hive/` in place. Give each host its own native HOME/XDG config, data and cache directories, because sharing one home made v1.18.30 reject v2's database. Hive reads `agent_hive.json` from `HOME`, so copy or recreate settings such as `agentMode`, custom agents and `disableSkills` in the new home before you start the host, or reset to the defaults on purpose. Native conversations, live workers, selected routes and session constraints do not migrate, and native stores must never be copied between owners. Follow the Operator Guide's [handover procedure](docs/OPERATOR-GUIDE.md#switching-opencode-hosts-and-rollback).
- **VS Code.** Install the matching `vscode-arkive.vsix` from the v5.0.0 GitHub Release to see both hosts' stores.

### Known limits

- The pre-release qualification used stock v1.18.30 and v2.0.26 hosts with scripted model providers. It establishes wiring and recorded effects, not real-model judgment.
- On both hosts the qualification loaded a package already installed with plain npm. Host-side registry resolution at first use was not part of it. Two earlier first-prompt stalls on v2 stopped before the plugin loaded, and their cause is unknown. Preserve server logs if first use stalls before the `loading plugin` event.
- A v2 top-level session uses the explicit CLI/session model or native configured model rather than its agent's registered model. Check the models that actually run.
- Custom credential environment variables may be visible to trusted shell and tool subprocesses. An environment reference keeps a secret out of project config but does not isolate it.

## [4.2.0] - 2026-10-12

### Changed

- `hive_task_trace` cursors are now a readable string, `trace-cursor:v3:<prefix|source>:<after_seq>:<guard>`, instead of a base64 encoding of JSON. Agents pass the whole `coverage.next_cursor` back unchanged; the guard is still the complete digest, and cursors issued earlier remain valid. A malformed cursor returns `invalid_cursor` with a hint to pass `coverage.next_cursor` unchanged or omit `cursor`. Event refs and recovery content IDs keep their existing format. The tool description, Hive Helper prompt, and docs now say to pass `coverage.next_cursor` as `cursor` and `events[n].ref` as `event`.
- The packaged `humanizer` skill now follows the rewrite workflow from phuryn/work-humanizer (MIT). It lists every fact with its certainty before editing, writes AI-composed drafts fresh while keeping a writer's own sentences, and ends with a fact audit that checks strength words in both directions. When a draft lacks what only the writer knows, it interviews the writer with up to five questions; a delegated child returns those questions to its parent instead of inventing answers. It can also build a piece from the writer's notes or transcript. An optional `check.py` sweep counts dashes, semicolons, stock vocabulary, and sentence-length uniformity, skipping code. A "Shorter option:" note is offered only in conversation, never inside the artifact.
- `stop-slop` adds a crafted-line budget of one per piece, a sentence-length rule that varies uniform rhythm in either direction, pause-and-point and colon-reveal lines, restating and engagement closers, fragment stacks, invented metaphor labels, and filler transitions. `writing-for-humans` keeps its em dash limit and adds context-based substitutes, a rule against rerouting a removed dash into a semicolon, and replacement of dashes when rewriting AI-composed prose. `writing-policy` routes notes, transcripts, and interview answers to `humanizer`.

### Fixed

- Semantic recovery for `hive_task_trace` now gives each summarizer stage an explicit output contract. Map and reduce requests carry a strict JSON Schema built from the same schema that validates the reply, plus the rules the schema cannot express; unknown or missing keys, blank strings, and wrong ranges are rejected, and a malformed map card falls back on its own step while valid sibling cards are kept. Only a bare JSON object, or that object inside one enclosing code fence, is accepted; nothing is extracted or repaired.
- The configured recovery `model` and `variant` are included on each summarizer request that is sent, and `temperature` is applied to the hidden summarizer agent. `recovery.model.observed` reports the provider, model, and variant the host says it ran. When provider metadata shows the model does not offer the configured variant, no summarizer session is created and no prompt runs; recovery falls back deterministically with a `variant_unavailable` diagnostic and does not claim the variant was applied. If that metadata cannot be read, the variant is still sent. Provider errors reported in the response, unusable or oversized replies, and requests above the model input budget fall back deterministically, without provider retry or model fallback.
- Failed recovery stages may carry up to four value-free `diagnostics`: finite codes, a schema path and step number, provider error name and HTTP status, finish reason, and reply size. They never include provider messages, response bodies, source text, or model text.
- Completion claims in recovery output must cite assistant steps with observed evidence or plaintext reasoning; the reduce request lists them as `completion_steps`. A completed claim must cite at least one `completion_steps` member and may also cite a user request, but a user request alone cannot support it; an unfinished claim can cite a user request alone. When `completion_steps` is empty, the safest next action is `inspect`.

### Upgrade

- Update `oc-arkive` to `4.2.0` and restart the plugin-host process (for a long-lived server, `opencode.service`); start fresh sessions so agents load the updated humanizer skill and trace guidance. Install the matching `vscode-arkive.vsix` from the v4.2.0 GitHub Release for the VS Code companion. Cursors issued by earlier versions still work; pass `coverage.next_cursor` and `events[n].ref` back unchanged. See [v4.2.0 release notes](docs/releases/v4.2.0.md).

## [4.1.0] - 2026-10-10

### Changed

- Code and simplicity reviewers, including custom reviewers derived from them, follow a shared investigation method. They orient on the change's purpose and the boundaries it crosses, list leads before verifying (weighted to deletions, consumers of changed contracts, sibling implementations, silent behavior changes, and project rules), verify the strongest, and try to disprove each candidate before reporting it. Findings quote their anchor line and record what the disproof attempt checked; a `### Coverage` section lists cleared leads and areas not inspected. The simplicity reviewer's `### Not Worth Changing` section is replaced by `### Coverage`. Reviewer inspection stays read-only and names installs, builds, tests, or reproductions for the primary to run.
- Review handoffs for implementation review carry a focused review packet: purpose, comparison base, touched boundaries with consumers and siblings, lenses, unverified leads, worker evidence, and re-review context.
- Hive, Swarm, and Hive Builder share one Review Routing policy. Source changes get paired correctness and simplicity review by default; renames, formatting, one-line fixes, and bounded docs or tests get one review; high-risk surfaces add the companion passes configured reviewer descriptions call for. Hive Builder's lifecycle gains an explicit Review step before completion.
- Review Follow-Up spot-checks quoted anchors, challenges contested material findings with the named check or a fresh reviewer that did not raise them, folds accepted minor fixes into one remediation round confirmed against the fix diff, re-reviews material work in a fresh session, and stops when no accepted material finding remains open.

### Upgrade

- Update `oc-arkive` to `4.1.0` and restart the plugin-host process (for a long-lived server, `opencode.service`). Consumers that parse reviewer output should read `### Coverage` instead of the simplicity reviewer's `### Not Worth Changing`. See [v4.1.0 release notes](docs/releases/v4.1.0.md).

## [4.0.0] - 2026-10-07

### Breaking

- `hive_status` returns one top-level `tasks` list, and `feature` contains only `{ name, status, hasPlan, commentCount }`. `feature.tasks` and `feature.reviewCounts` are removed; read plan comment counts from `feature.commentCount`. Missing or unreadable task status records remain visible as `status: null` integrity entries and cannot be executed or satisfy dependencies.
- `hive_background_reconcile` and `hive_background_reconcile_batch` return compact acknowledgements instead of full job records. Consumers must handle per-item success/failure and `requiresHiveStatusRefresh`; use `hive_background_status` to read the board.
- `hive_plan_approve` returns approval failures as `success: false` result objects instead of raising a tool error. Check `success === true` on calls without `sync`, or `approval.success === true` on calls with `sync: true`, and inspect `sync` separately. Feature routing and argument schema validation can still raise tool errors.
- Hive role access now uses enforced OpenCode `agent.permission` rules and child-session denials for primary-only operations. Custom agents inherit their base role's permissions; native `general` and `explore` have no Hive tools. Workflows that relied on globally allowed tools must route operations through an authorized role.
- The exported `FeatureInfo` type and `FeatureService.getInfo` are removed from `hive-core`; consumers must compose feature metadata and task records from their owning services.

### Added

- `hive_plan_approve({ expectedRevision, sync: true })` approves and syncs the reviewed revision with separate approval and sync outcomes, explicit persistence/failure details, and a post-sync revision check. Unchanged approval retries report `alreadyApproved`.
- Feature and ad-hoc worktree creation return their initial inspection, including the destination identity needed for integration. Later inspection checkpoints remain required.
- The packaged `hive-config` skill documents runtime layout, state ownership, read-only forensics, and global/project-override configuration.

### Changed

- Hive Helper is a read-only investigator for feature and ad-hoc traces, interrupted-worker evidence, destination drift, and runtime state. Primaries own integration and lifecycle decisions and spot-check decisive cited evidence.
- Agent prompts and workflow skills reuse matching feature selections, batch independent Hive calls, use merge's same-call cleanup, and reflect guarded approval/sync and compact status/reconciliation outputs. Delegated Architect keeps blocking planning-helper calls and returns primary-control requests to its parent.
- Forager instructions restrict task reports and handoffs to the assigned task, leave status/summary/blocker changes to the primary, and require owning Hive tools for state outside the assigned worktree.
- Writing guidance describes boundaries through what a system does, preserves meaningful guards and uncertainty, and carries the intended reader outcome into prose handoffs.

### Fixed

- Interrupted-worker traces expose freshly confirmed `child_session_id` values and rebuild bounded recovery hints each turn. Idle sessions with unresolved records can return an inspect-only `evidence_only` recovery snapshot; recovery rechecks identity, placement, source, and runtime state after summarization.
- Composite worktree operations validate declared placement before invoking Git, require repository IDs for manifest-backed ad-hoc creation, and prune declared repositories during bulk cleanup. `hive_status.worktreeErrors` reports broken placements alongside healthy worktrees.
- Legacy feature-worktree creation rejects missing, corrupt, or unrecognized task status before touching Git.

### Upgrade

- Adapt status/reconciliation consumers and copied role instructions to the v4 contracts. Handle approval and sync outcomes separately, refresh status when reconciliation requests it, and repair integrity entries before execution.
- Retry a failed sync with `hive_tasks_sync` only while the same reviewed approval remains successful; after a plan edit or a superseded or unverifiable approval, review the current revision and approve and sync it again. Pass `refreshPending: true` when existing pending plan tasks must pick up amended specs. After `feature_metadata_write_failed` with `approvalPersisted: true`, approval did not succeed and sync was skipped; when plan content and comments are unchanged, retry `hive_plan_approve` with the same pre-approval `expectedRevision` to repair metadata. See [v4.0.0 release notes](docs/releases/v4.0.0.md) for the migration steps.
- Finish or explicitly abandon live workers before upgrading, update `oc-arkive` to `4.0.0`, and restart the plugin-host process. For a long-lived server managed by `opencode.service`, restart that service and launch fresh child sessions; reload VS Code after installing the v4 companion.

## [3.0.0] - 2026-10-01

### Breaking

- OpenCode >= 1.18.30 is required, up from >= 1.14.48 in v2.5.0. Upgrade the OpenCode host before updating the plugin.
- Managed execution and private review tools are retired in favor of direct worktree lifecycle tools, native task dispatch, worker-owned Git commits, and explicit task reports. See the removed tools and upgrade instructions below.
- Worktree merges require the inspected `expectedTarget` or complete `expectedTargets` destination identity as well as the exact source commit pin.
- Docker sandboxing and bundled research MCP integrations are removed; existing global configuration must omit their retired keys.
- Non-recovery `hive_task_trace` now returns a paged forensic v3 index. Follow `coverage.next_cursor` and use `hive_task_trace_content` event selectors for guarded source reads.
- `hive_git_snapshot` always returns a `hive-git-snapshot/v1` envelope, replacing the old bare or composite result. Check `status === 'ready'` before reading `snapshots[n].snapshot`; failed captures return `failures`.

### Added

- Packaged `code-design-principles`, `how`, and `why` skills add conditional construction guidance, current-code explanation, and historical rationale investigation with upstream provenance.
- Packaged `writing-policy`, `writing-for-humans`, `stop-slop`, and `humanizer` provide one maintained writing family with conditional routing and source provenance.
- Selected-feature Forager dispatches with `Hive task: <task-folder>` as the first non-empty prompt line now receive a bounded path-only brief after the route snapshot. Task updates can persist a successor `handoff.md`; status exposes spec freshness, reasons, and handoff presence.
- Project-local `.hive/agent-hive.override.json` can set `model` and `variant` for matching built-in and configured custom agents. Other runtime settings remain in the global config.
- Project and feature context now have scoped catalogs, bounded reads, and hash-guarded writes. VS Code can browse and archive scoped context and show numeric task report history.
- `hive_task_trace` can inspect any explicitly identified session visible to the connected OpenCode runtime; recovery for non-direct-child sessions remains inspect-only. `hive_git_snapshot` returns a versioned, consistency-checked result with structured failure and omission details.
- Read-only `complexity-review` and `complexity-audit` skills cover bounded diffs and named code roots.
- The `orchestrating-ad-hoc-work` skill guides outcome-first lanes, ownership, dependency waves, and integration order for multi-lane ad-hoc work. The bundled `writing-for-agents` skill covers documents written for agents.

### Changed

- Planning and execution instructions distinguish material decisions from routine dialogue and scheduling. Debugging, test quality, and review guidance gain scoped pstack-derived recognition tests while preserving Hive evidence, recovery, and authority contracts.
- Planning guidance now records candidate-bound gate evidence, reconciles verification changes in amendments, and checks costly reruns against affected inputs before approval.
- Agent guidance now orients workers from live task records, refreshes stale pending specs, repairs unowned plan task headings, and promotes accepted forward obligations into successor plan tasks. Planning and review guidance assigns shared-contract consumer updates explicitly.
- Task status and immutable report history replace execution attempts. Feature or ad-hoc Hive worktrees are the default for tracked Git writes, with narrow direct-checkout exceptions; workers commit the source and primaries inspect, merge, and clean up. Background job tracking remains observational.
- Feature targets on individual calls no longer change the session route. Select a feature with `hive_feature_select` before delegation.
- Constraints can be scoped to a feature with `scope: "feature"`; the selected route carries both session and feature constraints to children.
- Durable context above the file or character guidelines now produces hygiene warnings instead of rejecting growth. Worker prompts no longer receive injected context documents; agents retrieve relevant context with `hive_context_read`.
- Worktree integration requires the caller's inspected destination identity. If the destination has moved, inspect and reconcile before merging.
- Every returned native task result ends that child invocation. Follow-ups start fresh child sessions; passing `task_id` requires an explicit operator instruction or runtime-owned interruption recovery.
- Verification follows affected behavior and required gates; review remediation requires evidenced material findings. Bundled skills are discovered from packaged `SKILL.md` files.
- Research guidance uses exposed tools by capability and evidence source. Missing tools are reported as evidence gaps.
- Package repository, homepage, and issue links for hive-core and vscode-arkive now point to `imarshallwidjaja/agent-hive`.

### Removed

- Removed `hive_worktree_start`, `hive_worktree_commit`, `hive_worktree_discard`, `hive_merge`, `hive_adhoc_worktree_commit`, `hive_adhoc_merge`, and `hive_adhoc_cleanup`. Private review tools were also removed: `hive_review_evidence_resolve`, `hive_review_workspace_create`, `hive_review_workspace_claim`, `hive_review_workspace_inspect`, `hive_review_workspace_cleanup`, and `hive_vulnerability_compare_report_read`.
- oc-arkive no longer bundles or configures research MCP integrations or the provider-specific structural-search skill. Configure research tools through OpenCode and its other installed integrations.
- Removed the opt-in Docker sandbox (`"sandbox": "docker"`), which ran bash commands with a Hive worktree `workdir` inside a container, along with the `HOST:` command prefix and the bundled `docker-mastery` skill.
- Removed the deprecated packaged skills `code-reviewer`, `verification-before-completion`, and `verification-reviewer`. Use the `code-reviewer` subagent for implementation reviews and the `verification` skill for completion checks and independent verification reports.

### Fixed

- Disjoint untracked destination files can remain when the merge topology is safe; a one-repository composite accepts an exact scalar source pin.
- Plan approval returns an explicit result. Interrupted background jobs are observed through child session events instead of remaining indefinitely marked running.
- Required operator skill directives carry across delegation; primaries audit child skill loads only on an explicit operator audit request or a concrete material compliance concern. Review-only agent seats are hidden from public configuration, and `hive-master` is exposed only in unified mode.
- VS Code context tooltips state that only the durable character guideline counts UTF-16 code units and that every managed document is limited to 1 MiB.
- Agent prompts and packaged skills no longer claim a project constraint register, injected context documents or catalogs, a context section in `spec.md`, a 70% context threshold in `hive_status`, or a generated repository table for Forager. Primaries carry assignment-specific instructions while workers read task records through the brief's pointers; unmet dependencies remain in the `blocked` map in `hive_status`.
- Plan sections for zero-padded task headings such as `### 01.` are now copied into `spec.md`. Existing pending specs pick up the section on `hive_tasks_sync({ refreshPending: true })`; started tasks report `differs_from_plan`.
- Task sync and spec freshness now read plans saved with CRLF line endings; previously sync found no tasks and lost `Depends on`/`Repos` annotations on CRLF lines. Pending specs from mixed-ending plans pick up the change on `hive_tasks_sync({ refreshPending: true })`; started tasks report `differs_from_plan`.

### Upgrade

- Before upgrading, remove `disableMcps`, `sandbox`, `dockerImage`, and `persistentContainers` from `~/.config/opencode/agent_hive.json`. Strict validation rejects those removed keys. Versions up to 2.5.0 wrote `disableMcps` and `sandbox` when they created the file. While any of those keys remain, Hive ignores the whole global configuration, including agent model overrides and custom agents. In projects without `.hive/repositories.json` or a generated `workspace.json`, including ordinary single-root repositories, repository and worktree tools also fail with an invalid-config error that names the file but not the key.
- Rename custom agent IDs containing `*` or `?` and update their references; the config schema now rejects those characters.
- Update scripts and copied agent instructions: replace `hive_worktree_start` with `hive_worktree_create` followed by native `task()` dispatch. Create no longer changes task state or accepts `continueFrom`/`decision`. To continue a blocked task, use `hive_task_update` with an explicit status leaving blocked, then dispatch a fresh native `task()` with the operator decision in its prompt. `hive_adhoc_worktree_create` no longer accepts `autoSpawnWorker`/`workerInstructions` or prepares a worker launch; explicitly dispatch native `task()` after creating the worktree.
- Replace `hive_worktree_commit` and `hive_adhoc_worktree_commit` with worker-owned Git commits. Replace `hive_merge` with `hive_worktree_merge`, `hive_adhoc_merge` with `hive_adhoc_worktree_merge`, and `hive_adhoc_cleanup` with `hive_adhoc_worktree_cleanup`. Pass the worker's exact `sourceCommit` (or complete `sourceCommits` map) and the inspected `expectedTarget` (or complete `expectedTargets` map) to merge. Replace `hive_worktree_discard` with `hive_worktree_cleanup({ discard: true })` only when intentionally discarding unintegrated work; use cleanup without `discard: true` after successful integration. Use `hive_task_update` for task status and reports, and `/dash-review` or `/vuln-review` for reviews.
- Replace `verification-before-completion` and `verification-reviewer` in copied skill instructions and `autoLoadSkills` entries with `verification`. Use its Completion Gate Mode for completion checks and Verification Report Mode for independent verification. Remove `code-reviewer` skill loads and `autoLoadSkills` entries; dispatch the `code-reviewer` subagent for implementation reviews.
- Read context with `hive_context_read` before replacing, appending, or archiving it. Map the returned `revision` to `expectedRevision` and `file.contentHash` to `expectedContentHash` for replacement or append; archive requires `expectedRevision` and per-name `expectedContentHashes`. Named reads default to 16 KiB chunks, but the hash covers the entire file. Follow `nextCursor` as `cursor` until `complete: true` and reconstruct the full document before whole-document replacement; writing only the first chunk would truncate it despite a valid hash.
- Restart OpenCode after upgrade. Finish or abandon old live workers first. Remove stale copied user-authored workflow instructions yourself; Hive does not silently overwrite global settings. Old attempt and lease files are left unread; plans, tasks, context, reports, and workspace files remain readable.

## [2.5.0] - 2026-09-08

### Added

- Managed feature context lifecycle: `context/index.json` revisions every mutation, `hive_context_read`, `hive_context_append`, and `hive_context_archive` join `hive_context_write`, and non-reserved documents classify as `durable` (injected into worker and network prompts) or `evidence` (explicit reads only). Recommended caps are 8 durable files and 40,000 durable characters; legacy over-cap features stay readable but cannot grow either over-cap dimension.
- Session lineage tracking records `parentSessionId` and `duplicatedFromSessionId`, so standing constraints, session kind, and feature association migrate when a root session is duplicated.
- Arkive shows context classifications, sizes, and durable budgets in the Features view, adds a revision-checked **Archive Context** action, and adds **Hive: Inspect Session Standing Constraints** for read-only inspection of an explicitly chosen session.

### Changed

- Replaced whole-register `hive_constraints_set` writes with targeted read, add, edit/remove, and explicit clear tools using stable entry IDs and atomic revision checks.
- Scouts retrieve bounded source-grounded evidence and no longer own diagnosis, tradeoff judgement, or solution selection. Diagnosis-only Forager missions report evidence, hypotheses, and options without editing or committing.

### Fixed

- Native child sessions associate with the exact Hive task attempt that spawned them, so `hive_task_trace` surfaces failed or unclear delegated work instead of leaving orchestrators to guess before relaunching.
- `hive-master`, `swarm-orchestrator`, and `hive-builder` are registered as primary-only and reject native `task()` dispatch. Architect keeps its bounded read-only child delegation exception.

## [2.4.0] - 2026-09-04

### Added

- `hive_constraints_set` stores operator constraint text verbatim on orchestrator sessions and injects it under `## Standing Constraints (operator, session-wide)` into delegated `task()` prompts and `worker-prompt.md`.
- Standing constraints propagate through subagent boundaries: task-created architect children fall back to the parent register, compaction replay carries the block, and reviewer/worker prompts acknowledge constraints and report plan conflicts.

### Fixed

- `parallel-exploration` selects scout-derived custom subagents by descriptor match or explicit operator naming rather than a hardcoded `scout-researcher-capable` identifier.
- Review task dispatch normalizes omitted background mode to blocking across dash and vulnerability review lanes while preserving retryable authorization after invalid dispatches.

## [2.3.6] - 2026-09-01

### Changed

- Engineering Judgment now places each test invariant in one owning layer and canonical suite in the same change, so later test-cleanup passes are not the default.
- `test-driven-development` names the invariant and owning layer in RED, folds duplicate coverage in REFACTOR, and uses a placement decision order instead of leftover cleanup.
- `systematic-debugging` inlines downstream-symptom and hidden-write tracing; companion files are no longer referenced.
- `executing-plans` finishes through verification plus Hive merge (`hive_merge`, typically via `hive-helper` squash), not a generic finish menu.

### Fixed

- `brainstorming` routes explicit corrective feedback that names the wrong behavior, desired behavior, affected artifact, and correction direction past redundant design dialogue, while keeping planning, isolation, testing, and verification gates.

## [2.3.5] - 2026-08-27

### Added

- Architect, Hive, Forager, and ordinary review guidance now share human-centered Engineering Judgment for clear call-site contracts, cohesive boundaries, abstractions with current responsibility, and proportionate verification.

### Changed

- Testing guidance now selects public-contract, characterization, implementation-adjacent, existing-coverage, or proportionate non-test checks from the work context. Forager keeps verification as its default without automatically requiring test-driven development.
- Feature resolution now uses an explicit feature, worktree or task context, canonical session ownership, then the sole live feature. When multiple live features remain, callers must select one explicitly.

### Fixed

- Hidden project-global `.hive/active-feature` selection is removed so one session cannot silently redirect another session's feature operations. The VS Code feature view no longer highlights or reorders a hidden active feature.

## [2.3.4] - 2026-08-26

### Added

- `/dash-review` extends its existing frozen Git workflow with one invocation-bound inline (`process`/`concept`/`general`) or packet-fixed `local-artifacts` evidence kind. Inline and local-artifact reviews use advisory, approach-advisor-derived lanes rather than Git implementation-review semantics. Local-artifact bundles accept at most 32 files, 16 MiB per file, and 32 MiB total. Stage A resolves the kind once through `hive_review_evidence_resolve` and freezes evidence before deep review; `/vuln-review` remains Git-only.

### Changed

- `agents-md-mastery` teaches progressive placement of nested AGENTS.md next to real code, write-what-exists, and sentence-level pruning. It no longer asks agents to bootstrap a repository map, invented build commands, line-count targets, or a required Gotchas section.

### Fixed

- `/dash-review` binds one-shot acquisition, workspace lifecycle, and deep-lane access to exact runtime agent and task identities. It preserves validated Git provenance, recovers persisted ownership after restart through claim, inspect, and cleanup, and denies live-checkout reads or mutation. After a handoff or owner-recovery lease expires, claim and authorization recovery fail closed; cleanup of that expired run can still remove the workspace.
- Only an exact standalone GitHub pull-request URL is translated into Git evidence, while the public `githubPullRequest` packet field is preserved. Prose-embedded, parenthesized, or multiple URLs fail closed before acquisition; pass the bare URL.
- OpenCode global non-Git contexts that report `project.id=global` with `worktree=/` now resolve Hive session and context writes from the project directory. Real worktree metadata remains authoritative for worker ownership and mismatch checks.

## [2.3.3] - 2026-08-24

### Added

- `/grill` provides a general-purpose, one-question-at-a-time workflow for researching material facts and reaching explicit alignment on supplied context. `/interview` now uses the same interaction engine with implementation-oriented questions and a separate `/implementation-brief` handoff boundary.

### Changed

- Dash and vulnerability reviews now share deterministic source resolution, provenance, invocation authority, workspace lifecycle boundaries, and exact fail-closed tool policies. GitHub pull-request metadata remains optional and bounded; unavailable provider metadata falls back only to an explicitly recorded, dirty-aware local snapshot when the failure class permits it.

### Fixed

- Built-in callable subagents remain the default when no custom overlay is a closer fit. Primary agents can autonomously select configured custom specialists from their descriptions, seven callable base-agent descriptions can be overridden with canonical fallback, and explicit operator naming is required only when a custom description says so.

## [2.3.2] - 2026-08-21

### Fixed

- Frozen review repository topology consistently resolves from the session/project `directory`, so unrelated OpenCode global `worktree=/` metadata cannot hide a valid project-local repository manifest. Same-session status, snapshot, workspace creation, claim, inspection, revalidation, and cleanup use the same topology while preserving authorization and path, containment, canonicalization, and symlink checks.
- `/dash-review` preserves provider-agnostic scope for descriptions, paths, tasks, features, local refs, ranges, SHAs, non-GitHub URLs, and local-checkout intent. Command scope is deterministically JSON-framed, and Stage A has a runtime tool allowlist. An exact GitHub pull-request URL may add bounded metadata; provider, credential, or network failure continues against the local checkout with explicit `unverified local checkout` provenance. The command does not fetch, check out, or mutate refs automatically.

## [2.3.1] - 2026-08-21

### Changed

- The release workflow publishes `oc-arkive` through npm Trusted Publishing with GitHub Actions OIDC, Node 24, and npm 11.5+ instead of a static `NPM_KEY` token. Anonymous version checks still skip versions that are already published, and Trusted Publishing supplies provenance.

### Fixed

- Repository registrations added at non-Git project roots are immediately available to authorized frozen-review snapshots and workspaces in the same session, including repositories under nested paths containing spaces. Existing review authorization and project-manifest path, containment, canonicalization, and symlink validation remain enforced.

## [2.3.0] - 2026-08-13

### Added

- Primary orchestrators can inspect one directly delegated OpenCode child with stable compact forensic `hive_task_trace` v2 reports or request a terminal semantic handoff with one card per source step, coverage-gated phases, deterministic fallback, labelled child self-report, and runtime-safe next actions. Generated semantics are explicitly untrusted and may restate reasoning sent transiently to the configured model; source steps identify context coverage, not evidence.
- Global `taskTraceSummarizer` settings configure the hidden, tool-less recovery interpreter model, variant, and temperature.
- Delegated `architect-planner` sessions may launch one level of read-only planning helpers. Those children cannot delegate, and `question` stays reserved for primary sessions.

### Changed

- Default `agentMode` is now `dedicated` (`architect-planner` plus `swarm-orchestrator`). Set `"agentMode": "unified"` to keep a single hybrid `hive-master` seat.
- Unused `omoSlimEnabled` is ignored in existing global configs and is no longer a documented setting.
- Dead Copilot and marketplace surfaces are removed. The repo ships `oc-arkive` and the `vscode-arkive` VSIX companion path.
- Operator docs describe the public agent seats, dedicated vs unified routing, and the ad-hoc / dash-review / vuln-review loops.
- Version-bearing package, lockfile, plugin manifest, changelog, and release-note surfaces are refreshed to `2.3.0`.

### Fixed

- Task traces preserve every surviving normalized step exactly once in forensic mode while terminal semantic recovery omits forensic dictionaries, raw payloads, and timelines. UTF-8-bounded mapping covers every step; failed fragments fall back the whole step, reduction enforces 1-12 contiguous phases, and invalid or unavailable reduction uses balanced fallback. Ordered failures retain concurrent provider/schema/coverage and cleanup causes without retry. Deterministic errors and PatchPart files cannot be overridden by generated success claims, and any partial/fallback/error/compacted source forces inspection. Exact `actual_bytes` and advisory `soft_target_bytes` remain uncapped.
- Semantic map requests size to selected-model context metadata and launch indexed batches concurrently.
- Unbound sessions and ad-hoc worktrees cannot mutate a repository-active feature through context writes.
- Terminal background job states and completion timestamps are absorbing; late active or conflicting terminal updates cannot rewrite the observed terminal result.
- Docker availability checks time out after 2 seconds instead of hanging when the daemon is unresponsive.

## [2.2.0] - 2026-07-30

### Added

- `/vuln-review` resolves free-text intent plus optional fixed scope flags, asks at most one clarification question, then materializes a frozen disposable workspace only after the bounded scope is accepted.
- Vulnerability Stage 1 is gated by resolve/materialize capabilities, pinned lifecycle events, exact-match materialization, and one-use private comparison authority via `hive_vulnerability_compare_report_read`.
- Configurable `vulnerability-reviewer` sources feed hidden private review lanes with fail-closed role-specific tool authorization while preserving fixed baseline and falsifier identities.
- Built-in security lenses cover trust-and-identity, untrusted-data, secrets-and-platform, and stateful-abuse. Optional research MCPs remain coverage gaps when unavailable rather than new scanner dependencies.
- `/dash-review` and `/vuln-review` authorize from workflow-neutral persisted frozen review leases with restart recovery, trusted cleanup identity, and source/workspace drift rejection.
- Architecture guidance now requires an integrated adversarial security review before completing security-sensitive work that spans tasks or lifecycle phases.

### Changed

- Hive commit and merge operations require a non-empty one-line subject, a blank line, and a non-empty descriptive body. Feature and ad-hoc integration default to squash with an explicit polished aggregate message.
- Rebase and normal merge remain available only when every preserved source commit is independently valuable and satisfies the same message contract.
- Version-bearing package, lockfile, plugin manifest, changelog, and release-note surfaces are refreshed to `2.2.0`.

### Fixed

- Persisted review scope identity stays canonical across restart, tamper, ignored-file drift, and noncanonical Hive scope aliases.
- Stage 1 proposal approval binds the full normalized packet, isolates callback identities across review phases, and keeps callback cleanup generation-safe under retries and reused call IDs.
- Review materialization honors project-local repository manifests, hardens frozen workspace identity and cleanup recovery, and uses cross-process materialization locking.
- Failed integration rolls back safely when commit-message validation rejects preserved history.

## [2.1.0] - 2026-07-25

### Added

- Repository topology now persists per project in `.hive/repositories.json`. `hive_repositories_update` migrates matching legacy global topology and removes only the migrated legacy keys while preserving other global preferences.

### Changed

- Legacy global `repositoryRoot` and `repositories` fields remain migration-only; active runtime reads use the project-local manifest.
- Universal metadata tools `hive_repositories_status`, `hive_plan_read`, and `hive_status` are available to Hive Builder, Forager, Scout, and Hygienic.
- Primary agents now auto-load `parallel-exploration` alongside `verification`.
- Scout parallel exploration guidance no longer caps research fan-out by question count, and treats breadth or multi-domain scope as decomposition signals rather than capable/custom Scout selection signals.
- Version-bearing package, lockfile, plugin manifest, changelog, and release-note surfaces are refreshed to `2.1.0`.

### Fixed

- Config writes preserve sparse user config instead of expanding omitted defaults into the global file.
- Scout capability routing stays bounded to researcher selection after parallel-exploration decomposition.

## [2.0.1] - 2026-07-13

### Fixed

- Bundled Hive skills now materialize under `agent-hive/generated/opencode-skills/` in the global OpenCode config directory. Legacy project-local `.hive/generated/opencode-skills/` paths are filtered from non-Hive skill resolution.
- Materialization cache identity now comes from staged files, directories, symlinks, mode bits, and relative paths, so support files and structure changes invalidate the cache.
- Each staged `SKILL.md` is reparsed before storage. Its skill name must match the bundled name discovered at startup; changes to its description or body are accepted.
- Concurrent materializations use UUID-owned staging directories, clean up only their own staging directory, and accept an existing content-addressed destination created by a competing rename, including when Windows reports `EPERM`.

## [2.0.0] - 2026-07-13

### Breaking
- Agent Hive runtime configuration now comes only from `~/.config/opencode/agent_hive.json`. Project-local `.hive/agent-hive.json` and legacy `.opencode/agent_hive.json` files are ignored, including malformed files. Move any active settings into the global file before upgrading.
- Global repository manifests now require an absolute `repositoryRoot` matching the active checkout. Repository paths remain relative to that root and must stay inside it, preventing one global manifest from activating composite mode in unrelated projects.

### Added
- `/dash-review` now runs an orchestrated, findings-only review against one frozen disposable workspace. It supports single and composite repositories, captures dirty file state without mutating the implementation source, checks source identity before synthesis, and cleans up through an ownership-scoped private review primary.
- Dash review lanes are generated from eligible scout, code-review, and simplicity-review sources while preserving their model, variant, review lens, and skill guidance.
- Native delegation now uses one fresh terminal subagent session per primary goal. Returned task IDs are board handles only; blocked continuation starts a new worker in the existing worktree, while failed or retry work starts a fresh worker with a self-contained handoff.

### Changed
- Omitted Hive merge and squash messages are derived from source branch commits and returned with their message source. Explicit merge/squash messages remain supported; rebase continues to reject custom messages.
- Primary-agent guidance now treats delegation as the baseline for non-trivial work, keeps numbered plan tasks at worker-branch granularity, and reserves direct work for bounded coordination and integration checks.
- Brainstorming keeps validated designs in the current session unless the user or repository workflow explicitly requires a tracked document.
- The VS Code Tracked Repositories view now reads the global manifest only when its `repositoryRoot` matches the open workspace.
- Version-bearing package, lockfile, plugin manifest, changelog, and release-note surfaces are refreshed to `2.0.0`.

### Fixed
- XML background-task notifications now derive runtime state only from the opening `<task>` tag, tolerate attribute order changes, and do not mistake `status:` text inside task results for terminal state.
- Dash review internals no longer leak the private command agent or review-only tools into the public Hive agent surface.
- Dash review scope, lane permissions, source-drift checks, cleanup ownership, and frozen-workspace path handling now fail closed instead of silently widening review authority or reading live source.
- Orchestration prompts no longer split one implementation assignment into micro-tasks or treat background wait mode as the definition of delegation.

## [1.7.1] - 2026-06-29

### Fixed
- Background jobs registered before an OpenCode runtime restart are now detected via `runtimeId` epoch mismatch and marked stale with `statusUncertain` instead of leaving orphaned running lanes on the board.
- `hive_background_status` reclassifies foreign-runtime active jobs on read and suppresses wait-only scheduler guidance while stale lanes remain unreconciled.
- `hive_background_reconcile` and `hive_background_reconcile_batch` now accept stale non-terminal jobs for `ignored` archival; reconcile decisions remain terminal-only.
- `/interview` gate-open guidance now delegates bounded validation after 2-3 clarifying questions, avoids contradicting open interview threads, and withholds background results until the current question is resolved or the interview reaches a natural pause.
- `/implementation-brief` now frames output as a copy-paste-ready brief for `/hive-plan`, separating brief generation from formal plan-writing tools.

### Changed
- Background job records now persist `runtimeId` at registration time for restart recovery.
- `hive_background_status` removed the `includeStale` filter; stale active lanes surface in normal status output for operator action.
- Version-bearing package, lockfile, plugin manifest, changelog, and release-note surfaces are refreshed to `1.7.1`.

## [1.7.0] - 2026-06-25

### Added
- Background-first orchestration is now documented for OpenCode sessions that enable `OPENCODE_EXPERIMENTAL_BACKGROUND_SUBAGENTS` or `OPENCODE_EXPERIMENTAL`, including `hive_background_status`, `hive_background_reconcile`, `hive_background_reconcile_batch`, and `hive_background_cancel`.
- Background job prompt acknowledgment now records that terminal results were shown to the parent session without treating that as reconciliation.
- `vscode-arkive` docs now cover the viewer-only Background Jobs and Tracked Repositories views.

### Changed
- OpenCode operator docs now describe the shipped slash command surface, the removal of `/hive`, routing differences between unified and dedicated agent modes, env-gated background command guidance, and global-only council configuration.
- Modern plan docs now state that `hive_tasks_sync` syncs numbered tasks only from `## Tasks`, with pure final verification kept in `## Final Verification` outside the task graph.
- Merge docs now cover no-change results: `success: true`, `merged: false`, `reasonCode: 'NO_TRACKED_CHANGES'`, no empty `sha`, and safe requested cleanup.
- Operator docs now use `hive_status.helperStatus.mergeEligibility` as the task/worktree-aware merge-readiness surface instead of deriving readiness from background board state.
- Background orchestration docs now describe `recommendedNextAction` and `requiresHiveStatusRefresh` as board-local scheduler outputs, and clarify that gate-open `hive_worktree_start` creates pending board state only after the parent launches the returned `backgroundTaskCall`.
- `autoLoadSkills` now adds compact high-priority guidance for agents to load named OpenCode-native skills with the `skill` tool instead of inlining full skill bodies into startup prompts.
- Operator docs now distinguish env-gate false/current blocking behavior from env-gate true/background-first scheduler behavior.
- Background orchestration docs now align with OpenCode's native completion-notification flow, state that cancellation is not rollback, and keep stale lanes on no-resume retry/escalation rather than unsafe resume.
- Background reconciliation now archives terminal jobs from normal status output, discourages repeated wait-only refreshes, and documents `.hive/background-jobs.json` as tool-owned state.
- Manual Hive task creation now derives slug-safe task folders from display names, and direct task worktree cleanup blocks branch deletion when unmerged commits would be discarded.
- Native fallback background jobs launched by task-bound parent sessions now stay feature-scoped unless a pending Hive launch explicitly provides task ownership.
- Root docs now clarify that background-first orchestration adds no new agents and preserves custom derived agent inheritance.
- Version-bearing package, lockfile, plugin manifest, changelog, and release-note surfaces are refreshed to `1.7.0`.

## [1.6.3] - 2026-06-03

### Changed
- Custom subagent routing guidance now treats configured custom agents as scoped specialists selected by task fit, while keeping the guard against choosing them only as stronger model upgrades.
- Version-bearing package, lockfile, plugin manifest, changelog, and release-note surfaces are refreshed to `1.6.3`.

### Fixed
- Project `.hive/agent-hive.json` and legacy `.opencode/agent_hive.json` configs now overlay only project-scoped fields: `sandbox`, `dockerImage`, `persistentContainers`, and `repositories`. Global user/session policy stays sourced from `~/.config/opencode/agent_hive.json`, so project repository manifests no longer suppress global `agentMode`, disabled MCPs, agent overrides, or custom agents.
- Config schema and operator docs now describe the global-vs-project split, including hook cadence and MCP settings as global-only controls.

## [1.6.2] - 2026-05-27

### Changed
- Custom subagent routing guidance now makes derived agents explicit exception routes. Primary agents keep using built-in base agents unless a custom agent description names the concrete condition, or the operator names the custom agent directly.
- The published custom-agent example now has runtime coverage for inherited model, temperature, variant, and description behavior.
- Version-bearing release surfaces are refreshed to `1.6.2`.

### Fixed
- The release workflow now validates that a `vX.Y.Z` tag matches the package version and that `docs/releases/vX.Y.Z.md` exists before publish or release steps can run. Missing release notes now fail at upload time instead of surfacing later as a missing artifact.

## [1.6.1] - 2026-05-27

### Added
- **Simplicity review is now built into Hive**: `simplicity-reviewer` ships as a first-class read-only reviewer for final post-implementation cleanup, covering YAGNI, dead code, duplication, unnecessary abstractions, redundant defensive code, and safe deletion-biased simplification without requiring a custom OpenCode agent.

### Changed
- Hive, Swarm, Architect, Hive Builder, generated GitHub agents, and review prompts now describe when to use `simplicity-reviewer` separately from implementation correctness review, plan review, approach advice, and verification.
- Version-bearing release surfaces are refreshed to `1.6.1` for the OpenCode package, Hive core, VS Code extension, lockfiles, changelog, and dedicated release notes.

## [1.6.0] - 2026-05-27

### Added
- **Reviewer roles are now split by decision type**: `plan-reviewer`, `code-reviewer`, and `approach-advisor` now handle plan readiness, implementation review, and technical direction separately across OpenCode and generated GitHub artifacts.
- **Verification guidance is now a canonical reusable skill**: The new `verification` skill replaces the older completion/reviewer split with explicit completion-gate and independent-report modes.

### Changed
- Hive and generated guidance now route strategic approach questions to `approach-advisor`, keeping plan review, code review, and architecture/tradeoff advice separate.
- Deprecated reviewer compatibility skills now point agents to the correct reviewer subagent or `verification` mode instead of carrying duplicate review protocols.
- Custom subagent configuration now supports `approach-advisor` derivatives alongside Scout, Forager, Plan Reviewer, and Code Reviewer bases.

### Fixed
- `hive_context_write` now fails cleanly when the selected feature no longer exists instead of writing context into a missing feature directory.

## [1.5.1] - 2026-05-26

### Changed
- Ad-hoc worktree merges now default to squash merges, keeping main-branch history compact unless an operator explicitly requests a normal merge or rebase.
- OpenCode ad-hoc worktree tool inputs now treat blank optional strings and empty repository lists as omitted, avoiding invalid run IDs, labels, base refs, or accidental composite workspace selection.
- Subagent planning guidance now separates dependency parallelism from background wait mode. Independent Scout research tasks can be dispatched together with normal blocking `task()` calls; background mode remains only for unrelated foreground work.

### Fixed
- Hive, Swarm, Architect, Hive Builder, and bundled delegation skills now carry the same concurrency guidance, reducing serial fan-out caused by treating blocking `task()` as inherently sequential.

## [1.5.0] - 2026-05-25

### Added
- **Hive Builder is now a packaged OpenCode agent**: `oc-arkive` now ships a dedicated ad-hoc executor that can inspect, isolate, implement, verify, commit, merge, and clean up small changes without creating full Hive feature/task records.
- **Ad-hoc worktree tools are part of the plugin contract**: `hive_adhoc_worktree_create`, `hive_adhoc_worktree_commit`, `hive_adhoc_merge`, and `hive_adhoc_cleanup` support isolated single-root and manifest-backed composite workspaces for release-safe executor work.
- **Background delegation is available behind the OpenCode experiment flag**: Primary agents can load the bundled `background-delegation` protocol when background subagents are enabled, while subagents remain blocked from recursive delegation.

### Changed
- Runtime agents now inherit their base prompts before applying custom role docs, so custom agent definitions extend the shipped contract instead of replacing required safety and workflow guidance.
- OpenCode docs and generated operator guidance now describe Hive Builder, ad-hoc worktree handoffs, and env-gated background delegation explicitly.

### Fixed
- Generated skill materializations are preserved when custom skill loading runs, preventing bundled skills from disappearing during OpenCode startup.
- Ad-hoc worktree operations now validate run IDs, returned workspace paths, registered branches, and composite repository manifests before committing, merging, or cleaning up.

## [1.4.10] - 2026-05-24

### Changed
- `vscode-hive` is renamed to `vscode-arkive` for the release-attached VSIX, with the compatibility floor lowered to VS Code 1.64.0.
- The release workflow now builds and tests `vscode-arkive`, publishes `oc-arkive`, and attaches the VSIX to the GitHub Release.

## [1.4.9] - 2026-05-23

### Changed
- **OpenCode package renamed to `oc-arkive`**: The forked OpenCode runtime now publishes under the npm package name `oc-arkive`, so OpenCode users can install it with `"plugin": ["oc-arkive@latest"]`.
- **Release workflow narrowed to OpenCode**: Tagged releases now build and test `hive-core` plus `oc-arkive`, publish only the OpenCode npm package, and create the GitHub Release from checked-in release notes.

### Fixed
- **CI install no longer resolves unpublished `hive-core` pins**: Non-release workspace packages now use local workspace references for `hive-core`, preventing root `bun install` from fetching unavailable npm versions during the OpenCode-only release.

## [1.4.8] - 2026-04-23

### Added
- **Claude Code plugin marketplace listing**: New `.claude-plugin/marketplace.json` at the repo root. Users can now install via `/plugin marketplace add tctinh/agent-hive` + `/plugin install hive@agent-hive`.
- **Release contract covers the npx-based MCP wiring**: `release-artifacts.test.mjs` now asserts `plugin.mcpServers.hive` uses `npx -y -p @tctinh/agent-hive-mcp@latest hive-mcp` and that `claude-code-hive` does not declare `@tctinh/agent-hive-mcp` as a dependency.

### Fixed
- **Claude Code plugin manifest validates against the current schema**: Moved `plugin.json` to `.claude-plugin/plugin.json`; dropped `agents`, `skills`, and `commands` fields so Claude Code auto-discovers them. Previous shape caused `invalid manifest` rejections.
- **Agents now discovered by Claude Code**: Added `name:` to each agent's YAML frontmatter. Claude Code reads the agent name from the frontmatter, not the filename — without it, auto-discovery registered zero agents.
- **MCP runtime spawns successfully from the plugin cache**: Replaced the custom `launch-hive-mcp.mjs` launcher (which could not resolve `@tctinh/agent-hive-mcp` from the plugin cache directory) with `npx -y -p @tctinh/agent-hive-mcp@latest hive-mcp`. No global install required.
- **Top-level README documents actual capabilities**: Removed the misleading "VS Code provides a full Copilot runtime alternative" framing. VS Code extension is a review companion over `.hive/` state, not a runtime.
- **CI green on main**: Dropped root-README assertions for detailed hive-helper documentation — those details live in `packages/opencode-hive/README.md`, not the user-facing root README.

### Removed
- `scripts/launch-hive-mcp.mjs`, `scripts/prepare-workspace-hive-mcp.mjs`, and their tests — obsolete under the npx spawn model.
- `@tctinh/agent-hive-mcp` from `claude-code-hive/package.json` dependencies — npx fetches the runtime at plugin start.

### Changed
- **Version-bearing surfaces refreshed to `1.4.8`**: Root/workspace manifests, plugin manifests, marketplace manifest, MCP runtime version string, exact dependency pins, lockfiles, changelog, release note, and PHILOSOPHY now all align on the same version.

## [1.4.7] - 2026-04-22

### Added
- **Release workflow skips already-published targets**: Each npm publish job now checks `npm view <pkg>@<version>` before running `npm publish`. If the version already exists on the registry, the step is skipped with a notice and the job succeeds. This makes the workflow idempotent and safe to re-run after a partial failure.
- **`@tctinh/agent-hive-mcp` package metadata completed**: Added `repository`, `homepage`, and `bugs` fields. npm's provenance validation (`--provenance`) requires `repository.url` to match the OIDC source; the missing field caused `E422` rejections on every publish attempt.

### Changed
- **Version-bearing surfaces refreshed to `1.4.7`**: Root/workspace manifests, plugin manifests, MCP runtime version string, exact dependency pins, lockfiles, changelog, release note, and PHILOSOPHY now all align on the same version.

## [1.4.6] - 2026-04-22

### Added
- **First-publish support for `claude-code-hive` is now part of the release contract**: The npm publish preflight now distinguishes between already-published packages and a package that does not exist yet, so the first tagged `claude-code-hive` publish can proceed through the normal release workflow instead of failing before `npm publish` runs.
- **Publish preflight auto-derives npm package name from `package.json`**: The preflight script now reads the npm name from each directory's `package.json` rather than assuming directory name equals npm package name, making it resilient to scoped package names like `@tctinh/agent-hive-mcp`.

### Changed
- **MCP runtime package renamed to `@tctinh/agent-hive-mcp`**: The `hive-mcp` npm package name was taken; the package now ships as `@tctinh/agent-hive-mcp`. All module specifiers, dependency declarations, and lockfiles updated accordingly. The package directory on disk remains `packages/hive-mcp`.
- **Version-bearing release surfaces are refreshed to `1.4.6`**: Root/workspace manifests, plugin manifests, exact release dependency pins, the hardcoded `@tctinh/agent-hive-mcp` runtime version, tracked lockfile markers, the changelog, the dedicated release note, and the PHILOSOPHY evolution history now all describe the same shipped patch.
- **Release docs now explain the first-publish path for `claude-code-hive` honestly**: Operator preflight guidance now treats an absent npm package as a first publish instead of assuming collaborator metadata must already exist.

## [1.4.5] - 2026-04-21

### Added
- **Hive now teaches trigger-based skill loading for Copilot work**: The generated Hive prompt and repository-wide guidance now explicitly load `parallel-exploration` for multi-domain research, `systematic-debugging` for bugs and failing tests, `test-driven-development` for implementation, and `verification-before-completion` before completion claims.
- **Task lookup and tool-aware workflow guidance now ship across the built-in skills**: Writing-plans, executing-plans, parallel-exploration, dispatching-parallel-agents, systematic-debugging, test-driven-development, and verification-before-completion now explain when `hive_status()`, browser tools, Playwright MCP, `todo`, and `vscode/memory` materially improve the work instead of treating those capabilities as ambient background tools.

### Changed
- **Generated Scout, Forager, and Hygienic prompts now explain when to use browser, Playwright, todo, and memory**: The committed `.github/agents/*` artifacts and their generators now give role-specific guidance for rendered UI inspection, repeatable browser automation, active checklists, and durable note-taking.
- **Copilot instructions and workflow guidance now prefer task-triggered tool usage over generic capability lists**: The repo-wide Copilot steering and Hive workflow instruction now tell agents to load only the skill or tool guidance the current task actually triggers, reducing guesswork during planning, execution, and verification.
- **Version-bearing release surfaces are refreshed to `1.4.5`**: Root/workspace manifests, `packages/opencode-hive/plugin.json`, tracked workspace lockfile markers, the changelog, the dedicated release note, and the PHILOSOPHY evolution history now all describe the same shipped patch.

### Fixed
- **Multi-domain read-only investigations no longer leave `parallel-exploration` implicit**: Hive's generated Copilot guidance now makes the fan-out path explicit instead of relying on agents to infer the right skill from a generic list.
- **Committed generated Copilot artifacts no longer drift behind the updated generator contract**: The `.github/agents`, `.github/instructions`, `.github/copilot-instructions.md`, and `.github/skills/*` outputs are resynchronized with the source generators for the new tool-aware guidance.

## [1.4.4] - 2026-04-21

### Added
- **Copilot-native scaffolding now ships the full review/execution surface**: The generated `.github` artifact suite now carries the modern Copilot-first Hive workflow end to end — aligned agents, prompts, instructions, hooks, and skills that treat `plan.md` as the single required review and execution document while leaning on native browser, MCP, memory, and delegation capabilities instead of legacy helper flows.
- **Official ast-grep MCP adoption is now part of the shipped package contract**: The OpenCode-side package, templates, and supporting docs now point at the official ast-grep MCP server surface, so the recommended verification and structural-search setup no longer depends on an implied custom launcher story.

### Changed
- **Hive's Copilot/VS Code path now tells one response-first story**: The VS Code extension surface, generated Copilot agents, and supporting artifacts now consistently favor direct `@forager` execution, structured `hive_task_update` progress reporting, and a short final natural-language handoff rather than older worktree/merge-oriented Copilot guidance.
- **Generated agent metadata is aligned with current GitHub Copilot contracts**: Hive now keeps GPT-5.4 with no curated `tools:` block, Scout and Hygienic use Claude Sonnet 4.6, Forager offers GPT-5.4 or Claude Sonnet 4.6, and curated subagents now consistently expose `web`, `browser`, `io.github.upstash/context7/*`, `playwright/*`, `todo`, and `vscode/memory` where the Copilot path benefits from them.
- **Version-bearing release surfaces are refreshed to `1.4.4`**: Root/workspace manifests, `packages/opencode-hive/plugin.json`, tracked workspace lockfile markers, the changelog, the dedicated release note, and the PHILOSOPHY evolution history now all describe the same shipped `1.4.4` contract.

### Fixed
- **Generated Copilot artifacts no longer drift behind their source generators**: Stale model strings, outdated scoped tool IDs, and missing browser / Context7 / memory / todo assignments are now corrected in both generator source and committed artifacts, reducing divergence between what `initNest` produces and what the repo documents.
- **Worker completion stays machine-readable without losing the human summary**: The response-first worker path now preserves structured task-state updates and still ends with a concise natural-language handoff, making orchestrator state and operator review easier to trust.
- **OpenCode plan approval no longer depends on removed overview review counts**: `opencode-hive` now follows the shared plan-only approval contract instead of referencing the deleted `reviewCounts.overview` field, which restores a clean package build for release verification.

## [1.4.3] - 2026-04-12

### Added
- **Selective release recovery is now an explicit operator workflow**: The release documentation and workflow contract now describe how to rerun only the unfinished release targets for an existing `vX.Y.Z` tag, instead of improvising ad-hoc recovery after a partial publish.

### Changed
- **Copilot askQuestions parity now ships consistently across generated artifacts (PR #82)**: The merged askQuestions parity work is now part of the documented `1.4.3` release story, keeping the VS Code/Copilot artifact surface aligned with the same planning and execution flow that Hive already exposes elsewhere.
- **Release hardening now ships as part of the same patch**: `release:check` continues to enforce both the release artifact and workflow contracts, the workflow uses the checked-in npm publish access helper, and the release docs now spell out rehearsal-before-tagging plus tag-backed recovery so operators can validate and recover releases without relying on stale helper flows.

### Fixed
- **Release recovery guidance now matches the actual workflow gates**: The shipped docs and tests now reflect that manual rehearsals never publish, recovery is tag-only, and a recovery run must opt into the exact unfinished targets, reducing the chance of accidental republish attempts from the wrong ref or mode.

## [1.4.2] - 2026-04-10

### Added
- **Project-local config at `.hive/agent-hive.json` (PR #77)**: Agent Hive now reads config with explicit precedence: `<project>/.hive/agent-hive.json` first, falling back to the legacy `<project>/.opencode/agent_hive.json`, then global `~/.config/opencode/agent_hive.json`. If the new project config exists but is invalid, it skips the legacy fallback and falls back to global defaults with a visible `[hive:config]` runtime warning — rather than silently inheriting a stale config.
- **`hive_status()` now surfaces `helperStatus` (OpenCode-only, PR #79)**: Machine-readable interrupted wrap-up state is now available directly in `hive_status()` output under the `helperStatus` key. Fields include `doneTasksWithLiveWorktrees`, `dirtyWorktrees`, `nonInProgressTasksWithWorktrees`, `manualTaskPolicy`, and `ambiguityFlags`, giving orchestrators and operators an explicit, queryable surface for diagnosing stuck state.
- **Integrated issue #72 regression suite (PR #79)**: E2e smoke tests now cover the `3b`/`3c` helper follow-up failure modes from issue #72 — specifically, `hive_task_create` append-only enforcement and `hive_status` `helperStatus` contract — as a gated regression that runs with the standard `bun run test` suite.

### Changed
- **`hive-helper` is now a bounded hard-task operational assistant (PR #79)**: Previously merge-only, `hive-helper` now documents three bounded modes — merge recovery, state clarification, and safe manual follow-up assistance — while keeping the contract honest: manual tasks remain append-only, unfinished-task dependencies require plan amendment back to Hive/Swarm, and Helper stays runtime-only and network-blind. Its tool boundary is locked to `hive_merge`, `hive_status`, and `hive_context_write` only.
- **GitHub Copilot restored as a VS Code desktop preview path (PR #80)**: Hive's forward support story now reflects the milestone-1 direction honestly. OpenCode remains the first-class runtime. The VS Code desktop path is back as a supported preview via revived VS Code LM tool registration, modernized Copilot-native artifacts (prompt files, `copilot-instructions.md`, updated skill templates), and guidance that leans on Copilot's built-in browser, MCP, and Playwright workflows — without claiming parity across GitHub.com, cloud, CLI, or JetBrains.
- **OpenCode runtime contract trimmed to verifiable surfaces (PR #79)**: Removed `todoProjection`, `checkpoint.json`, child-session replay/provenance plumbing, and prompt/doc/test assertions that depended on extra runtime-only contracts that do not exist in the shipped OpenCode binary. Recovery stays bounded through durable `.hive` session metadata and `worker-prompt.md`.
- **Deterministic manual-task accept/reject matrix (PR #79)**: `TaskService.createManualTask()` now enforces the documented append-only, DAG-preserving policy deterministically: explicit dependencies on not-done tasks are rejected, insertion at non-sequential order positions is rejected, and the error messages are machine-readable with the correct follow-up action.
- **VS Code sidebar and bootstrap surfacing expanded (PR #80)**: `sidebarProvider` now surfaces more Hive artifacts (plan, tasks, context), `initNest` scaffolding generates updated Copilot-native artifact structure, and `regenerateAgents` refreshes the full suite including prompt files and `copilot-instructions.md`.
- **Plugin manifest regenerated to match slimmer runtime (PR #79)**: `packages/opencode-hive/plugin.json` regenerated to reflect only the hooks, tools, and agents that the plugin actually registers — removing stale contract entries that referenced removed infrastructure.

### Fixed
- **OpenCode smoke test no longer depends on local binary or layout assumptions (PR #79)**: `plugin-smoke.test.ts` is now gated behind a real `opencode` CLI check so CI no longer fails on environments without OpenCode installed. The `.opencode/plugin/hive.ts` fixture path is corrected to match the actual installed layout.

## [1.4.1] - 2026-04-10

### Changed
- Release prep and recovery guidance now document version-agnostic `vX.Y.Z` release steps, required npm / VS Code credential preflights, recovery of the missed `1.4.0` publish from the tagged commit, and the hardening/package-contract prep expected before tagging `1.4.1`.

### Fixed
- `opencode-hive` npm package now correctly includes `templates/` directory in the published artifact (`files` whitelist in `package.json`).
- `release-artifacts.test.mjs` is now version-aware (reads version dynamically from root `package.json`) and includes tarball assertions for `dist/index.js`, `skills/`, and `templates/`.
- GitHub Actions release workflow now runs `npm whoami` + `npm access list collaborators` preflight before `npm publish`, and `npx @vscode/vsce verify-pat` before VS Code publish, to catch expired credentials before attempting the upload.

## [1.4.0] - 2026-04-07

### Added
- **Reserved context semantics documented end-to-end**: Clarified `overview` as the human-facing summary/history surface, `draft` as planner scratchpad, and `execution-decisions` as orchestration log while keeping `plan.md` as execution truth and AGENTS promotion limited to durable context.

### Changed
- **OpenCode is now the first-class harness story**: `opencode-hive` remains the primary supported runtime, `vscode-hive` stays as the review/sidebar companion, and GitHub Copilot / VS Code language-model-tool support is no longer a first-class supported path starting in `1.4.0`.
- **Branch hardening now ships as one coherent minor release**: Helper merge isolation and compaction/recovery guidance land together here instead of being described as separate patch follow-ups.
- **Bootstrap continuity is kept for now**: Existing `.github/*` artifact generation remains available for teams that still rely on it, but it is continuity scaffolding rather than the recommended primary workflow.

### Fixed
- **Helper/runtime boundary drift**: `hive-helper` remains merge-only, reducing the chance that helper flows escape their integration-only role.
- **Historical context overreach**: AGENTS synchronization now respects durable-only boundaries instead of treating all context as equal execution input.

## [1.3.6] - 2026-04-04

### Added
- **Worker-specific post-compaction replay (PR #67)**: Task-worker recovery now replays a bounded resume contract that re-binds the resumed Forager to the exact current task, re-reads the original `worker-prompt.md`, and explicitly forbids turning compaction recovery into merge/planning work
- **Structured DAG-aware manual tasks (PR #69)**: Manual tasks now carry structured metadata/spec content, explicit `dependsOn`, and refreshed pending-task sync support so follow-up work can be modeled as first-class DAG nodes instead of implicit sequential leftovers

### Changed
- **Review follow-up routing is now explicit**: Hive and Swarm now distinguish inline fixes, isolated manual tasks, and true plan amendments so review feedback changes the right execution surface instead of being forced through one generic path
- **Pending task refreshes preserve execution history**: `hive_tasks_sync({ refreshPending: true })` now rewrites only pending plan tasks from the latest approved plan while keeping manual tasks and tasks with execution history intact

### Fixed
- **Task-worker drift after compaction**: Resumed workers are re-bounded to their stored feature/task assignment instead of recovering into a generic assistant posture that can drift past the active task
- **Implicit dependency mistakes in follow-up work**: Manual-task creation and plan refresh flows now make dependencies explicit, reducing accidental sequencing errors when review feedback introduces new DAG edges

## [1.3.5] - 2026-03-30

### Added
- **Durable compaction recovery (PR #64)**: Main now persists global Hive session identity in `.hive/sessions.json`, classifies sessions as `primary`, `subagent`, `task-worker`, or `unknown`, and re-anchors compacted sessions so recovery can resume with the correct role and constraints instead of rediscovering state from scratch
- **Task-worker recovery from `worker-prompt.md`**: Compacted task workers now recover from durable worktree assignment metadata and the original `worker-prompt.md` launch contract so they resume the right task instead of drifting into generic planner behavior

### Changed
- **Directive replay after compaction**: Primary and subagent sessions now persist their original directive and replay it once on the first resumed turn so compaction recovery restores both role metadata and the user/task assignment together
- **Release history on main completed**: Main now carries forward the previously missing `v1.3.4` changelog and release-note record before documenting the new PR #64 work, so the `1.3.x` story distinguishes the shipped `v1.3.4` history repair from the new `v1.3.5` recovery changes

### Fixed
- **Session recovery after OpenCode compaction**: Hive now restores primary, subagent, and task-worker sessions from durable state without depending on prompt preservation, reducing the chance of lost role boundaries or missing assignment context after compaction

## [1.3.4] - 2026-03-25

### Added
- **PR #62 history-alignment release note**: Added a dedicated `v1.3.4` release record for PR #62 / `488aa29` so the `1.3.x` line now documents the reserved `context/overview.md` workflow, document-aware review handling, overview-first status/sidebar surfacing, indexed feature storage, and planner/orchestrator guidance under the corrective patch where this history alignment is explained honestly

### Changed
- **Release history alignment for PR #62**: Rewrote the `v1.3.2` changelog and release note so they no longer claim PR #62 literally shipped in `v1.3.2`; those records now explain that the release branch did not yet include the formal PR #62 history and that the explicit alignment arrives in `v1.3.4`
- **Version Bump**: Bumped root and package versions to `1.3.4` (`agent-hive`, `hive-core`, `opencode-hive`, `vscode-hive`)

### Fixed
- **Technically honest patch narrative**: Clarified that `v1.3.4` is a history-correction patch on top of `v1.3.3`, not new conflict resolution, because the shipped `1.3.x` tree already matched the PR #62 behavior being documented

## [1.3.3] - 2026-03-24

### Added
- **Recovered PR #57 payload**: Restored the missing VS Code / Copilot rewrite that should have been present on the release branch, including generated Copilot artifacts, updated LM tool wiring, regenerate-agents support, and the intended extension/sidebar cleanup

### Changed
- **Historical release notes corrected**: Split the published `v1.3.2` narrative from the actual `v1.3.3` recovery scope so the changelog no longer claims PR #57 shipped in `v1.3.2`
- **Version Bump**: Bumped root and package versions to `1.3.3` (`agent-hive`, `hive-core`, `opencode-hive`, `vscode-hive`)

### Fixed
- **Release lockfile repair**: Regenerated `package-lock.json` from corrected manifests so workspace versions now match `1.3.3` without corrupting the third-party `node_modules/once` entry
- **Undocumented shipped `v1.3.2` fix now recorded**: The release history now acknowledges the `6a2d870` status manifest test stabilization that shipped in `v1.3.2` but was omitted from the original notes

## [1.3.2] - 2026-03-21

### Added
- **Reserved Human-Facing Overview (PR #62)**: Features can now maintain `.hive/features/<feature>/context/overview.md` as the primary human-readable summary/history file while continuing to use existing context tooling for writes and updates
- **Document-Aware Review Tracking**: Plan and overview reviews now store unresolved threads separately so status, approvals, and UI review flows can distinguish `plan` feedback from `overview` feedback
- **Overview-First Status and VS Code Surfacing**: Hive status output and the VS Code extension now surface overview metadata, open overview first for humans when present, and keep the reserved overview out of generic context duplication
- **Reserved-Overview and Release-Branch Regression Coverage**: Added focused service, prompt, status, approval, sidebar, and plugin smoke tests covering overview exclusion from worker execution context, document-aware approval behavior, and the restored release-branch UX behavior

### Changed
- **Planner and Orchestrator Guidance**: Plan-writing prompts, tool messaging, and planning skills now instruct agents to refresh `context/overview.md` as the primary human-facing review artifact after meaningful plan changes while keeping `plan.md`/`spec.md` as execution truth
- **Approval Gate Semantics**: Plan approval now reports and blocks on unresolved comments in either `plan` or `overview`, including overview-first review flows in the VS Code extension and OpenCode plugin
- **Release-Branch VS Code Behavior Preserved**: Reconciliation work kept the dedicated Overview sidebar entry, excluded `overview.md` from generic context duplication, and re-exposed the `hive_status` language-model tool manifest entry after the PR #57 rewrite landed on the release branch
- **Custom Commit/Merge Messages (#63 / `ac7e78d`) Preserved**: The integrated release branch keeps optional `message` support for `hive_worktree_commit` and `hive_merge` across core, plugin, and VS Code surfaces
- **Release Verification Stability**: Stabilized the `writeAtomic()` regression coverage so full release verification no longer depends on environment-specific readonly-directory behavior

### Fixed
- **Worker Execution Context Purity**: Reserved `context/overview.md` is no longer injected into worker prompt/spec payloads, preserving `plan.md` as the execution contract
- **Review Approval Feedback**: Approval flows now return document-aware unresolved-comment counts instead of overlooking overview comments or failing with less actionable messaging
- **Status manifest test stabilization (`6a2d870`)**: The shipped `v1.3.2` tag included the `packages/vscode-hive/src/tools/status.test.ts` stabilization fix even though the original release notes were drafted one commit earlier

## [1.3.1] - 2026-03-17

### Added
- **Custom Multi-Model Subagents**: Users can now define `customAgents` in `~/.config/opencode/agent_hive.json` to create additional taskable workers and reviewers derived from `forager-worker` or `hygienic-reviewer`. Custom agents inherit the base prompt, tools, and permissions while allowing targeted overrides for `model`, `temperature`, `variant`, and `autoLoadSkills`
- **`hive_worktree_start` Tool**: New dedicated tool for normal task starts, split from `hive_worktree_create`. `hive_worktree_start` handles pending/failed tasks; `hive_worktree_create` is now exclusively for resuming blocked tasks (`continueFrom: "blocked"`)
- **Custom Agent Delegation in `hive_worktree_start`**: Returns `defaultAgent`, `eligibleAgents`, and delegation instructions so orchestrators can choose the best-matching configured worker instead of always using the built-in forager
- **Custom Agent Prompt Injection**: Configured custom subagents are surfaced in primary orchestrator prompts (`hive-master`, `architect-planner`, `swarm-orchestrator`) under a "Configured Custom Subagents" section for routing guidance
- **Reserved-Name Guardrails**: Custom agent IDs cannot shadow built-in Hive agents, plugin aliases, or OpenCode operational agent IDs
- **Seeded Config Templates**: `hive_init` generates `agent_hive.json` with commented-out custom agent examples that are self-disqualifying, making it easy to define custom agents by filling in real values
- **`compaction-hook.test.ts`** and **`hook-cadence.test.ts`**: New regression tests for hook behavior and cadence logic
- **`HOOK_CADENCE.md`**: Documentation for the hook cadence system

### Changed
- **`hive_worktree_create` API Hardened**: Now exclusively for blocked-resume paths. Rejects calls where task state is not `blocked` with a structured `terminal: true` error to stop retry loops. Returns `reason: "task_not_blocked"` and `correctTool: "hive_worktree_start"` for clear orchestrator guidance
- **Blocked-Resume Response Contracts**: All blocked-resume guard responses now include `success`, `terminal`, `reason`, and `nextAction` fields for machine-readable orchestration
- **Agent Prompts (Hive, Swarm)**: Updated tool guidance to use `hive_worktree_start` for normal starts and `hive_worktree_create` strictly for blocked resumes. Added "Configured Custom Subagents" section with reviewer routing guidance
- **Dependency Check responses**: `executeWorktreeStart` now returns `terminal: true` with `reason: "dependencies_not_done"` when task dependencies are unmet
- **`hive_status` nextAction**: Updated to suggest `hive_worktree_start` for runnable tasks
- **Skills Updated**: `dispatching-parallel-agents`, `executing-plans`, and `parallel-exploration` skills updated for `hive_worktree_start` / `hive_worktree_create` split
- **ConfigService Extended**: Normalizes custom agents, inherits effective base-agent runtime config, and exposes lookup helpers for custom agent resolution
- **Variant Hook Extended**: Applies configured variants to accepted custom agents through the shared `chat.message` variant hook path
- **VSCode Extension Aligned**: `exec.ts`, `status.ts`, `task.ts`, and `initNest.ts` updated to reflect the `hive_worktree_start` / `hive_worktree_create` semantics split
- **Version Bump**: Bumped root and package versions to `1.3.1` (`agent-hive`, `hive-core`, `opencode-hive`, `vscode-hive`)

### Fixed
- **Blocked-Resume Retry Loops**: Orchestrators that drifted into retrying `continueFrom: "blocked"` on non-blocked tasks now receive a hard terminal rejection with a corrective `nextAction`, breaking the loop
- **Skill Template Reference**: `parallel-exploration` skill now references `hive_worktree_start` (not `hive_worktree_create`) for parallel implementation work
- **Custom Agent Skill Deduplication**: Inherited `autoLoadSkills` are merged and deduplicated against base agent skills so skills are not loaded twice

### Design Notes
- Base agents supported for custom derivation: `forager-worker` and `hygienic-reviewer` only — primary planner/swarm/scout derivation explicitly out of scope (likely never supported)
- No automatic semantic router added; orchestrators still choose the worker/reviewer from prompt-visible descriptions — keeps models in control of routing decisions
- Custom prompt overrides not supported in this slice — the combination of Hive system prompt + role `description` field is sufficient for correct model "expert mode" activation
- Self-disqualifying config templates chosen over JSONC comments to maintain JSON schema compatibility

## [1.3.0] - 2026-02-25

### Added
- **Multi-Source Prompt Alignment (OMO + Claude + Anthropic + Codex)**: Updated Forager, Hive, Swarm, and Scout prompts with stronger intent extraction/verbalization, exploration hierarchy, verification discipline, and concise instruction patterns
- **PHILOSOPHY.md v1.3.0 Evolution Notes**: Added a dedicated evolution section documenting adopted patterns, rejected patterns, and rationale across all four source guides

### Changed
- **Verification Model**: Shifted from mandatory TDD verification to best-effort worker verification + orchestrator batch testing. Workers use ast-grep for lightweight code checks in worktrees (no project dependencies needed). Orchestrators run full build + test suite after merging each batch on the main branch
- **Forager Prompt**: Removed TDD flow, added best-effort ast-grep verification model. Workers focus on writing quality code with ~80% confidence, not overthinking verification. Added `ast_grep_scan-code` and `ast_grep_find_code` to Allowed Research tools
- **Hive Prompt**: Added Batch-Merge-Verify Workflow section — orchestrator merges batch, runs `build` + `test`, diagnoses failures with full context
- **Swarm Prompt**: Same batch-merge-verify workflow as Hive. Replaced "Merge only after verification passes" with batch workflow reference
- **AGENTS.md**: Updated worktree dependency note and P6 description to reflect best-effort + batch verification model
- **Verification Gate Softened**: `hive_worktree_commit` no longer hard-rejects commits without test/build keywords. Returns advisory `verificationNote` field instead, keeping keyword tracking for observability
- **Prompt Contract Cleanup**: Restored compatibility phrases required by prompt regression tests while keeping aligned behavior updates (turn termination wording, completion/blocked guidance, verification section headings)
- **Branch Hygiene for Hive Artifacts**: Removed `.hive/features/omo-pattern-alignment` files from git tracking on this branch while preserving local copies for operator continuity
- **Version Bump**: Bumped root and package versions to `1.3.0` (`agent-hive`, `hive-core`, `opencode-hive`, `vscode-hive`)

### Fixed
- **AST Tool Name Mismatch**: Replaced non-existent `ast_grep_search` prompt references with available AST tools
- **Plugin E2E Contract**: Updated plugin smoke test expectation to match advisory `verificationNote` behavior for `hive_worktree_commit` when verification evidence is missing

### Design Notes
- Symlinks for shared node_modules rejected: cross-platform risk (Windows), potential dependency conflicts
- Pure batch testing (zero worker verification) rejected: too many back-and-forth cycles
- ast-grep chosen over LLM self-review: already integrated via MCP, no new dependencies, ~80% accuracy vs ~50% for LLM review
- Agent prompts kept language-agnostic (not bun/node specific) since Hive supports Python, Go, Rust, etc.

## [1.2.0] - 2026-02-08

### Added
- **Docker Mastery Skill**: On-demand skill teaching agents container thinking — debugging, docker-compose, Dockerfile authoring, image optimization, integration testing. Primary user: Forager. Loaded via `hive_skill("docker-mastery")`
- **AGENTS.md Mastery Skill**: On-demand skill teaching agents what makes effective pseudo-memory — signal vs noise filtering, section structure, when to prune. Primary users: Hive, Swarm, Architect. Loaded via `hive_skill("agents-md-mastery")`
- **Atomic AGENTS.md Apply**: New `apply` action on `hive_agents_md` tool — agents propose → user approves → apply writes atomically to eliminate manual edit errors
- **Persistent Sandbox Containers**: One container per worktree, reused across commands via `docker exec`. 50 test runs = 1 container (not 50). Reduces overhead, speeds up test execution
- **Context Lifecycle Management**: `archive()` moves stale contexts to timestamped archive/, `stats()` reports context health (count/size/age), size warning at 20K chars
- **Sandbox Bypass Audit Logging**: All HOST: commands logged with `[hive:sandbox]` prefix for visibility into sandbox escape usage

### Changed
- **Discovery Gate Tightened**: Replaced substring match with regex + 100 char minimum content length. Empty or comment-hidden Discovery sections now rejected (P7 Hard Gates enforcement)
- **Forager Prompt**: Removed HOST: escape hatch documentation — agents must report as blocked and ask users when host access needed
- **Agent Prompts (Hive, Swarm, Forager)**: Added skill references for docker-mastery and agents-md-mastery
- **Skill Count**: 9 skills → 11 skills (docker-mastery, agents-md-mastery added)
- **JSON Schema**: Added sandbox, dockerImage, and persistentContainers properties to agent_hive.schema.json

### Fixed
- **Discovery Gate Bypass**: Empty Discovery sections or hidden Discovery headers (in HTML comments) no longer pass validation

## [1.1.1] - 2026-02-08

### Added
- **AGENTS.md Self-Maintenance Tool**: New `hive_agents_md` tool with `init` and `sync` operations — agents can bootstrap AGENTS.md from codebase analysis and propose updates from feature context discoveries (with approval gate per P2)
- **Docker Sandbox Isolation**: Level 1 Docker sandboxing for worker execution — transparent bash interception wraps test commands in containers, auto-detects project runtime (node/python/go/rust), includes `HOST:` escape hatch for host-level operations

### Changed
- **Architect Prompt Hardened**: Expanded intent classification with Strategy column, 6-item clearance checklist, Test Strategy section, Turn Termination rules
- **Forager Prompt Hardened**: "Resolve Before Blocking" guidance (try 3+ approaches), expanded Orient pre-flight, 6-item Completion Checklist
- **Forager Prompt**: Added Docker Sandbox awareness section to Iron Laws — explains transparent container wrapping and HOST: escape hatch
- **Scout Prompt Fixed**: Fixed leaked persistence example (truncated research dump), added year awareness to Iron Laws
- **Swarm Prompt Hardened**: Removed non-existent "oracle" subagent reference, added "After Delegation — VERIFY" checklist, Turn Termination
- **Hive Prompt Hardened**: Turn Termination (valid/invalid endings), Hard Blocks table replacing vague Iron Laws prose, AI-Slop Flags
- **Hygienic Prompt Hardened**: Agent-executable verification emphasis with ✅/❌ examples, expanded Active Implementation Simulation
- **Writing-Plans Skill**: Added agent-executable acceptance criteria guidance
- **Hive Skill Loading**: Added `systematic-debugging`, `test-driven-development`, `verification-before-completion` to Hive's skill table
- **PHILOSOPHY.md**: Added "Wax Seal" (sandbox) to Hive Terminology table, added v1.1.1 evolution notes documenting AGENTS.md integration and Docker sandbox design decisions
- **Agent Prompts (Hive + Swarm)**: Added AGENTS.md maintenance guidance — orchestrators sync context findings after feature completion

### Removed
- **Onboarding Skill**: Deleted — unreferenced by any agent (10 skills → 9)

### Fixed
- **Broken Skill References**: Fixed `executing-plans` referencing deleted `finishing-a-development-branch`, fixed `test-driven-development` referencing non-existent `@testing-anti-patterns.md`
- **Skill Registry Regenerated**: `registry.generated.ts` updated to reflect 9 skills

### Stats
- 6 agent prompts updated, 3 skills fixed/removed, 39 prompt tests added/updated
- Clean build across all 3 packages, 9 skills registered

## [1.1.0] - 2026-02-06

### Added
- **Worker Orient Phase**: Forager agents now run a pre-flight checklist before coding — read references, check patterns, verify assumptions. Prevents "code first, ask questions later" failures
- **Task-Type Auto-Inference**: `buildSpecContent()` automatically infers task type (greenfield/testing/modification/bugfix/refactoring) from task name and plan section, giving workers better context without manual annotation
- **Post-Batch Code Review Checkpoints**: After each batch merge, orchestrators (Hive + Swarm) prompt for optional Hygienic reviewer consultation to catch drift early
- **Scout Research Persistence**: Scout agents now persist research findings to context files via `hive_context_write`, so discoveries survive for future workers instead of dying with the session
- **Active Discovery**: Planning agents (Hive + Architect) challenge user assumptions during planning — collaborative pushback on proposals that may not survive "Good Enough Wins" (P4)
- **Worktree Info in `hive_status`**: Task status output now includes worktree path and branch info per task for better visibility

### Changed
- **Tool Consolidation**: Simplified from 22 tools → 14 tools by removing redundant background task and journal infrastructure
- **Tool Rename**: `hive_exec_start` → `hive_worktree_create`, `hive_exec_complete` → `hive_worktree_commit` — names now reflect the worktree-based execution model
- **Worker Summary Guidance**: Forager prompts now guide richer summaries (files changed, key decisions, gotchas, what's left) instead of the old notepad-based approach
- **All Agent Prompts Updated**: Hive, Swarm, Architect, Scout, Forager, Hygienic — all reflect the consolidated tool set and new capabilities
- **All Skills Updated**: Removed background task references, renamed exec→worktree throughout
- **VS Code Extension Updated**: Tool registrations reflect the 14-tool set

### Removed
- **Background Task Infrastructure**: ~5,000 lines deleted — `agent-gate.ts`, `concurrency.ts`, `manager.ts`, `poller.ts`, `store.ts`, `types.ts`, `background-tools.ts` and tests. The complexity wasn't justified; direct worktree execution is simpler and more reliable
- **`delegateMode` Config**: Removed from types and configuration — no longer needed without background tasks
- **Journal Infrastructure**: Removed journal paths, templates, and references from hive-core — journals were write-only artifacts nobody read
- **8 Redundant Tools**: `hive_background_start`, `hive_background_status`, `hive_background_cancel`, `hive_background_result`, `hive_exec_start`, `hive_exec_complete`, `hive_journal_read`, `hive_feature_status`
- **Dead Notepad References**: Cleaned up stale notepad guidance from forager prompt

### Fixed
- **Stale Tool References**: `hive_exec_start`/`hive_exec_complete` → `hive_worktree_create`/`hive_worktree_commit` in PHILOSOPHY.md and all documentation

### Stats
- 54 files changed, 512 insertions, 7,328 deletions (net ~6,800 lines removed)
- Test suite: 88 tests across 5 files (4 new tests for task-type inference)
- Clean build across all 3 packages (hive-core, opencode-hive, vscode-hive)

## [1.0.7] - 2026-02-04

### Added
- **E2E Smoke Tests**: Comprehensive end-to-end testing suite for the OpenCode plugin
  - Plugin smoke tests covering core functionality
  - Better test coverage for task delegation workflows
- **@path Prompt References**: Use `@path` prompt references for task delegation
  - More reliable worker prompt referencing for native tasks
  - Improved path handling in worker prompts

### Fixed
- **Missing Dependency Skills**: Fixed missing dependency skills in OpenCode agents
  - Align plan templates with updated dependency guidance
  - Architect agent: updated to include missing dependency skills
  - Hive agent: synchronized with new dependency handling
  - Swarm agent: added missing skill references
  - Skills registry: regenerated to include all required dependencies

### Changed
- **Documentation**: Enhanced documentation across all packages
  - AGENTS.md: Added guidance on worker prompt referencing
  - OpenCode Hive README: Expanded documentation on task delegation
  - DATA-MODEL.md: Updated data model documentation
  - HIVE-TOOLS.md: Clarified tool usage patterns
- **Writing-Plans Skill**: Major skill documentation update
  - 95 insertions, 52 deletions for better clarity
  - Better dependency annotation guidance
  - Clearer task structure documentation

## [1.0.6] - 2026-02-03

### Added
- **Task Dependency System**: Full dependency tracking and enforcement for task ordering
  - Parse task dependencies from plan templates using `@dep:task-name` syntax
  - Persist task dependencies in status metadata for runtime validation
  - Validate task dependency graphs during `hive_tasks_sync` to catch cycles and missing dependencies
  - Enforce dependencies at execution entrypoints to ensure proper task sequencing
  - Surface runnable tasks and dependency blocks in `hive_status` for visibility
  - Guide dependency-aware task batching to optimize parallel execution while respecting dependencies
  - Dependency annotations in plan templates with clear syntax documentation
- **Architect Task Delegation**: Allow Architect agent to delegate execution tasks via `task()` function
  - Enable Architect to transition from planning to execution by spawning workers
  - Document task() parallelism rules in dispatching-parallel-agents skill
  - Add task-mode guidance to parallel-exploration skill
  - Align Hive/Swarm prompts and tools template with delegateMode configuration

### Fixed
- **Scout Agent Improvements**: Prevent scout background recursion and auto-loading issues
  - Stop scout auto-loading parallel exploration skill unnecessarily
  - Block background delegation from subagents to prevent recursion
  - Disable delegation tools inside workers for proper permission boundaries
  - Deny delegation permissions for subagents to enforce architectural boundaries
  - Prevent scout background recursion with proper checks
- **Dependency Graph Alignment**: Fix alignment of legacy dependency fallback across all tools
- **Spec Generation**: Unify spec generation across sync and exec for consistency
- **Tool Alignment**: Align opencode hive tools with dependency graphs

### Changed
- **Documentation**: Comprehensive documentation updates
  - Standardize on `hive_background` tools terminology
  - Update background task reminders with better guidance
  - Describe dependency semantics in `hive_status` documentation
  - Clarify Architect task() delegation rules

### Tests
- Extended dependency parsing and enforcement coverage

## [1.0.5] - 2026-01-31

### Added
- Support user custom skills for autoloader

### Fixed
- Normalize Windows path casing in prompt validation and plan comments

## [1.0.4] - 2026-01-29

### Added
- New `code-reviewer` skill for reviewing code changes.

### Fixed
- Inject `autoLoadSkills` in prompts to ensure agents receive skill instructions reliably.


## [1.0.2] - 2026-01-27

### Added
- `agentMode` and `delegateMode` configuration for unified or dedicated agent orchestration.
- Gated agent registration based on `agentMode`.

### Changed
- Improved package-wide build scripts and build order using `bun --filter`.
- Updated default configuration generation and accessors.

### Fixed
- Resolved issues with `opencode.json` registration in unified mode.

## [1.0.1] - 2026-01-27

### Added
- Parallel exploration skill with default auto-load for planner agents.
- Per-agent model variant configuration in opencode-hive.
- Selective disable support for skills and MCPs.

### Changed
- Background task timeout guidance and defaults (30–120s guidance, 60s default).
- Delegation/planning tuning and worker prompt de-dup + prompt file delegation.

### Tests & Docs
- Stabilized runtime smoke tests and auto-load skill coverage.
- Documented per-agent variant configuration.

## [0.8.3] - 2026-01-20

- See the GitHub release/tag `v0.8.3` for details.


## [0.8.2] - 2026-01-11

- See the GitHub release/tag `v0.8.2` for details.

[Unreleased]: https://github.com/imarshallwidjaja/agent-hive/compare/v8.0.0...HEAD
[8.0.0]: https://github.com/imarshallwidjaja/agent-hive/compare/v7.0.0...v8.0.0
[7.0.0]: https://github.com/imarshallwidjaja/agent-hive/compare/v6.0.0...v7.0.0
[6.0.0]: https://github.com/imarshallwidjaja/agent-hive/compare/v5.3.0...v6.0.0
[5.3.0]: https://github.com/imarshallwidjaja/agent-hive/compare/v5.2.0...v5.3.0
[5.2.0]: https://github.com/imarshallwidjaja/agent-hive/compare/v5.1.0...v5.2.0
[5.1.0]: https://github.com/imarshallwidjaja/agent-hive/compare/v5.0.0...v5.1.0
[5.0.0]: https://github.com/imarshallwidjaja/agent-hive/compare/v4.2.0...v5.0.0
[4.2.0]: https://github.com/imarshallwidjaja/agent-hive/compare/v4.1.0...v4.2.0
[4.1.0]: https://github.com/imarshallwidjaja/agent-hive/compare/v4.0.0...v4.1.0
[4.0.0]: https://github.com/imarshallwidjaja/agent-hive/compare/v3.0.0...v4.0.0
[3.0.0]: https://github.com/imarshallwidjaja/agent-hive/compare/v2.5.0...v3.0.0
[2.5.0]: https://github.com/imarshallwidjaja/agent-hive/releases/tag/v2.5.0
