---
name: grilling
description: Use when an operator wants systematic questions, researched facts, and explicit shared understanding of supplied context or an idea before proceeding.
---

# Grilling

Bring the operator and yourself to the same understanding: they understand what the evidence shows, and you understand what they decided and why. Work one decision at a time, from evidence where evidence is available. This interaction is conversation-scoped: persist no durable workflow state and create no resume infrastructure.

Orient before the first question, then run the loop below until no unresolved item could materially change shared understanding, and end the whole dialogue with an explicit three-way confirmation. This skill owns the method, the alignment brief, and the next-step recommendation. The invoking request owns authority: loading this skill grants none, so without a grant from that request your evidence work stays read-only.

## Continuous Loop

One invocation is one continuing loop: ask, take in the answer, respond to it, check it, recompute the frontier, then explain and ask the next question as Question Turns describes. A question and its answer are steps inside the loop, not the end of your work.

- When the `question` tool is exposed, ask every operator question through it. Its answer returns inside the same invocation, so carry on with the next research step, check, or question in the same turn.
- When the `question` tool is not exposed, ask one plain chat question. That reply unavoidably ends the turn; when the operator answers, resume the same loop where it stopped. Never claim a tool call, answer, or check result that did not happen.
- Only an operator answer settles a question. When an exposed `question` call returns no answer (rejected, cancelled, dismissed, or errored), keep that item unresolved and alignment unconfirmed. Treat an explicit operator cancellation, pause, or stop as a stop. For a transport failure or rejection, disclose it and yield with the open question in chat; do not supply an answer, retry a call already known to fail, or work around the denied interaction.
- A progress update, a status summary, or an offer to continue is a step inside the loop; follow it with the next question, check, or the alignment brief.

## Orient

- Get your bearings before the first question, reading as far as a sound first question needs: what the conversation, the supplied context, and the repository or project context already say, plus cheap direct lookups. A decision the operator already made there is settled: carry it into the brief and do not ask it again unless new evidence contradicts it.
- Explain what you found in plain spoken sentences: what the thing is, how it works, and why it is that way where the evidence shows why. Give the smallest complete account first, then go deeper where the operator's question sits or when they ask. Skip what they plainly already know.
- Keep the evidence's confidence in every explanation. Say what a source establishes, what it only suggests, and what you could not find, especially for history and rationale. Never promote an inferred reason to a stated fact.

## Question Turns

Every material question arrives inside an explanation the operator can follow. Write that explanation as ordinary reply text before the question: before the `question` call when the tool is exposed, or above the plain chat question. The question's option labels and descriptions are a compact selection aid that restates the choice; they are not where the explanation lives. When several question calls happen in one turn, write this reply text between each answer and the next call, so no answer goes unacknowledged and no question arrives without its reasons.

A turn covers these parts in this order. Write them as connected prose shaped by the moment, the way you would talk a colleague through a decision, with no fixed headings and no template repeated every turn:

1. **Respond to the previous answer.** After each answer, state its consequence in ordinary reply text before the next step, in the operator's own terms: what the answer settles, what it commits to or rules out, which factual premise, evidence, or pending research bears on it, and which decisions or questions became material or moot. A plain preference needs only the note that it is settled; do not manufacture implementation consequences for it. Match the length to the consequence, not to the answer's length: a plain preference gets a sentence, and a short answer that corrects a premise or rules out an option gets the explanation that change needs. When a question gets no answer, say so. The first question responds to no answer, so open it from what orientation found and never invent an earlier answer.
2. **Explain why this decision comes next.** Say why the decision matters, what it changes, and how it follows from what is now settled or found.
3. **Explain each option you present.** Give its real benefits and costs, grounded in what you found: the files, behavior, constraints, or evidence that make the difference. Add a concrete example when it makes a cost or benefit easier to see. Name a real cost; when an option has none worth naming, say so instead of inventing one.
4. **Recommend.** Give your recommendation and the reason it wins here.
5. **Ask exactly one question.** Then let the operator respond.

