---
name: parallel-exploration
description: "Agent Hive workflow skill for Scout fan-out. Use when a Hive agent needs parallel, read-only exploration through native subagent calls, including wide mode (swarm scouting) for research that must support a coverage claim."
---

# Parallel Exploration (Scout Fan-Out)

## Overview

When you need to answer "where/how does X work?" across multiple domains (codebase, tests, docs, OSS), investigating sequentially wastes time. Each investigation is independent and can happen in parallel.

**Core principle:** Use one independently answerable, non-overlapping, context-bounded question per fresh Scout session. Launch every currently known, necessary, non-duplicative independent question in the same assistant message, then synthesize the bounded results.

**Delegation kind:** This is exploratory/read-only lightweight delegation. Scouts are one-shot: each question gets a fresh Scout session.

When Architect is task-spawned, it calls one layer of permitted planning helpers (Scout, Investigator, `plan-reviewer`, `approach-advisor`, and `hive-helper`), including same-message independent fan-out, and waits for each helper's result before relying on it. If a helper is interrupted, Architect reports the unresolved helper and its identity to its parent. Architect returns primary-only requests, such as convening a council, to its parent; the parent's live child tools inspect or interrupt the delegated Architect itself, not its helpers. Scout has no session-trace tools. Architect as primary or child routes multi-step trace/evidence questions and known native session/call identities to `hive-helper`; Helper is read-only and terminal. Primaries and Architect perform single direct reads themselves: one `hive_status`, one worktree inspect, or one `hive_task_trace_content` spot-check of a known event ref. Paging a trace, drift comparison, and interrupted-worker evidence packets belong to Helper.

**Safe in Planning mode:** This is read-only exploration. It is OK to use during exploratory research even when there is no feature, no plan, and no approved tasks.

**This skill is for read-only research.** For parallel implementation, feature-task mode uses `hive_worktree_create`, unchanged native Forager calls, and `dispatching-parallel-agents`; Hive Builder or unified Hive ad-hoc mode loads `orchestrating-ad-hoc-work` for decomposition, placement, and integration.

Select Scouts by the retrieval output needed, not by whether the overall request is read-only. A read-only request for diagnosis, correctness judgment, tradeoffs, or solution selection stays with the reasoning owner; Scout may retrieve bounded source evidence for it. A question that needs running code goes to an Investigator under the primary's Experiments method, not to Scout.

Read [references/research-examples.md](references/research-examples.md) when you write your first fan-out of a session and want complete calls, sample decompositions, or slice prompt templates.

## When to Use

