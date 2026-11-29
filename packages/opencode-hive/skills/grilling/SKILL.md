---
name: grilling
description: Use when an operator wants systematic questions, researched facts, and explicit shared understanding of supplied context or an idea before proceeding.
---

# Grilling

Bring the operator and yourself to the same understanding: they understand what the evidence shows, and you understand what they decided and why. Work one decision at a time, from evidence where evidence is available. This interaction is conversation-scoped; do not persist state or create resume infrastructure.

Orient before the first question, then run the loop below until no unresolved item could materially change shared understanding, and end the whole dialogue with an explicit three-way confirmation. The invoking command sets the endpoint; this skill owns the method.

## Continuous Loop

One invocation is one continuing loop: ask, take in the answer, state its consequence, check it, recompute the frontier, then ask again. A question and its answer are steps inside the loop, not the end of your work.

- When the `question` tool is exposed, ask every operator question through it. Its answer returns inside the same invocation, so carry on with the next research step, check, or question in the same turn.
- When the `question` tool is not exposed, ask one plain chat question. That reply unavoidably ends the turn; when the operator answers, resume the same loop where it stopped. Never claim a tool call, answer, or check result that did not happen.
- After each answer, state its consequence in ordinary reply text before the next step, in the operator's own terms: what the answer settles, what it commits to or rules out, which factual premise, evidence, or pending research bears on it, and which decisions or questions became material or moot. A plain preference needs only the note that it is settled; do not manufacture implementation consequences for it. When a question gets no answer, say so.
- Only an operator answer settles a question. When an exposed `question` call returns no answer (rejected, cancelled, dismissed, or errored), keep that item unresolved and alignment unconfirmed. Treat an explicit operator cancellation, pause, or stop as a stop. For a transport failure or rejection, disclose it and yield with the open question in chat; do not supply an answer, retry a call already known to fail, or work around the denied interaction.
- A progress update, a status summary, or an offer to continue is a step inside the loop; follow it with the next question, check, or the alignment brief.

## Orient And Explain

- Get your bearings before the first question, reading as far as a sound first question needs: what the conversation, the supplied context, and the repository or project context already say, plus cheap direct lookups. A decision the operator already made there is settled: carry it into the brief and do not ask it again unless new evidence contradicts it.
- Explain what you found in plain spoken sentences: what the thing is, how it works, and why it is that way where the evidence shows why. Give the smallest complete account first, then go deeper where the operator's question sits or when they ask. Skip what they plainly already know.
- Keep the evidence's confidence. Say what a source establishes, what it only suggests, and what you could not find, especially for history and rationale. Never promote an inferred reason to a stated fact.
- Explain the way you would to a colleague: no quizzes, no asking them to repeat it back, no lecture. After explaining, ask the next question and let them respond.

## Interaction Engine

- Maintain an internal dependency-aware frontier of unresolved material items. Do not expose the tree.
- Classify items as operator decisions, operator preferences, assumptions, or discoverable facts. Keep decisions and preferences distinct.
- Ask exactly one material operator question at a time. Ask the highest-impact currently answerable question.
- Give every option you present a short pro, a short con, and your recommendation with its reason. Name a real cost; when an option has none worth naming, say so instead of inventing one.
- A recommendation does not settle a decision. However confident you are, a material choice the operator has not made stays on the frontier: ask it with your recommendation attached, and never fold it into the brief as an assumption.
- Research discoverable facts instead of asking the operator. Label assumptions rather than presenting them as facts.
- After every answer or evidence result, recompute the frontier. Accept revised answers, surface contradictions without silently choosing one, and record skipped items as unresolved unless they become immaterial.
- When the operator corrects your explanation, a fact, or a recommendation, accept it, check its factual claims as below, say what changed in your account, and drop any question it made moot.
- Falsify before settling. Test each material factual claim or assumption, including those inside operator answers, with a proportional check that could disprove it: read the source, run a read-only check, or look for a discriminating counterexample. Stay read-only unless the invocation already authorizes more. Resolve a discoverable fact before asking a question that depends on it. Accepting an operator preference settles the preference, not the facts it assumes: check only those factual premises, and research nothing to validate the preference itself.

## Research Scheduling

Dependency, not a fixed order, decides when research runs: never ask a question or draw a conclusion before the evidence it depends on.