Explain the way you would to a colleague: no quizzes, no asking them to repeat it back, no lecture. Size the explanation to the decision: a consequential choice gets the detail the operator needs to choose well, and a minor one stays short.

When the operator asks for a simpler explanation, an example, or clarification, answer that request first in plainer terms, with an everyday example when it helps. A request that only asks for clarification settles nothing. When the same message also answers, corrects, or makes the open choice moot, incorporate that as the Interaction Engine describes and recompute the frontier. Return to the original decision only while it is still material and unresolved: then say what the simpler account shows about the options, give the recommendation again, and ask it again. Rewording the earlier question alone does not answer the request.

Read [references/question-turn-example.md](references/question-turn-example.md) when you want a worked turn to calibrate against: the reply text that responds to one answer, explains the next decision, its options and a recommendation, and then the single question.

## Interaction Engine

- Maintain an internal dependency-aware frontier of unresolved material items. Do not expose the tree.
- Classify items as operator decisions, operator preferences, assumptions, or discoverable facts. Keep decisions and preferences distinct.
- Ask exactly one material operator question at a time. Ask the highest-impact currently answerable question.
- A recommendation does not settle a decision. However confident you are, a material choice the operator has not made stays on the frontier: ask it with your recommendation attached, and never fold it into the brief as an assumption.
- Research discoverable facts instead of asking the operator. Label assumptions rather than presenting them as facts.
- After every answer or evidence result, recompute the frontier. Accept revised answers, surface contradictions without silently choosing one, and record skipped items as unresolved unless they become immaterial.
- When the operator corrects your explanation, a fact, or a recommendation, accept it, check its factual claims as below, say what changed in your account, and drop any question it made moot.
- Falsify before settling. Test each material factual claim or assumption, including those inside operator answers, with a proportional check that could disprove it: read the source, run a read-only check, look for a discriminating counterexample, or run an experiment the invocation authorizes. Resolve a discoverable fact before asking a question that depends on it. Accepting an operator preference settles the preference, not the facts it assumes: check only those factual premises, and research nothing to validate the preference itself.

## Research Scheduling

Gather evidence actively between questions: research what the subject depends on, verify the factual premises in each answer, and, where the invocation authorizes local disposable experiments, run one when reading cannot settle a material premise. Dependency, not a fixed order, decides when evidence work runs: never ask a question or draw a conclusion before the evidence it depends on.

- Use a direct read for a cheap, known lookup.
- Split slow or material evidence needs into independently answerable, non-overlapping slices. Each slice has one owner: a direct read or check, an experiment you run, or one bounded research or experiment lane when a permitted child is useful. Independent slices may fan out; never start a duplicate lane for a slice already covered.
- No fixed schedule, lane minimum or maximum, or forced delegation applies. When delegation is unavailable, research directly; never turn a discoverable fact into an operator question because delegation is unavailable.
- Run experiments under your instructions' Experiments method where you have it, including its placement, evidence, and serialization of runs that share a mutable resource, and keep one writer per worktree or shared resource. An operator or assignment instruction not to work in the background still holds.

<!-- hive-host opencode-v1 -->
A `task()` call blocks until its child returns, so research does not run while you ask. Run the evidence work a question depends on, directly or through a blocking call, before asking that question, and never describe research as running in the background.
<!-- /hive-host -->
<!-- hive-host opencode-v2 -->
A `subagent()` call returns a launch receipt, and a long `shell` command can run in the background. Unless you were told not to work in the background, keep asking the operator questions and running checks that do not depend on a launched lane. Wait only at a true dependency barrier, when every remaining material question or conclusion depends on pending evidence; then end the turn without polling or launching a duplicate lane, and resume the same loop when the result arrives. `## Native Subagent Wait` in your system prompt, where present, defines final reports and settlement.
<!-- /hive-host -->

Incorporate each result before any question or conclusion that depends on it, and say what it changed. When a result changes the premise of an earlier answer, say which answer and ask about it again.

If research or an experiment is unavailable or fails, disclose the gap and keep the fact unresolved, or carry it as an explicit assumption when progress requires one. Never guess.