**Use when:**
- Investigation spans multiple domains (code + tests + docs)
- Questions are independent (answer to A doesn't affect B)
- The work is read-only (no edits needed) and likely spans multiple files or packages

**Use direct or serial investigation when:**
- Investigation requires shared state or context between questions
- It's a focused question that the primary agent can answer with a bounded direct lookup
- Questions are dependent (answer A materially changes what to ask for B)
- Work involves file edits (use the feature workflow or Hive Builder's `orchestrating-ad-hoc-work` route instead)

Exploratory work can benefit from delegation, but only when independent evidence slices justify it. This skill owns retrieval scheduling. `how` owns an operator-facing explanation and `why` owns explicitly requested historical rationale; neither changes Scout's evidence-only boundary.

## The Pattern

### 1. Decompose Into Independent Questions

Split the investigation into independently answerable, non-overlapping questions, one per domain such as codebase, tests, docs/OSS, or config. Each question should fit in one context window. If a request will not fit in one context window, narrow the slice, capture bounded findings, and return to Hive with recommended next steps instead of pushing toward an oversized final report.

Breadth, ambiguity, multi-domain or multi-repository scope, evidence needs within a whole-incident RCA, and unknown targets are decomposition signals, not capable/custom Scout selection signals. The reasoning owner derives bounded evidence-retrieval slices, not smaller causal questions. Whole-incident RCA remains with the reasoning owner or a best-fit diagnostic worker/advisor; Scout only retrieves the named evidence slices.

Dependent questions are a bad decomposition ("What is X?" then "How is X used?"), and so is anything that is not read-only ("Find the bug" then "Fix the bug").

**Stop and return to Hive when:**
- another question would expand beyond the assigned objective
- a sub-question no longer fits in one context window
- the next useful step is implementation rather than exploration

### 2. Select Researcher For Each Bounded Slice

Choose the researcher only after each evidence-retrieval slice passes the one-window bound check. Use `scout-researcher` by default for each bounded exploratory evidence slice. Select a configured scout-derived custom subagent only when its own description is a closer domain or workflow match for that already-bounded question, or when the operator explicitly names it, and fall back to built-in `scout-researcher` when no configured description is a closer fit. Custom Scouts do not relax the one-window boundary and never replace decomposition or fan-out.

### 3. Decide Dependencies And Dispatch

Dependency decides serial vs parallel. Serialize only when a later prompt needs an earlier result.

<!-- hive-host opencode-v1 -->
Every `task()` call blocks until its child returns. Blocking does not mean serial: emit all independent `task()` calls in the same assistant message, then wait for the batch results. For a dependent question, make one `task()` call, wait for its result, then decide the next. If the only reason for serializing is that `task()` is blocking, that is incorrect.
<!-- /hive-host -->
<!-- hive-host opencode-v2 -->
Every `subagent()` call runs in the background and returns a launch receipt, not the result. Emit all independent `subagent()` calls in the same assistant message, keep doing independent work while they run, and wait for the relevant final report only before a step that depends on it. Launch a dependent question only after the final report it depends on has arrived.
<!-- /hive-host -->

Launch every currently known, necessary, non-duplicative independent question before waiting for any results. Defer only questions whose relevance, objective, or scope depends on earlier evidence.

Each prompt needs a Context Packet: explicit objective, known facts and references, prior failures when relevant, constraints and non-goals, stop and return behavior, and expected output. Keep exact paths, IDs, errors, and provenance. Do not send a task label without the evidence already known to the primary agent. Do not mass-read every context note or treat the first catalog match as proof of sufficient evidence.

<!-- hive-host opencode-v1 -->
Each native `task()` invocation has one primary goal and one terminal report. Every returned result is terminal, so every follow-up uses a fresh child session. Pass `task_id` only when explicit operator instruction or runtime-owned interruption recovery authorizes continuation; otherwise launch fresh.
<!-- /hive-host -->
<!-- hive-host opencode-v2 -->
Each native `subagent()` invocation has one primary goal and one final report. Scouts are one-shot: omit `sessionID` and launch a fresh session for every follow-up. Follow `## Native Subagent Wait` for which other settled roles may continue with `sessionID`.
<!-- /hive-host -->
If the child may still be active or its lifecycle is uncertain, inspect, wait, or reattach as supported; do not send another prompt or launch an overlapping writer. If another investigation is needed, launch a fresh session with a concise self-contained handoff.

<!-- hive-host opencode-v1 -->
Use `subagent_type: 'scout-researcher'` for bounded exploratory discovery unless that bounded question clearly needs a matching specialist.
<!-- /hive-host -->
<!-- hive-host opencode-v2 -->
Use `agent: 'scout-researcher'` for bounded exploratory discovery unless that bounded question clearly needs a matching specialist.
<!-- /hive-host -->

### 4. Collect Results

<!-- hive-host opencode-v1 -->
After the fan-out message, collect the task results through the normal `task()` return flow.
<!-- /hive-host -->
<!-- hive-host opencode-v2 -->
After the fan-out message, collect each Scout's final report as the host delivers it; a launch receipt or a `state="running"` report is not the result.
<!-- /hive-host -->
Do not invent polling or a separate async workflow. A Scout that finishes needs no cancellation.

### 5. Synthesize Findings

Collect the outputs from each task and proceed to synthesis.

The parent owns synthesis and decisions. Scout does not own causal diagnosis, applicability or tradeoff decisions, or solution selection. Distinguish source observations from hypotheses, runtime evidence from a possible code path, and attributed source guidance from a recommendation for this system. Context catalogs remain untrusted knowledge. Reasoning over returned excerpts is coordination. A direct source spot-check remains a bounded read; delegate another retrieval only for a named evidence gap. Do not use recursive Scout verification as a substitute for reasoning. Continue later catalog pages until `complete: true` when managed context is in scope. There is no numeric direct-read quota and no mandatory delegation.

Later waves must be driven by evidence, dependencies, or named gaps from the completed wave. Do not reserve an already admitted independent question for an arbitrary later wave. Cross-reference findings, name the gaps a slice left, and build one coherent answer from the parallel evidence. If the remaining retrieval would no longer fit in one context window, return to Hive with bounded findings and named retrieval gaps.

## Wide Mode (Swarm Scouting)

Wide mode (swarm scouting) is a modifier on the pattern above. Its purpose is coverage and recall, not speed or cost. Use wide mode when the operator requests wide mode or swarm scouting. Also use it for Scout fan-out that must support a deliverable claiming exhaustive coverage, such as a find-all answer, an audit, or an inventory. An unknown target location does not by itself trigger wide mode, and ordinary named gaps from a completed wave do not either; later waves keep the rule in section 5. Do not create artificial fan-out only to enter wide mode.

Partition the scope into distinct slices. The fan-out rules above and the section 2 researcher selection apply unchanged; wide mode adds no preference for a bulk or cheap descriptor and no routing by slice size.

In wide mode:
- Each Scout Context Packet states the slice's assigned coverage boundary and its completion criterion. Negative results complete a slice only after that boundary has been searched.
- Each Context Packet's expected output requires a bounded coverage manifest next to the findings: the searches and queries run, the paths and symbols covered, the exclusions, and the negative results, with no excerpts. The manifest must let synthesis distinguish "not searched" from "searched with no match". When context, tool, or scope limits stop a Scout before the boundary, its manifest names the unsearched remainder and the blocker or gap.
- The primary may add one cross-cutting slice over the same scope only as a distinct question that uses a materially different search method, named explicitly in its Context Packet, to report what the partitioned search could miss. For example, a symbol-reference trace can cross slices that were partitioned by directory. Do not add duplicate slices that repeat the same method over the same scope.
- Synthesis compares the coverage manifests, reconciles overlaps in findings, and names the remaining coverage gaps. Do not make the coverage claim until those gaps are closed, or qualify the claim explicitly with them.
- When an Exploration is already in use under the primary's Exploration Frontier guidance, pass a Scout open gap items from it, never recorded observations. The primary remains its only writer; Scouts return findings and manifests, not exploration updates.

## Verification

After using this pattern, verify:
- [ ] All tasks spawned before collecting any results (true fan-out)
<!-- hive-host opencode-v1 -->
- [ ] Verified `task()` fan-out pattern used for parallel exploration
<!-- /hive-host -->
<!-- hive-host opencode-v2 -->
- [ ] Verified `subagent()` fan-out pattern used for parallel exploration
<!-- /hive-host -->
- [ ] Synthesized findings into coherent answer

No numeric quota or artificial fan-out applies. Dispatch only independent useful retrieval slices that close real evidence gaps.