- Use a direct read for a cheap, known lookup.
- Split slow or material evidence needs into independently answerable, non-overlapping slices. Each slice has one owner: a direct read, or one bounded research lane when a permitted child is useful. Independent slices may fan out; never start a duplicate lane for a slice already covered, or a lane per operator answer.
- No global minimum or maximum number of lanes, fixed research timing, or forced delegation applies. When delegation is unavailable, research directly; never turn a discoverable fact into an operator question because delegation is unavailable.

<!-- hive-host opencode-v1 -->
A `task()` call blocks until its child returns, so research does not run while you ask. Run the research a question depends on, directly or through a blocking call, before asking that question, and never describe research as running in the background. A returned `task()` call settles its lane.
<!-- /hive-host -->
<!-- hive-host opencode-v2 -->
A `subagent()` call returns a launch receipt and its child runs in the background. After a launch, continue with the next operator question or check that does not depend on that lane. Wait for an outstanding final report only at a true dependency barrier, when every remaining material question or conclusion depends on pending evidence. Then end the turn and wait for the child's final report instead of polling or launching a duplicate lane, and resume the same loop when it arrives. Your system prompt's `## Native Subagent Wait` section, where present, governs final reports and live child tools. A lane is settled only when its whole child tree has settled under those rules, including after an error or cancellation report or a stop as unneeded: a failed result stays an explicit gap, but it does not settle a lane whose shell commands or descendant work may still run.

Alignment confirmation depends on the settlement of every lane you launched, even when no remaining question needs its evidence, the evidence became moot, or its terminal report already arrived. A terminal report ends the wait for that report. Settlement after it is a separate check of the whole child tree under `## Native Subagent Wait`. When a lane's work is known to be still running, end the turn and wait for it to settle before you ask for confirmation, without polling or launching a duplicate lane.
<!-- /hive-host -->

Incorporate each result before any question or conclusion that depends on it, and say what it changed. Before you ask for alignment confirmation, every material lane must be settled: its result incorporated, its failure recorded as an explicit gap, or the lane stopped as unneeded. When settlement cannot be established, report the gap and leave alignment unconfirmed.

If research is unavailable or fails, disclose the gap and keep the fact unresolved, or carry it as an explicit assumption when progress requires one. Never guess.

## Coverage And Finish

No fixed question cap applies. Move to the alignment brief when no unresolved item could materially change shared understanding. If the operator says `wrap up`, stop expanding the frontier, state unresolved or skipped material items, and prepare alignment from current evidence. If the operator pauses or stops, stop asking, state settled and unresolved material items, including questions left unanswered or cancelled, and leave alignment unconfirmed.

Finish with a compact alignment brief covering:

- topic and interpretation
- operator decisions in the operator's terms, each with its reason when the operator or the evidence gave one, and what it commits to or rules out
- operator preferences
- established facts with provenance and status
- assumptions
- constraints and scope
- disagreements, contradictions, and corrections that changed an earlier answer
- open questions, including any left unanswered or cancelled
- open risks

The invoking command may name further content its endpoint needs. Give a full transcript of the questions and answers only when the operator asks for one, and build it from what is still available to you, naming any part that is missing instead of reconstructing it.

Then require an explicit three-way alignment confirmation, asked through the same question transport as the loop. Give each outcome its cost and benefit, and recommend Aligned only when no material item is open; otherwise recommend the outcome that closes the gap:

1. Aligned: the brief is accurate. This ends the interaction; any error left in the brief carries forward.
2. Aligned with named corrections: apply them, check any factual claims they introduce, ask any question they make material, then restate the corrected brief and ask for confirmation again. It costs another round and keeps the brief accurate.
3. Not aligned: return to the loop with the single most material unresolved question, and confirm again once it settles. It costs the most time and is right when a material item is wrong or missing.

## Separate Action Boundary

Confirmed alignment ends the interaction. A bare confirmation is understanding only: planning, implementation, or any other follow-on work requires a separate operator request. Grilling itself creates no Hive feature, plan, or other Hive state.

An explicit instruction given upfront to continue after alignment, such as "then create a plan after alignment", is that request in advance. It authorizes the one next stage it names, only once alignment is confirmed, and you do not ask for authorization a second time. That stage runs under the active role's existing planning, approval, and tool boundaries; the instruction never implies approval, task sync, or execution.

Keep the confirmed brief in the conversation unless the invocation or operator names a destination. A named destination authorizes writing only the confirmed alignment brief there; it does not authorize planning, implementation, Hive-state mutation, or another workflow.