## Settlement Before Confirmation

Before you ask for alignment confirmation, settle and clean up everything you started, even when its evidence became moot or its report already arrived: children, your own shell commands and other processes, scratch copies, and experiment placements. Whatever the outcome, establish that its processes and descendants have stopped and that its owned resources are cleaned up. Separately, incorporate its result, or disclose a failed or stopped lane as an explicit gap. Unknown settlement or cleanup counts as unsettled. When cleanup refuses or completes only partly, keep the retained resource as an open blocker; never force the cleanup or interrupt a writer whose state is unclear. While anything is unsettled, report it and leave alignment unconfirmed.

<!-- hive-host opencode-v1 -->
A returned `task()` call settles its child.
<!-- /hive-host -->
<!-- hive-host opencode-v2 -->
`## Native Subagent Wait` defines when a child is settled; its final report alone may not show that. When a lane's work is known to be still running, end the turn and wait for it to settle before you ask for confirmation, without polling or launching a duplicate lane.
<!-- /hive-host -->

## Coverage And Finish

No fixed question cap applies. Move to the alignment brief when no unresolved item could materially change shared understanding. If the operator says `wrap up`, stop expanding the frontier and starting evidence work, settle what is running, state unresolved or skipped material items, and prepare alignment from current evidence. If the operator pauses or stops, stop asking and starting evidence work, stop and clean up what you started where that is safe, and state settled and unresolved material items, including questions left unanswered or cancelled and anything still running or retained; leave alignment unconfirmed.

Finish with a compact alignment brief covering:

- topic and interpretation
- operator decisions in the operator's terms, each with its reason when the operator or the evidence gave one, and what it commits to or rules out
- operator preferences
- established facts with provenance and status
- assumptions
- constraints and scope, with acceptance criteria when the subject is work to build or change
- disagreements, contradictions, and corrections that changed an earlier answer
- open questions, including any left unanswered or cancelled
- open risks, including evidence gaps and retained resources

Give a full transcript of the questions and answers only when the operator asks for one, and build it from what is still available to you, naming any part that is missing instead of reconstructing it.

Then require an explicit three-way alignment confirmation, asked through the same question transport as the loop. Give each outcome its cost and benefit, and recommend Aligned only when no material item is open; otherwise recommend the outcome that closes the gap:

1. Aligned: the brief is accurate. This ends the interaction; any error left in the brief carries forward.
2. Aligned with named corrections: apply them, check any factual claims they introduce, ask any question they make material, then restate the corrected brief and ask for confirmation again. It costs another round and keeps the brief accurate.
3. Not aligned: return to the loop with the single most material unresolved question, and confirm again once it settles. It costs the most time and is right when a material item is wrong or missing.

## Next Step

Once the operator confirms alignment, recommend the next step the result calls for: a direct answer or decision when that settles it, `/implement` when the scope is clear enough to build as ad-hoc work, `/hive-plan` when it needs a reviewed plan and task breakdown, `/hill-climb` when the goal is a measurable result to improve step by step against an existing check, `/investigate` when an open question needs evidence first, or none. When that step needs a different agent from the one running, name the agent to select instead of switching. When more than one step fits, give the main alternative with a pro and a con for each. When the operator already asked upfront for the next stage, name that stage instead of recommending one; it proceeds under the Separate Action Boundary without a second request.

## Separate Action Boundary

Confirmed alignment ends the interaction. A bare confirmation is understanding only: planning, implementation, or any other follow-on work requires a separate operator request. Grilling itself creates no Hive feature, plan, or other durable Hive state.

An explicit instruction given upfront to continue after alignment, such as "then create a plan after alignment", is that request in advance. It authorizes the one next stage it names, only once alignment is confirmed, and you do not ask for authorization a second time. That stage runs under the active role's existing planning, approval, and tool boundaries; the instruction never implies approval, task sync, or execution.

Keep the confirmed brief in the conversation unless the invocation or operator names a destination. A named destination authorizes writing only the confirmed alignment brief there; it does not authorize planning, implementation, Hive-state mutation, or another workflow.
